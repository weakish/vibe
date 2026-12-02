"""Build an isolated release; verify all editions and outbound request construction."""
from datetime import date, datetime, timedelta, timezone
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import xml.etree.ElementTree as XML

from build import build, stage
from distribute import distribution, publish


def check(root):
    for slug in ("later", "arrival", "crossing"):
        story = root / "stories" / slug
        story.mkdir(parents=True)
        (story / "index.md").write_text(f"""+++
title = "{slug.title()}"
byline = "Fixture Writer"
photos = ["station.png"]
video = "clip.webm"
+++
A *quiet* *station*.

![Station platform](station.png) Station platform

- one
- two

[*Journey* *notes*](https://example.org/notes)

[Archive](http://example.org/archive)
""")
        (story / "station.png").write_bytes(b"fixture photo bytes")
        (story / "clip.webm").write_bytes(b"fixture video bytes")
    volume = root / "volumes" / "1"
    volume.mkdir(parents=True)
    (volume / "cover.png").write_bytes(b"fixture cover bytes")
    (volume / "release.toml").write_text('released = 2024-03-01\ncover = "cover.png"\n'
                                         'cover_alt = "Platform"\nstories = ["crossing", "arrival"]\n')
    dist = root / "dist"
    build(root, dist, "https://example.org/magazine/")
    bundle = dist / "ipfs/1"
    toc = (bundle / "index.html").read_text()
    assert toc.index("Crossing") < toc.index("Arrival")
    assert not any("later" in p.parts for p in dist.rglob("*"))
    for p in bundle.rglob("*"):
        if p.is_file():
            assert p.read_bytes() == (dist / "web/1" / p.relative_to(bundle)).read_bytes()
    gmi = (dist / "gemini/1/crossing/index.gmi").read_text()
    lines = gmi.splitlines()
    for fragment in ("# Crossing", "Fixture Writer", "=> station.png Station platform",
                     "=> ../index.gmi", "=> https://example.org/notes Journey notes",
                     "=> http://example.org/archive Archive", "=> clip.webm"):
        assert fragment in gmi, gmi
    assert "A quiet station." in lines
    assert "Station platform" in lines
    assert lines.count("* one") == 1 and lines.count("* two") == 1
    assert "Journey notes" not in lines and "Archive" not in lines
    assert "\n\n\n" not in gmi
    assert (dist / "gemini/1/crossing/station.png").read_bytes() == b"fixture photo bytes"
    for document in (dist / "gemini").rglob("*.gmi"):
        for line in document.read_text().splitlines():
            if line.startswith("=> "):
                url = line.split()[1]
                if "://" not in url:
                    assert (document.parent / url).is_file(), (document, url)
    items = XML.parse(dist / "web/feed.xml").findall("./channel/item")
    assert len(items) == 1 and items[0].findtext("link") == "https://example.org/magazine/1/"
    assert "draft/" not in (dist / "web/index.html").read_text()
    build(root, dist, "https://example.org/magazine/", include_drafts=True)
    draft = (dist / "web/draft/later/index.html").read_text()
    assert "Later" in draft and "Fixture Writer" in draft
    assert "A <em>quiet</em> <em>station</em>." in draft
    assert (dist / "web/draft/later/station.png").read_bytes() == b"fixture photo bytes"
    assert (dist / "web/draft/later/clip.webm").read_bytes() == b"fixture video bytes"
    assert "draft/crossing" not in (dist / "web/index.html").read_text()
    assert "draft/later/index.html" in (dist / "web/index.html").read_text()
    assert not any("later" in p.parts for p in (dist / "gemini").rglob("*"))
    assert not any("later" in p.parts for p in (dist / "ipfs").rglob("*"))
    assert "later" not in (dist / "web/feed.xml").read_text()
    plan = distribution(dist / "web", 1)
    assert plan["videos"] == ["arrival/clip.webm", "crossing/clip.webm"]
    env = dict(MASTODON_ORIGIN="https://example.org", MASTODON_TOKEN="test",
               PEERTUBE_ORIGIN="https://example.org", PEERTUBE_TOKEN="test", PEERTUBE_CHANNEL_ID="1")
    with patch.dict(os.environ, env), patch("distribute.subprocess.run") as send:
        publish("mastodon", plan, 1, None, dist / "web")
        assert "visibility=public" in send.call_args.args[0]
        publish("peertube", plan, 1, plan["videos"][0], dist / "web")
        assert "privacy=1" in send.call_args.args[0]


@patch("build.datetime", wraps=datetime)
def check_release_dates(clock):
    instant = datetime(2024, 3, 1, 12, tzinfo=timezone.utc)
    clock.now.side_effect = instant.astimezone
    today = date(2024, 3, 2)
    with TemporaryDirectory() as directory:
        root = Path(directory)
        write_release(root, today)
        stage(root, root / "site")
    with TemporaryDirectory() as directory:
        root = Path(directory)
        write_release(root, today + timedelta(days=1))
        try:
            stage(root, root / "site")
        except ValueError:
            return
        raise AssertionError(today)


def write_release(root, released):
    story = root / "stories" / "note"
    story.mkdir(parents=True)
    (story / "index.md").write_text('+++\ntitle = "Note"\nbyline = "Ada"\n+++\nHello.\n')
    volume = root / "volumes" / "1"
    volume.mkdir(parents=True)
    (volume / "cover.png").write_bytes(b"cover")
    (volume / "release.toml").write_text(
        f'released = {released.isoformat()}\ncover = "cover.png"\n'
        'cover_alt = "Cover"\nstories = ["note"]\n')


if __name__ == "__main__":
    check_release_dates()
    with TemporaryDirectory() as directory:
        check(Path(directory))
