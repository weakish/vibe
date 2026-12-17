import io
import os
from pathlib import Path
import tempfile
from time import time
import unittest

from media import MAX_UPLOAD, MediaStore


PNG = b"\x89PNG\r\n\x1a\n" + bytes(100_000)


class MediaStoreTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name) / "media"
        self.store = MediaStore(self.directory.parent)

    def upload(self):
        return self.store.upload(io.BytesIO(PNG), len(PNG), "..\\sample\u202e.png")

    def test_upload_commits_private_blob_and_metadata_together(self):
        media = self.upload()
        media_id = media["id"]
        self.assertEqual(media["name"], "sample.png")
        self.assertEqual(media["mime_type"], "image/png")
        self.assertEqual(media["size"], len(PNG))
        self.assertEqual(self.store.find(media_id), media)
        with self.store.open(media_id) as handle:
            self.assertEqual(os.fstat(handle.fileno()).st_mode & 0o777, 0o600)
            self.assertEqual(handle.read(), PNG)
        self.assertIsNone(self.store.find("../sample"))
        self.store.remove(media_id)
        self.store.remove(media_id)
        self.assertIsNone(self.store.find(media_id))

    def test_invalid_or_interrupted_uploads_leave_no_media(self):
        cases = [
            (b"<svg></svg>", 11),
            (b"<html></html>", 13),
            (PNG, len(PNG) + 1),
            (PNG, MAX_UPLOAD + 1),
        ]
        for payload, length in cases:
            with self.subTest(length=length), self.assertRaises(ValueError):
                self.store.upload(io.BytesIO(payload), length, "sample.png")
        self.assertEqual(list(self.directory.iterdir()), [])

    def test_prune_preserves_referenced_recent_and_incomplete_entries(self):
        stale = self.upload()["id"]
        referenced = self.upload()["id"]
        recent = self.upload()["id"]
        cutoff = time() - 60
        old_time = cutoff - 10
        for media_id in (stale, referenced):
            os.utime(self.directory / media_id, (old_time, old_time))
        pending = self.directory / ".upload-ongoing"
        pending.mkdir()
        os.utime(pending, (old_time, old_time))

        self.store.prune({referenced}, cutoff)

        self.assertIsNone(self.store.find(stale))
        self.assertIsNotNone(self.store.find(referenced))
        self.assertIsNotNone(self.store.find(recent))
        self.assertTrue(pending.is_dir())


if __name__ == "__main__":
    unittest.main()
