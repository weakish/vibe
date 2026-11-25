"""Prepare a public release announcement or send one explicitly selected operation."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import urlsplit
import xml.etree.ElementTree as XML

ROOT = Path(__file__).resolve().parent
OPTIONAL = ["Reddit", "Facebook", "Instagram", "TikTok", "X", "Threads", "Bluesky", "YouTube"]


def distribution(web, number):
    volume = web / str(number)
    item = next((i for i in XML.parse(web / "feed.xml").findall("./channel/item")
                 if i.findtext("title") == f"Volume {number}"), None)
    if item is None:
        raise ValueError(f"Build released volume {number} first")
    url = item.findtext("link")
    videos = sorted(p for p in volume.glob("*/*") if p.suffix in {".mp4", ".webm"})
    return dict(announcement=f"Journay · Volume {number}\n{url}", url=url,
                videos=[str(p.relative_to(volume)) for p in videos],
                optional=OPTIONAL, deferred=["Lemmy", "Pixelfed"])


def publish(service, plan, number, video, web):
    if urlsplit(plan["url"]).scheme != "https":
        raise ValueError("Rebuild with the public HTTPS base URL before sending")
    origin = os.environ[service.upper() + "_ORIGIN"].rstrip("/")
    if urlsplit(origin).scheme != "https" or not urlsplit(origin).hostname:
        raise ValueError("Expected HTTPS service origin")
    token = os.environ[service.upper() + "_TOKEN"]
    command = ["curl", "--fail-with-body", "--silent", "--show-error", "--header",
               f"Authorization: Bearer {token}"]
    if service == "mastodon":
        key = hashlib.sha256(plan["url"].encode()).hexdigest()
        command += ["--header", f"Idempotency-Key: {key}", "--data-urlencode",
                    "status=" + plan["announcement"], "--data", "visibility=public",
                    origin + "/api/v1/statuses"]
    else:
        if video not in plan["videos"]:
            raise ValueError("Select a contributed video listed in the release plan")
        command += ["--form-string", "channelId=" + os.environ["PEERTUBE_CHANNEL_ID"],
                    "--form-string", f"name=Journay Volume {number} · {Path(video).parent}",
                    "--form-string", "description=" + plan["url"], "--form", "privacy=1",
                    "--form", f"videofile=@{web / str(number) / video}",
                    origin + "/api/v1/videos/upload"]
    subprocess.run(command, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("volume", type=int)
    parser.add_argument("--send", choices=["mastodon", "peertube"])
    parser.add_argument("--video")
    args = parser.parse_args()
    web = ROOT / "dist" / "web"
    plan = distribution(web, args.volume)
    if args.send:
        publish(args.send, plan, args.volume, args.video, web)
    else:
        print(json.dumps(plan, indent=2, ensure_ascii=False))
