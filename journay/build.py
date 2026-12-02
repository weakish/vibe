"""Stage only released stories, render Hugo once, then derive portable editions."""
import argparse
from datetime import date, datetime, time, timedelta, timezone
from email.utils import format_datetime
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import tomllib
from urllib.parse import urlsplit
import xml.etree.ElementTree as XML

from gemtext import Gemtext

PROJECT = Path(__file__).resolve().parent


def copy_media(folder, name, destination, extensions):
    if (not re.fullmatch(r"[a-z0-9][a-z0-9._-]*", name)
            or Path(name).suffix not in extensions or (folder / name).is_symlink()):
        raise ValueError(f"Invalid public media file: {name}")
    destination.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(folder / name, destination / name)


def page(path, metadata, body=""):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(metadata, ensure_ascii=False) + "\n" + body)


def current_date_in_earliest_timezone():
    return datetime.now(timezone(timedelta(hours=14))).date()


def load_story(folder):
    raw = (folder / "index.md").read_text()
    match = re.fullmatch(r"\+\+\+\n(.*?)\n\+\+\+\n(.*)", raw, re.S)
    if not match:
        raise ValueError(f"Expected TOML front matter in {folder}")
    story = tomllib.loads(match[1])
    meta = {key: story[key].strip() for key in ("title", "byline")}
    if not all(meta.values()) or not match[2].strip():
        raise ValueError(f"Missing title, byline or text in {folder}")
    return story, meta, match[2]


def stage_story(story, meta, body, folder, page_path, assets, weight):
    photos = {".jpg", ".jpeg", ".png", ".webp", ".avif", ".gif"}
    for photo in story.get("photos", []):
        copy_media(folder, photo, assets, photos)
    if video := story.get("video"):
        copy_media(folder, video, assets, {".mp4", ".webm"})
        meta["video"] = video
    page(page_path, dict(meta, weight=weight), body)


def stage(source, site, include_drafts=False):
    seen = set()
    releases = []
    photos = {".jpg", ".jpeg", ".png", ".webp", ".avif", ".gif"}
    manifests = sorted((source / "volumes").glob("*/release.toml"),
                       key=lambda p: int(p.parent.name))
    for number, manifest in enumerate(manifests, 1):
        release = tomllib.loads(manifest.read_text())
        released = date.fromisoformat(str(release["released"]))
        if (manifest.parent.name != str(number) or released > current_date_in_earliest_timezone()
                or not release["stories"] or not release["cover_alt"].strip()):
            raise ValueError(f"Invalid volume number, date, cover text or stories: {manifest}")
        volume = site / "content" / str(number)
        assets = site / "static" / str(number)
        copy_media(manifest.parent, release["cover"], assets, photos)
        metadata = dict(title=f"Volume {number}", weight=number, number=number,
                        released=str(released), cover=release["cover"], cover_alt=release["cover_alt"])
        page(volume / "_index.md", metadata)
        for order, slug in enumerate(release["stories"], 1):
            if not re.fullmatch("[a-z][a-z0-9-]*", slug) or slug in seen:
                raise ValueError(f"Duplicate or invalid story: {slug}")
            seen.add(slug)
            folder = source / "stories" / slug
            story, meta, body = load_story(folder)
            stage_story(story, meta, body, folder, volume / slug / "index.md", assets / slug, order)
        releases.append((number, released))
    if include_drafts:
        stories = source / "stories"
        drafts = sorted((p for p in stories.iterdir() if (p / "index.md").is_file()),
                        key=lambda p: p.name) if stories.is_dir() else []
        drafts = [folder for folder in drafts if folder.name not in seen]
        for folder in drafts:
            if not re.fullmatch("[a-z][a-z0-9-]*", folder.name):
                raise ValueError(f"Invalid story: {folder.name}")
        if drafts:
            page(site / "content" / "draft" / "_index.md", dict(title="Drafts"))
            for order, folder in enumerate(drafts, 1):
                story, meta, body = load_story(folder)
                stage_story(story, meta, body, folder,
                            site / "content" / "draft" / folder.name / "index.md",
                            site / "static" / "draft" / folder.name, order)
    return releases


class CheckLinks(HTMLParser):
    def __init__(self, page_path, root):
        super().__init__()
        self.page_path = page_path
        self.root = root.resolve()

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            raise ValueError(f"Unexpected script in {self.page_path}")
        for key, value in attrs:
            if key not in ("href", "src"):
                continue
            url = urlsplit(value)
            if tag == "a" and url.scheme in ("https", "http", "mailto", "gemini"):
                continue
            target = (self.page_path.parent / url.path).resolve() if url.path else self.page_path
            if url.scheme or url.netloc or not target.is_relative_to(self.root) or not target.is_file():
                raise ValueError(f"Invalid link in {self.page_path}: {value}")


def build(source, output, base, include_drafts=False):
    with tempfile.TemporaryDirectory() as tmp:
        site = Path(tmp)
        shutil.copytree(PROJECT / "layouts", site / "layouts")
        shutil.copy(PROJECT / "hugo.toml", site)
        releases = stage(source, site, include_drafts)
        artifacts = site / "artifacts"
        web = artifacts / "web"
        subprocess.run(["hugo", "--source", str(site), "--destination", str(web),
                        "--baseURL", base, "--panicOnWarning"], check=True)
        capsule = artifacts / "gemini"
        capsule.mkdir()
        (artifacts / "ipfs").mkdir()
        rss = XML.Element("rss", version="2.0")
        channel = XML.SubElement(rss, "channel")
        for tag, value in dict(title="Journay", link=base, description="Released volumes").items():
            XML.SubElement(channel, tag).text = value
        home = ["# Journay", "A traveler-contributed magazine.", ""]
        for number, released in reversed(releases):
            prefix = str(number)
            volume = web / prefix
            link = f"{base}{number}/"
            item = XML.SubElement(channel, "item")
            stamp = datetime.combine(released, time(), timezone.utc)
            for tag, value in dict(title=f"Volume {number}", link=link, guid=link,
                                   pubDate=format_datetime(stamp, usegmt=True)).items():
                XML.SubElement(item, tag).text = value
            home.append(f"=> {number}/index.gmi Volume {number} · {released}")
            shutil.copytree(volume, artifacts / "ipfs" / prefix)
            for entry in volume.rglob("*"):
                if entry.is_file():
                    dest = capsule / entry.relative_to(web)
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    if entry.suffix == ".html":
                        html = entry.read_text()
                        CheckLinks(entry, volume).feed(html)
                        dest.with_suffix(".gmi").write_text(Gemtext().render(html))
                    else:
                        shutil.copy(entry, dest)
        (capsule / "index.gmi").write_text("\n".join(home) + "\n")
        XML.ElementTree(rss).write(web / "feed.xml", encoding="utf-8", xml_declaration=True)
        CheckLinks(web / "index.html", web).feed((web / "index.html").read_text())
        draft_root = web / "draft"
        if draft_root.is_dir():
            for entry in draft_root.rglob("*.html"):
                CheckLinks(entry, draft_root).feed(entry.read_text())
        if output.exists():
            shutil.rmtree(output)
        shutil.copytree(artifacts, output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://localhost:8000/")
    parser.add_argument("--drafts", action="store_true",
                        help="render unreleased stories at /draft/ in the web edition")
    args = parser.parse_args()
    if urlsplit(args.base_url).scheme not in ("http", "https") or not urlsplit(args.base_url).netloc:
        parser.error("Expected an absolute HTTP(S) base URL")
    build(PROJECT, PROJECT / "dist", args.base_url.rstrip("/") + "/", args.drafts)
