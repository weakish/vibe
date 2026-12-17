"""Private on-disk storage for published media attachments."""

import json
import os
from pathlib import Path
import re
import secrets
import tempfile
import unicodedata
from typing import BinaryIO


MAX_UPLOAD = 32 * 1024 * 1024
HEADER_SIZE = 4096
MEDIA_ID = re.compile(r"[0-9a-f]{48}")
_IMAGE_SIGNATURES = {
    b"\x89PNG\r\n\x1a\n": "image/png",
    b"\xff\xd8\xff": "image/jpeg",
    b"GIF87a": "image/gif",
    b"GIF89a": "image/gif",
}


def _media_type(header: bytes) -> str:
    for marker, mime_type in _IMAGE_SIGNATURES.items():
        if header.startswith(marker):
            return mime_type
    if header.startswith(b"RIFF"):
        if header[8:12] == b"WEBP":
            return "image/webp"
        if header[8:12] == b"WAVE":
            return "audio/wav"
    if header[4:8] == b"ftyp" and len(header) >= 16:
        major = header[8:12]
        box_size = min(int.from_bytes(header[:4], "big"), len(header))
        compatible = {header[offset:offset + 4] for offset in range(16, box_size - 3, 4)}
        brands = compatible | {major}
        if brands & {b"avif", b"avis"}:
            return "image/avif"
        if brands & {b"heic", b"heix", b"hevc", b"hevx"}:
            return "image/heic"
        if major in {b"M4A ", b"M4B ", b"M4P "}:
            return "audio/mp4"
        if major == b"qt  ":
            return "video/quicktime"
        if brands & {b"isom", b"iso2", b"mp41", b"mp42", b"avc1", b"dash", b"M4V "}:
            return "video/mp4"
    if header.startswith(b"fLaC"):
        return "audio/flac"
    if header.startswith(b"OggS"):
        if b"\x80theora" in header:
            return "video/ogg"
        if b"OpusHead" in header or b"\x01vorbis" in header or b"Speex   " in header:
            return "audio/ogg"
    if header.startswith(b"\x1a\x45\xdf\xa3") and b"webm" in header[:64]:
        return "video/webm"
    if header.startswith(b"ID3"):
        return "audio/mpeg"
    if len(header) >= 4 and header[0] == 0xFF and header[1] & 0xE0 == 0xE0:
        if header[1] & 0xF6 == 0xF0:
            return "audio/aac"
        layer = header[1] & 0x06
        version = header[1] & 0x18
        if layer and version != 0x08 and header[2] & 0xF0 != 0xF0:
            return "audio/mpeg"
    raise ValueError("Unsupported media. Upload an image, audio, or video file.")


def _filename(value: str) -> str:
    if not isinstance(value, str):
        raise ValueError("Expected a media filename")
    basename = value.replace("\\", "/").rsplit("/", 1)[-1]
    sanitized = "".join(
        char for char in basename if not unicodedata.category(char).startswith("C")
    )
    return sanitized.strip(" .")[:150] or "attachment"


def _private_writer(path: Path) -> BinaryIO:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    return os.fdopen(os.open(path, flags, 0o600), "wb")


def _sync_directory(path: Path) -> None:
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _read_exact(source: BinaryIO, size: int) -> bytes:
    result = bytearray()
    while len(result) < size:
        chunk = source.read(size - len(result))
        if not chunk:
            raise ValueError("Media upload ended before the declared length")
        if len(chunk) > size - len(result):
            raise ValueError("Media upload exceeded the declared length")
        result.extend(chunk)
    return bytes(result)


class MediaStore:
    def __init__(self, data_dir: Path):
        self._directory = data_dir / "media"
        self._directory.mkdir(mode=0o700, parents=True, exist_ok=True)

    def _path(self, media_id: str) -> Path:
        if not isinstance(media_id, str) or not MEDIA_ID.fullmatch(media_id):
            raise FileNotFoundError("Media not found")
        return self._directory / media_id

    def upload(self, stream: BinaryIO, length: int, filename: str) -> dict:
        if type(length) is not int or not 0 < length <= MAX_UPLOAD:
            raise ValueError("Media must be between 1 byte and 32 MiB")
        filename = _filename(filename)
        header = _read_exact(stream, min(length, HEADER_SIZE))
        mime_type = _media_type(header)
        media_id = secrets.token_hex(24)
        metadata = {"id": media_id, "name": filename, "mime_type": mime_type, "size": length}

        with tempfile.TemporaryDirectory(dir=self._directory, prefix=".upload-") as staging:
            pending = Path(staging) / "entry"
            pending.mkdir(mode=0o700)
            with _private_writer(pending / "content") as handle:
                handle.write(header)
                remaining = length - len(header)
                while remaining:
                    chunk = _read_exact(stream, min(remaining, 64 * 1024))
                    handle.write(chunk)
                    remaining -= len(chunk)
                handle.flush()
                os.fsync(handle.fileno())
            with _private_writer(pending / "metadata.json") as handle:
                handle.write(json.dumps(metadata, ensure_ascii=False).encode("utf-8"))
                handle.flush()
                os.fsync(handle.fileno())
            os.utime(pending, None)
            _sync_directory(pending)
            pending.rename(self._path(media_id))
            _sync_directory(self._directory)
        return metadata

    def find(self, media_id: str) -> dict | None:
        try:
            return json.loads((self._path(media_id) / "metadata.json").read_bytes())
        except FileNotFoundError:
            return None

    def open(self, media_id: str) -> BinaryIO:
        return (self._path(media_id) / "content").open("rb")

    def remove(self, media_id: str) -> None:
        try:
            path = self._path(media_id)
        except FileNotFoundError:
            return
        with tempfile.TemporaryDirectory(dir=self._directory, prefix=".remove-") as staging:
            try:
                path.rename(Path(staging) / "entry")
            except FileNotFoundError:
                return
            _sync_directory(self._directory)

    def prune(self, keep: set[str], older_than: float) -> None:
        with os.scandir(self._directory) as entries:
            for entry in entries:
                if not MEDIA_ID.fullmatch(entry.name) or entry.name in keep:
                    continue
                try:
                    if entry.is_dir(follow_symlinks=False) and entry.stat(follow_symlinks=False).st_mtime < older_than:
                        self.remove(entry.name)
                except FileNotFoundError:
                    continue
