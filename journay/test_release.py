"""Build an isolated release; verify all editions and outbound request construction."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import xml.etree.ElementTree as XML

from build import build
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
A quiet station.

![Station platform](station.png)

[Journey notes](https://example.org/notes)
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
    for fragment in ("# Crossing", "Fixture Writer", "=> station.png Station platform",
                     "=> ../index.gmi", "=> https://example.org/notes", "=> clip.webm"):
        assert fragment in gmi, gmi
    assert (dist / "gemini/1/crossing/station.png").read_bytes() == b"fixture photo bytes"
    for document in (dist / "gemini").rglob("*.gmi"):
        for line in document.read_text().splitlines():
            if line.startswith("=> "):
                url = line.split()[1]
                if "://" not in url:
                    assert (document.parent / url).is_file(), (document, url)
    items = XML.parse(dist / "web/feed.xml").findall("./channel/item")
    assert len(items) == 1 and items[0].findtext("link") == "https://example.org/magazine/1/"
    plan = distribution(dist / "web", 1)
    assert plan["videos"] == ["arrival/clip.webm", "crossing/clip.webm"]
    env = dict(MASTODON_ORIGIN="https://example.org", MASTODON_TOKEN="test",
               PEERTUBE_ORIGIN="https://example.org", PEERTUBE_TOKEN="test", PEERTUBE_CHANNEL_ID="1")
    with patch.dict(os.environ, env), patch("distribute.subprocess.run") as send:
        publish("mastodon", plan, 1, None, dist / "web")
        assert "visibility=public" in send.call_args.args[0]
        publish("peertube", plan, 1, plan["videos"][0], dist / "web")
        assert "privacy=1" in send.call_args.args[0]


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        check(Path(directory))
