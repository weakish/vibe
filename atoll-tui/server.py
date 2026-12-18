"""Single-owner Atoll instance, storage, and HTTP endpoints."""

import copy
import hmac
import io
import json
import logging
import os
import re
import secrets
import shutil
import socket
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from time import time
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit
from zoneinfo import available_timezones

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from langcodes import tag_is_valid

from media import MAX_UPLOAD, MEDIA_ID, MediaStore
from migration import INSTANCE_DOCUMENT, Migration, matches_instance_document
from transport import KEY_DIRECTORY, Federation, parse_peer_url, valid_domain

LOG = logging.getLogger(__name__)
PROTOCOL_VERSION = 2
ITEM_ID = r"[a-zA-Z0-9_-]{1,64}"
GROUP_SLUG = r"[a-z0-9-]{1,64}"
PROFILE_CUSTOM_FIELD = r"x-[a-z0-9-]{1,62}"
PROFILE_FIELDS = frozenset({
    "alt-name", "gender", "birthday", "location", "hometown", "timezone",
    "job-title", "company", "school", "major", "language", "link",
})
MAX_PROFILE_DETAILS = 50
MAX_ATTACHMENTS = 8
UPLOAD_RETENTION = 24 * 60 * 60
PUBLIC = {"kind": "public"}
# Escaped JSON for MAX_TEXT non-BMP characters and the other post fields.
MAX_BODY = 256 * 1024
MAX_TEXT = 16_000
MAX_PAGES = 5
PAGE_SIZE = 30
MAX_PEERS = 100
MAX_INCOMING = 256
LINK_LIMIT = 1000
# Shortcodes for the 20 reaction emojis offered by the upstream Atoll web picker.
REACTION_SHORTCODES = {
    ":+1:": "👍",
    ":thumbsup:": "👍",
    ":heart:": "❤️",
    ":heart_eyes:": "😍",
    ":joy:": "😂",
    ":sweat_smile:": "😅",
    ":tada:": "🎉",
    ":clap:": "👏",
    ":fire:": "🔥",
    ":100:": "💯",
    ":bulb:": "💡",
    ":pray:": "🙏",
    ":hugs:": "🤗",
    ":hugging_face:": "🤗",
    ":raising_hand:": "🙋",
    ":thinking:": "🤔",
    ":thinking_face:": "🤔",
    ":eyes:": "👀",
    ":open_mouth:": "😮",
    ":scream:": "😱",
    ":cry:": "😢",
    ":rage:": "😡",
    ":pout:": "😡",
    ":-1:": "👎",
    ":thumbsdown:": "👎",
}


def resolve_reaction_emoji(value):
    candidate = value.strip()
    return REACTION_SHORTCODES.get(candidate.lower(), candidate)


class InvalidAction(ValueError):
    pass


class GroupUnavailable(InvalidAction):
    """The owning instance returned the protocol group-absence response."""


def now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def timestamp(value):
    if not isinstance(value, str) or len(value) > 40:
        raise ValueError("invalid timestamp")
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)", value):
        raise ValueError("expected an RFC 3339 timestamp")
    try:
        return datetime.fromisoformat(value).astimezone(timezone.utc)
    except OverflowError as error:
        raise ValueError("timestamp outside UTC range") from error


def atomic_write(path, data):
    descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix=".pending-")
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def random_file(path, factory):
    if not path.exists():
        atomic_write(path, factory())
    return path.read_bytes()


def ref(rel, url):
    return {"rel": rel, "url": url}


def peer_ref(url, segment):
    pattern = ITEM_ID if segment == "posts" else GROUP_SLUG
    parts = parse_peer_url(url)
    match = re.fullmatch(rf"/{segment}/({pattern})", parts.path)
    if not match or parts.query or url != f"https://{parts.hostname}{parts.path}":
        raise InvalidAction(f"Expected a canonical {segment} URL")
    return parts.hostname, match[1]


def peer_domain(value):
    if not isinstance(value, str) or not valid_domain(value):
        raise InvalidAction("Expected a lowercase DNS domain")
    return value


def clean_string(value, size, label, required=False):
    if not isinstance(value, str) or len(value) > size or (required and not value.strip()):
        raise InvalidAction(f"{label} must be text ({size} characters maximum)")
    try:
        value.encode("utf-8")
    except UnicodeError as error:
        raise InvalidAction(f"{label} contains invalid Unicode") from error
    return value


def types(item):
    return item["_atoll"].get("type", "note")


def action_item(item):
    return any(link.get("rel") in {"follow", "invite", "join", "leave"} for link in item["_atoll"].get("refs", []))


def match_refs(item, rel, target):
    return ref(rel, target) in item["_atoll"].get("refs", [])


def invitation_source(group):
    order = group.get("invitation_order")
    return order[1] if order else None


def clean_type(raw):
    value = clean_string("" if raw is None else raw, 32, "Type").strip()
    if value in {"", "note", "article"}:
        return value
    if not re.fullmatch(r"x-[a-z0-9_-]{1,30}", value):
        raise InvalidAction("Type must be note, article or a custom type that starts with x- and is a short lowercase name")
    return value


def _utf8_text(value):
    if not isinstance(value, str):
        return False
    try:
        value.encode("utf-8")
    except UnicodeError:
        return False
    return True


def normalize_tags(tags, limit=None):
    cleaned, seen = [], set()
    for tag in tags:
        tag = " ".join(tag.strip().lstrip("#").split())[:60].rstrip()
        key = tag.casefold()
        if tag and key not in seen:
            seen.add(key)
            cleaned.append(tag)
            if limit is not None and len(cleaned) >= limit:
                break
    return cleaned


def clean_tags(raw):
    if raw is None:
        raw = []
    if not isinstance(raw, list):
        raise InvalidAction("Tags must be a list")
    for tag in raw:
        if not isinstance(tag, str):
            raise InvalidAction("Each tag must be text")
        if not _utf8_text(tag):
            raise InvalidAction("Tags contain invalid Unicode")
    cleaned = normalize_tags(raw, limit=11)
    if len(cleaned) > 10:
        raise InvalidAction("At most 10 tags")
    return cleaned


def clean_profile_detail(entry, resolve_audience):
    if not isinstance(entry, dict):
        raise InvalidAction("Each profile detail must be an object")
    field = clean_string(entry.get("field"), 64, "Field", required=True).strip()
    custom = bool(re.fullmatch(PROFILE_CUSTOM_FIELD, field))
    if field not in PROFILE_FIELDS and not custom:
        raise InvalidAction("Unknown profile field")
    value = clean_string(entry.get("value"), 500, "Value", required=True).strip()
    if field == "birthday":
        if not re.fullmatch(r"(?:[0-9]{4}(?:-[0-9]{2}-[0-9]{2})?|--[0-9]{2}-[0-9]{2})", value):
            raise InvalidAction("Birthday must be YYYY, --MM-DD, or YYYY-MM-DD")
        # A yearless birthday can include February 29.
        date = "2000" + value[1:] if value.startswith("--") else value
        try:
            datetime.fromisoformat(date + "-01-01" if len(date) == 4 else date)
        except ValueError as error:
            raise InvalidAction("Invalid birthday") from error
    if field == "timezone" and value not in available_timezones():
        raise InvalidAction("Expected an IANA time zone")
    if field == "language" and ("_" in value or not tag_is_valid(value)):
        raise InvalidAction("Expected a BCP 47 language tag")
    if field == "link":
        try:
            parts = urlsplit(value)
            parts.port  # Accessing the port validates its syntax and range.
        except ValueError as error:
            raise InvalidAction("Invalid link") from error
        if (not parts.scheme or not (parts.hostname or parts.path)
                or (parts.scheme in ("http", "https") and not parts.hostname)
                or re.search(r"[\s\x00-\x1f\x7f]", value)):
            raise InvalidAction("Expected a URL")
    audience = resolve_audience(entry)
    result = {"field": field, "value": value, "audience": audience}
    if custom:
        result["label"] = clean_string(entry.get("label"), 100, "Label", required=True).strip()
    return result


def mention_refs(text, audience, self_domain):
    mentions = dict.fromkeys(re.findall(r"(?<![\w@])@([a-z0-9][a-z0-9.-]*\.[a-z][a-z0-9-]*)", text))
    refs = []
    for domain in mentions:
        if valid_domain(domain) and domain != self_domain:
            if audience["kind"] == "public" or domain in audience.get("domains", []):
                refs.append(ref("mention", f"https://{domain}/"))
    return refs[:20]


def reply_index(snapshot):
    events, children = {}, {}
    for event in snapshot["events"].values():
        if not event.get("hidden") and event["rel"] in {"reply", "reaction"}:
            events.setdefault(event["target"], []).append(event)
    for child in snapshot["items"].values():
        if child["_atoll"].get("deleted"):
            continue
        for link in child["_atoll"].get("refs", []):
            if link["rel"] == "reply":
                children.setdefault(link["url"], []).append(child)
    return {"events": events, "children": children}


def entries_by_time(entries):
    return sorted(entries, key=lambda item: (item.get("date_published") or item["date_modified"], item["id"]), reverse=True)


def validated_item(domain, raw):
    if not isinstance(raw, dict):
        raise ValueError("expected an item")
    identifier = raw.get("id")
    if not isinstance(identifier, str) or not re.fullmatch(ITEM_ID, identifier):
        raise ValueError("invalid item ID")
    metadata = raw.get("_atoll", {})
    if not isinstance(metadata, dict):
        raise ValueError("invalid item metadata")

    item = {
        "id": identifier,
        "url": f"https://{domain}/posts/{identifier}",
        "content_text": clean_string(raw.get("content_text", ""), MAX_TEXT, "Post"),
        "_atoll": {},
    }
    if "title" in raw:
        item["title"] = clean_string(raw["title"], 250, "Title")
    for field in ("date_published", "date_modified"):
        if field in raw:
            item[field] = timestamp(raw[field]).isoformat(timespec="microseconds").replace("+00:00", "Z")
    if not item.get("date_published") and not item.get("date_modified"):
        raise ValueError("missing item timestamp")

    extension = item["_atoll"]
    if metadata.get("deleted") is True:
        extension["deleted"] = True
        item["content_text"] = ""
        item.pop("title", None)
        return item

    extension["type"] = clean_string(metadata.get("type", "note"), 48, "Type")
    extension["visibility"] = "public" if metadata.get("visibility", "public") == "public" else "restricted"
    if metadata.get("disclosed") is True:
        extension["disclosed"] = True
    if "group" in metadata:
        peer_ref(metadata["group"], "groups")
        extension["group"] = metadata["group"]
    for field, limit in (("refs", 60), ("replies", LINK_LIMIT)):
        links = metadata.get(field, [])
        if not isinstance(links, list):
            raise ValueError("invalid links")
        extension[field] = []
        for link in links[:limit]:
            if not isinstance(link, dict) or not isinstance(link.get("url"), str) or not isinstance(link.get("rel"), str):
                continue
            if len(link["url"]) > 2048:
                continue
            entry = ref(link["rel"][:40], link["url"])
            if field == "replies":
                entry["emoji"] = str(link.get("emoji", ""))[:32]
                entry["date"] = str(link.get("date", ""))[:40]
            extension[field].append(entry)

    attachments = raw.get("attachments", [])
    if isinstance(attachments, list):
        item["attachments"] = []
        for entry in attachments[:20]:
            if not isinstance(entry, dict) or not isinstance(entry.get("url"), str):
                continue
            try:
                parse_peer_url(entry["url"])
            except ValueError:
                continue
            metadata = {"url": entry["url"], "mime_type": str(entry.get("mime_type", ""))[:100]}
            if isinstance(entry.get("title"), str):
                metadata["title"] = entry["title"][:240]
            if type(entry.get("size_in_bytes")) is int and 0 <= entry["size_in_bytes"] <= 2**53:
                metadata["size_in_bytes"] = entry["size_in_bytes"]
            item["attachments"].append(metadata)
    raw_tags = raw.get("tags")
    if isinstance(raw_tags, list):
        tags = normalize_tags((tag for tag in raw_tags if _utf8_text(tag)), limit=10)
        if tags:
            item["tags"] = tags
    return item


class Instance:
    def __init__(self, data_dir, domain, name, summary="", *, upstream_compatible=False):
        self.domain = peer_domain(domain)
        self.origin = f"https://{self.domain}"
        self.name = clean_string(name or domain, 100, "Name", required=True)
        self.summary = clean_string(summary, 1000, "Summary")
        self.upstream_compatible = upstream_compatible
        data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path = data_dir / "state.json"
        self.lock = threading.RLock()
        self.sync_lock = threading.Lock()
        self.stop = threading.Event()
        self.wake = threading.Event()
        self.refresh = threading.Event()
        self.workers = []
        self.sync_errors = []
        if self.path.exists():
            self.data = json.loads(self.path.read_bytes())
            if self.data.get("domain") != domain:
                raise ValueError("This data directory belongs to a different domain")
        else:
            self.data = {
                "domain": domain, "items": {}, "following": {}, "followers": {},
                "groups": {}, "joined": {}, "invited": {}, "events": {},
                "remote": {}, "threads": {}, "blocked": [], "incoming": {}, "outgoing": {},
            }
            self._save()
        self.token = random_file(data_dir / "owner.token", lambda: secrets.token_urlsafe(32).encode("ascii")).decode("ascii").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{43}", self.token):
            raise ValueError("Invalid owner.token")
        raw_key = random_file(data_dir / "identity.key", lambda: Ed25519PrivateKey.generate().private_bytes_raw())
        self.federation = Federation(self.domain, Ed25519PrivateKey.from_private_bytes(raw_key))
        self.media_store = MediaStore(data_dir)
        self.migration = Migration(self)

    def _save(self):
        atomic_write(self.path, json.dumps(self.data, ensure_ascii=True, separators=(",", ":")).encode())

    @contextmanager
    def change(self):
        with self.lock:
            before = copy.deepcopy(self.data)
            try:
                yield
                if self.data != before:
                    self._save()
            except BaseException:
                self.data = before
                raise
        self.wake.set()

    def profile(self):
        return {
            "atoll": PROTOCOL_VERSION, "domain": self.domain, "name": self.name, "summary": self.summary,
            **self.migration.profile_fields(),
        }

    def profile_details(self, reader):
        snapshot = self.snapshot()
        group_cache = {}
        details = []
        for entry in snapshot.get("profile_details", []):
            if not self._visible(entry, reader, snapshot, group_cache):
                continue
            item = {"field": entry["field"], "value": entry["value"]}
            if entry["field"].startswith("x-") and entry.get("label"):
                item["label"] = entry["label"]
            if entry["audience"]["kind"] != "public":
                item["visibility"] = "restricted"
            details.append(item)
        return {"details": details}

    def llms_txt(self):
        profile = self.profile()
        name = " ".join(self.name.splitlines())
        title = f"{name} (@{self.domain})" if name != self.domain else f"@{self.domain}"
        lines = [f"# {title}"]
        if self.summary:
            lines.extend(["", *(f"> {line}" if line else ">" for line in self.summary.splitlines())])
        lines.extend([
            "",
            "This is a single-user Atoll instance without a web UI.",
        ])
        if profile.get("moved_to"):
            lines.extend(["", f"This instance has announced a move to @{profile['moved_to']}."])
        lines.extend([
            "",
            "## Endpoints",
            "",
            f"- [Instance profile]({self.origin}{INSTANCE_DOCUMENT}): Atoll instance metadata (JSON)",
            f"- [Profile details]({self.origin}/profile.json): Owner profile details (JSON)",
            f"- [Public feed]({self.origin}/feed.json): Recent public posts in JSON Feed 1.1 format",
            f"- [Public following]({self.origin}/following.json): Publicly announced follows (JSON)",
            f"- [Public followers]({self.origin}/followers.json): Publicly announced followers (JSON)",
            "",
        ])
        return "\n".join(lines)

    def _notice_targets(self, item, extra=()):
        targets = set(extra)
        for reference in item["_atoll"].get("refs", []):
            if reference["rel"] != "invite":
                targets.add(reference["url"])
        for target in targets:
            try:
                peer = parse_peer_url(target).hostname
            except ValueError:
                continue
            if peer != self.domain and peer not in self.data["blocked"]:
                key = f"{item['url']} {target}"
                if key not in self.data["outgoing"] and len(self.data["outgoing"]) >= 1000:
                    raise InvalidAction("The federation outbox is full")
                self.data["outgoing"][key] = {"source": item["url"], "target": target, "tries": 0, "due": now()}

    def _new_item(self, text, audience, *, title="", kind="note", group="", refs=(),
                  disclosed=False, extra=(), attachments=()):
        identifier = secrets.token_urlsafe(18)
        item = {
            "id": identifier, "url": f"{self.origin}/posts/{identifier}",
            "content_text": text, "date_published": now(),
            "_atoll": {"type": kind, "visibility": "public" if audience["kind"] == "public" else "restricted"},
            "audience": audience, "changed": now(),
        }
        if title:
            item["title"] = title
        if attachments:
            item["attachments"] = self._attachment_records(identifier, attachments)
        if group:
            item["_atoll"]["group"] = group
        if refs:
            item["_atoll"]["refs"] = list(refs)
        if disclosed:
            item["_atoll"]["disclosed"] = True
        self.data["items"][identifier] = item
        self._notice_targets(item, extra)
        return item

    def _erase(self, item):
        self._notice_targets(item)
        if types(item) in {"reaction", "follow"}:
            del self.data["items"][item["id"]]
            return
        visible = item["_atoll"]["visibility"]
        group = item["_atoll"].get("group")
        item["content_text"] = ""
        item.pop("title", None)
        item.pop("attachments", None)
        item.pop("tags", None)
        item["date_modified"] = item["changed"] = now()
        item["_atoll"] = {"deleted": True, "visibility": visible}
        if group:
            item["_atoll"]["group"] = group

    @staticmethod
    def _attachment_ids(identifiers):
        if not isinstance(identifiers, list) or len(identifiers) > MAX_ATTACHMENTS:
            raise InvalidAction(f"Use at most {MAX_ATTACHMENTS} attachments")
        if any(not isinstance(identifier, str) or not MEDIA_ID.fullmatch(identifier) for identifier in identifiers):
            raise InvalidAction("Invalid attachment ID")
        return list(dict.fromkeys(identifiers))

    def _attachment_records(self, post_id, identifiers):
        records = []
        for identifier in identifiers:
            upload = self.media_store.find(identifier)
            if upload is None:
                raise InvalidAction("Attachment expired or is missing. Upload it again.")
            records.append({
                "id": identifier,
                "url": f"{self.origin}/media/{post_id}/{identifier}",
                "mime_type": upload["mime_type"], "title": upload["name"], "name": upload["name"],
                "size_in_bytes": upload["size"],
            })
        return records

    def _prune_media(self):
        with self.lock:
            active = {
                attachment["id"]
                for item in self.data["items"].values()
                for attachment in item.get("attachments", ())
            }
            self.media_store.prune(active, older_than=time() - UPLOAD_RETENTION)

    def _open_local_attachment(self, record):
        identifier = record["id"]
        meta = self.media_store.find(identifier)
        if meta is None:
            return None
        try:
            file = self.media_store.open(identifier)
        except FileNotFoundError:
            return None
        return file, meta

    def federation_media(self, post_id, identifier, reader):
        snapshot = self.snapshot()
        post = snapshot["items"].get(post_id)
        if not post or post["_atoll"].get("deleted"):
            return None
        record = next((entry for entry in post.get("attachments", ()) if entry["id"] == identifier), None)
        if record is None or (
            not self.upstream_compatible and not self._visible(post, reader, snapshot, {})
        ):
            return None
        return self._open_local_attachment(record)

    def download_attachment(self, post_url, attachment_url):
        author, _ = peer_ref(post_url, "posts")
        location = parse_peer_url(attachment_url)
        post = self.lookup(post_url)
        record = next((entry for entry in post.get("attachments", ()) if entry["url"] == attachment_url), None)
        if record is None:
            raise InvalidAction("The attachment is no longer listed on the post")
        if author == self.domain:
            data = self._open_local_attachment(record)
            if data is None:
                raise InvalidAction("Attachment is unavailable")
            return data
        with self.lock:
            if location.hostname in self.data["blocked"]:
                raise InvalidAction("This domain is blocked")
        claimed_size = record.get("size_in_bytes")
        if claimed_size is not None and claimed_size > MAX_UPLOAD:
            raise InvalidAction("The attachment exceeds the download limit")
        signed = location.hostname == author and post["_atoll"]["visibility"] == "restricted"
        raw = self.federation.get_media(attachment_url, signed=signed, limit=MAX_UPLOAD)
        return io.BytesIO(raw), {"size": len(raw), "mime_type": "application/octet-stream", "name": "attachment"}

    def _fetch_group(self, url):
        host, slug = peer_ref(url, "groups")
        if host == self.domain:
            with self.lock:
                group = self.data["groups"].get(slug)
                if group is None:
                    raise InvalidAction("Group not found")
                return copy.deepcopy(group)
        with self.lock:
            if host in self.data["blocked"]:
                raise InvalidAction("This domain is blocked")
        status, group = self.federation.get(f"{url}.json")
        if status == 404 and group == missing("group", slug):
            raise GroupUnavailable("Group is no longer available to this instance")
        if status != 200 or not isinstance(group, dict) or group.get("id") != url or group.get("owner") != host:
            raise InvalidAction("The group is unavailable or membership could not be verified")
        members = group.get("members", [])
        if not isinstance(members, list) or len(members) > 250 or any(not isinstance(m, str) or not valid_domain(m) for m in members):
            raise InvalidAction("Invalid member list")
        visibility = group.get("visibility")
        if visibility not in ("public", "private"):
            raise InvalidAction("Invalid group visibility")
        return {
            "atoll": PROTOCOL_VERSION, "id": url, "owner": host, "visibility": visibility,
            "name": clean_string(group.get("name", slug), 100, "Group name", required=True),
            "summary": clean_string(group.get("summary", ""), 1000, "Group summary"),
            "join": "request" if group.get("join") == "request" and visibility == "public" else "invite",
            "members": list(dict.fromkeys(members)),
        }

    def _audience(self, action, *, post=False):
        kind = action.get("visibility") or "public"
        group = action.get("group") or ""
        if kind == "group" or group:
            definition = self._fetch_group(group)
            if self.domain not in definition["members"]:
                raise InvalidAction("Only group members can use this group as an audience")
            if post and definition["visibility"] == "public" and action.get("public") is not True:
                raise InvalidAction("This group is public. Choose a public group post to share with everyone.")
            return PUBLIC if post and definition["visibility"] == "public" else {"kind": "group", "group": group}
        if kind in ("public", "following"):
            return {"kind": kind}
        domains = action.get("domains", [])
        if kind != "direct" or not isinstance(domains, list) or not 1 <= len(domains) <= 100:
            raise InvalidAction("Choose public, following, direct recipients or a group")
        return {"kind": "direct", "domains": sorted({peer_domain(domain) for domain in domains})}

    def _visible(self, item, reader, snapshot, group_cache):
        if reader and reader in snapshot["blocked"]:
            return False
        audience = item["audience"]
        kind = audience["kind"]
        if kind == "public":
            return True
        if not reader:
            return False
        if kind == "direct":
            return reader in audience["domains"]
        if kind == "following":
            return reader in snapshot["following"]

        group_url = audience["group"]
        if group_url not in group_cache:
            try:
                owner, slug = peer_ref(group_url, "groups")
                group_cache[group_url] = snapshot["groups"].get(slug) if owner == self.domain else self._fetch_group(group_url)
            except (ValueError, OSError) as exc:
                LOG.info("Group authorization unavailable for %s (%s)", group_url, type(exc).__name__)
                group_cache[group_url] = None
        group = group_cache[group_url]
        return bool(group and reader in group["members"] and self.domain in group["members"])

    def _wire_item(self, item, reader, snapshot, group_cache, index, *, owner=False):
        if item["_atoll"].get("deleted"):
            return {
                "id": item["id"], "url": item["url"], "content_text": "",
                "date_modified": item["date_modified"], "_atoll": {"deleted": True},
            }
        result = {key: copy.deepcopy(value) for key, value in item.items() if key not in {"audience", "changed"}}
        links = self._links_for(item, reader, snapshot, group_cache, index, owner=owner)
        if links:
            result["_atoll"]["replies"] = links
        return result

    def _links_for(self, item, reader, snapshot, group_cache, index, *, owner=False):
        links = {}
        for event in index["events"].get(item["url"], ()):
            source = event["source"]
            source_domain, _ = peer_ref(source, "posts")
            if source_domain in snapshot["blocked"]:
                continue
            if not owner:
                if event["rel"] == "reaction" and not event.get("disclosed"):
                    continue
                if event["visibility"] != "public":
                    group = event.get("group")
                    if group:
                        if not self._visible(
                            {"audience": {"kind": "group", "group": group}}, reader, snapshot, group_cache,
                        ):
                            continue
                    elif event["rel"] == "reply" and reader != source_domain:
                        continue
            entry = {"url": source, "rel": event["rel"], "date": event["date"]}
            if event["rel"] == "reaction":
                entry["emoji"] = event["emoji"]
            links[source] = entry
        for child in index["children"].get(item["url"], ()):
            if owner or self._visible(child, reader, snapshot, group_cache):
                links[child["url"]] = {"url": child["url"], "rel": "reply", "date": child["date_published"]}
        return sorted(links.values(), key=lambda entry: (entry["date"], entry["url"]))[-LINK_LIMIT:]

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(self.data)

    def lookup(self, url):
        host, identifier = peer_ref(url, "posts")
        if host == self.domain:
            with self.lock:
                item = self.data["items"].get(identifier)
                if item and not item["_atoll"].get("deleted"):
                    return copy.deepcopy(item)
            raise InvalidAction("Post not found")
        with self.lock:
            if host in self.data["blocked"]:
                raise InvalidAction("This domain is blocked")
        status, data = self.federation.get(f"{url}.json")
        if status != 200:
            raise InvalidAction("Post is unavailable")
        item = validated_item(host, data)
        if item["id"] != identifier or item["_atoll"].get("deleted"):
            raise InvalidAction("Post is unavailable")
        return item

    def _group_invitation_responses(self, snapshot, url):
        group = snapshot["invited"].get(url)
        if (
            group is None
            or group["owner"] in snapshot["blocked"]
            or self.domain in group.get("members", ())
            or self.domain in snapshot["joined"].get(url, {}).get("members", ())
        ):
            return []
        return ["accept"] if url in snapshot["joined"] else ["accept", "decline"]

    def state(self):
        snapshot = self.snapshot()
        index = reply_index(snapshot)
        posts = {}
        for feed in snapshot["remote"].values():
            for item in feed.values():
                posts[item["url"]] = item
        for item in snapshot["threads"].values():
            posts[item["url"]] = item
        for item in snapshot["items"].values():
            if item["_atoll"].get("deleted") or types(item) in {"follow", "membership"} or action_item(item):
                continue
            own = self._wire_item(item, self.domain, snapshot, {}, index, owner=True)
            own["local"] = True
            own["audience"] = item["audience"]
            posts[item["url"]] = own
        # Render unfamiliar post kinds as notes, but suppress protocol-only items.
        posts = [
            item for item in posts.values()
            if not item["_atoll"].get("deleted")
            and types(item) not in {"follow", "membership"}
            and not action_item(item)
        ]
        migration = self.migration.state(snapshot)
        notices = [f"@{old} announced a move to @{new}" for old, new in migration["offers"].items()]
        notices += [f"{domain} requested to join {group['id']}" for group in snapshot["groups"].values() for domain in group["requests"]]
        recent_events = sorted(
            (
                event for event in snapshot["events"].values()
                if not event.get("hidden") and event["rel"] in {"mention", "reply", "reaction", "follow"}
            ),
            key=lambda event: event["date"],
            reverse=True,
        )
        notices += [
            f"{event['rel'].capitalize()} from {urlsplit(event['source']).hostname}: {event['source']}"
            for event in recent_events[:35]
        ]
        if snapshot["outgoing"]:
            notices.append(f"{len(snapshot['outgoing'])} notification(s) awaiting delivery")
        with self.lock:
            sync_errors = list(self.sync_errors)
        invited = {}
        for url, group in sorted(snapshot["invited"].items()):
            responses = self._group_invitation_responses(snapshot, url)
            if responses:
                invited[url] = {"source": invitation_source(group), "responses": responses}
        groups_by_url = {}
        for source in ("groups", "joined"):
            for group in snapshot[source].values():
                groups_by_url.setdefault(group["id"], group)
        for url in invited:
            groups_by_url.setdefault(url, snapshot["invited"][url])
        groups = [
            {key: value for key, value in group.items() if key not in {"invites", "invitation_order"}}
            for _, group in sorted(groups_by_url.items())
        ]
        visible_posts = []
        total_size = 0
        for post in entries_by_time(posts):
            total_size += len(json.dumps(post, ensure_ascii=True))
            if total_size > 12 * 1024 * 1024:
                notices.append("Showing the most recent posts within the terminal response limit")
                break
            visible_posts.append(post)
        return {
            "domain": self.domain, "name": self.name, "following": sorted(snapshot["following"]),
            "followers": sorted(snapshot["followers"]), "groups": groups,
            "invited": invited, "posts": visible_posts, "notices": notices + sync_errors,
            "blocked": snapshot["blocked"], "migration": migration,
            "profile_details": snapshot.get("profile_details", []),
        }

    def _detail_audience(self, entry):
        if "audience" in entry:
            audience = entry["audience"]
            if (not isinstance(audience, dict)
                    or not set(audience) <= {"kind", "group", "domains"}
                    or any(key in entry for key in ("visibility", "group", "domains"))):
                raise InvalidAction("Invalid or conflicting profile audience")
            entry = {**audience, "visibility": audience.get("kind")}
        kind = entry.get("visibility", "group" if "group" in entry else "public")
        if (not kind or (kind == "group" and not entry.get("group"))
                or ("group" in entry and kind != "group")
                or ("domains" in entry and kind != "direct")):
            raise InvalidAction("Invalid or conflicting profile audience")
        return self._audience(entry)

    def _set_profile_details(self, request):
        raw = request.get("details")
        if not isinstance(raw, list) or len(raw) > MAX_PROFILE_DETAILS:
            raise InvalidAction(f"Details must be a list of at most {MAX_PROFILE_DETAILS} entries")
        cleaned = [clean_profile_detail(entry, self._detail_audience) for entry in raw]
        with self.change():
            self.data["profile_details"] = cleaned
        return "Profile details updated"

    def action(self, request):
        action = clean_string(request.get("action"), 40, "Action", required=True)
        if action == "sync":
            self.refresh.set()
            return "Feed refresh queued"
        if action == "thread":
            return self._load_thread(request.get("url"))
        if action == "profile-details":
            return self._set_profile_details(request)
        if action in {"post", "reply", "react", "unreact"}:
            return self._publish(action, request)
        if action in {"edit", "delete", "hide-reply"}:
            return self._moderate(action, request)
        if action in {"follow", "unfollow", "block", "unblock"}:
            return self._peer_action(action, request)
        if action.startswith("group-"):
            return self._group_action(action, request)
        if action.startswith("migration-"):
            return self.migration.action(action, request)
        raise InvalidAction("Unknown action")

    def _publish(self, action, request):
        if action == "unreact":
            target = request.get("url")
            peer_ref(target, "posts")
            with self.change():
                existing = next(
                    (item for item in self.data["items"].values() if types(item) == "reaction" and match_refs(item, "reaction", target)),
                    None,
                )
                if not existing:
                    raise InvalidAction("No reaction to remove")
                self._erase(existing)
            return "Reaction removed"

        attachments = self._attachment_ids(request.get("attachments", []))
        if action == "react" and attachments:
            raise InvalidAction("Reactions cannot carry attachments")
        text = clean_string(request.get("text", ""), MAX_TEXT if action != "react" else 32, "Text", required=not attachments)
        title = clean_string(request.get("title", ""), 250, "Title")
        refs = []
        disclosed = False
        tags = []
        requested = clean_type(request.get("type")) if action != "react" else ""
        if action == "post":
            audience = self._audience(request, post=True)
            group = request.get("group") or ""
            kind = requested or ("article" if title else "note")
            tags = clean_tags(request.get("tags"))
        else:
            target = request.get("url")
            target_host, _ = peer_ref(target, "posts")
            parent = self.lookup(target)
            group = parent["_atoll"].get("group", "")
            target_public = parent["_atoll"]["visibility"] == "public"
            if group:
                definition = self._fetch_group(group)
                if self.domain not in definition["members"]:
                    raise InvalidAction("Only group members can participate")
                target_public = target_public and definition["visibility"] == "public"
            if action == "reply":
                kind = requested or ("article" if title else "note")
                tags = clean_tags(request.get("tags"))
                refs = [ref("reply", target)]
                if request.get("public") is True and target_public:
                    audience = PUBLIC
                elif group and not target_public:
                    audience = {"kind": "group", "group": group}
                elif target_host == self.domain and not target_public:
                    audience = parent["audience"]
                else:
                    audience = {"kind": "direct", "domains": [target_host]}
                    # A direct reply to a public group post is a separate private conversation.
                    group = ""
            else:
                if target_host == self.domain:
                    raise InvalidAction("You cannot react to your own post")
                text = resolve_reaction_emoji(text)
                # Emoji sequences can include joiners, modifiers, flags, and variation selectors.
                if not any(ord(character) > 0x2000 for character in text) or len(text.split()) != 1:
                    raise InvalidAction("Enter one emoji")
                kind = "reaction"
                title = ""
                disclosed = request.get("public") is True
                refs = [ref("reaction", target)]
                if disclosed and target_public:
                    audience = PUBLIC
                elif disclosed and group:
                    audience = {"kind": "group", "group": group}
                else:
                    audience = {"kind": "direct", "domains": [target_host]}
                    group = ""

        if kind not in {"reaction", "follow"}:
            refs.extend(mention_refs(text, audience, self.domain))

        with self.change():
            if kind == "reaction":
                for existing in self.data["items"].values():
                    if types(existing) == "reaction" and match_refs(existing, "reaction", target):
                        existing["content_text"] = text
                        existing["audience"] = audience
                        existing["_atoll"] = {"type": kind, "visibility": "public" if audience["kind"] == "public" else "restricted", "refs": refs}
                        if group:
                            existing["_atoll"]["group"] = group
                        if disclosed:
                            existing["_atoll"]["disclosed"] = True
                        existing["date_modified"] = existing["changed"] = now()
                        self._notice_targets(existing)
                        return "Reaction updated"
            item = self._new_item(text, audience, title=title, kind=kind, group=group, refs=refs,
                                  disclosed=disclosed, attachments=attachments)
            if tags:
                item["tags"] = tags
        return f"Published {item['url']}"

    def _moderate(self, action, request):
        if action == "hide-reply":
            source = request.get("url")
            peer_ref(source, "posts")
            with self.change():
                affected = [event for event in self.data["events"].values() if event["source"] == source and event["rel"] in {"reply", "reaction"}]
                for event in affected:
                    event["hidden"] = True
                    _, item_id = peer_ref(event["target"], "posts")
                    if item_id in self.data["items"]:
                        self.data["items"][item_id]["changed"] = now()
            if not affected:
                raise InvalidAction("Reply not found")
            return "Reply hidden"
        identifier = clean_string(request.get("id"), 64, "Post ID", required=True)
        with self.change():
            item = self.data["items"].get(identifier)
            if (
                not item
                or item["_atoll"].get("deleted")
                or action_item(item)
                or (types(item) not in {"note", "article"} and not types(item).startswith("x-"))
            ):
                raise InvalidAction("Your post was not found")
            if action == "delete":
                self._erase(item)
                return "Post deleted"
            if "attachments" in request:
                ids = self._attachment_ids(request["attachments"])
                if ids:
                    item["attachments"] = self._attachment_records(item["id"], ids)
                else:
                    item.pop("attachments", None)
            item["content_text"] = clean_string(
                request.get("text", item["content_text"]), MAX_TEXT, "Text", required=not item.get("attachments"),
            )
            had_title = bool(item.get("title"))
            if "title" in request:
                title = clean_string(request["title"], 250, "Title")
                if title:
                    item["title"] = title
                else:
                    item.pop("title", None)
            if "type" in request:
                requested = clean_type(request["type"])
                item["_atoll"]["type"] = requested or ("article" if item.get("title") else "note")
            elif not types(item).startswith("x-") and bool(item.get("title")) != had_title:
                item["_atoll"]["type"] = "article" if item.get("title") else "note"
            if "tags" in request:
                tags = clean_tags(request["tags"])
                if tags:
                    item["tags"] = tags
                else:
                    item.pop("tags", None)
            previous = item["_atoll"].get("refs", [])
            item["_atoll"]["refs"] = [link for link in previous if link["rel"] != "mention"]
            item["_atoll"]["refs"].extend(mention_refs(item["content_text"], item["audience"], self.domain))
            item["date_modified"] = item["changed"] = now()
            self._notice_targets(item, extra=[link["url"] for link in previous if link["rel"] == "mention"])
        return "Post updated"

    def _peer_action(self, action, request):
        domain = peer_domain(request.get("domain"))
        if domain == self.domain:
            raise InvalidAction("Choose another instance")
        if action == "follow":
            with self.lock:
                if domain in self.data["blocked"]:
                    raise InvalidAction("Unblock this domain before following it")
            status, profile = self.federation.get(f"https://{domain}{INSTANCE_DOCUMENT}")
            if status != 200 or not matches_instance_document(profile, domain):
                raise InvalidAction("The domain has no supported Atoll instance")
        with self.change():
            following = self.data["following"]
            blocked = self.data["blocked"]
            if action == "unblock":
                if domain in blocked:
                    blocked.remove(domain)
                return f"Unblocked {domain}"
            if action == "follow":
                if domain in blocked:
                    raise InvalidAction("Unblock this domain before following it")
                if domain not in following and len(following) >= MAX_PEERS:
                    raise InvalidAction("Following limit reached")
                previous = following.get(domain)
                public = request.get("public") is True
                if previous is not None and bool(previous) == public:
                    return f"Already following {domain}"
                if previous:
                    self._erase(self.data["items"][previous])
                following[domain] = ""
                if public:
                    item = self._new_item("", PUBLIC, kind="follow", refs=[ref("follow", f"https://{domain}/")])
                    following[domain] = item["id"]
                for item in self.data["items"].values():
                    if item["audience"]["kind"] == "following":
                        item["changed"] = now()
                self.refresh.set()
                return f"Following {domain}"
            if domain in following:
                previous = following.pop(domain)
                if previous:
                    self._erase(self.data["items"][previous])
            for stream in list(self.data["remote"]):
                if stream.split(" ", 1)[0] == domain:
                    del self.data["remote"][stream]
            for url in list(self.data["threads"]):
                if urlsplit(url).hostname == domain:
                    del self.data["threads"][url]
            if action == "block":
                if domain not in blocked:
                    blocked.append(domain)
                self.data["followers"].pop(domain, None)
                for key, event in list(self.data["events"].items()):
                    if urlsplit(event["source"]).hostname == domain:
                        del self.data["events"][key]
                for key, event in list(self.data["outgoing"].items()):
                    if urlsplit(event["target"]).hostname == domain:
                        del self.data["outgoing"][key]
                for key, event in list(self.data["incoming"].items()):
                    if urlsplit(event["source"]).hostname == domain:
                        del self.data["incoming"][key]
                for group_url in list(self.data["invited"]):
                    if urlsplit(group_url).hostname == domain:
                        del self.data["invited"][group_url]
                for group_url in list(self.data["joined"]):
                    if urlsplit(group_url).hostname == domain:
                        del self.data["joined"][group_url]
                        self._drop_group_cache(group_url)
                for group in self.data["groups"].values():
                    self._remove_member(group, domain)
                return f"Blocked {domain}"
        return f"Unfollowed {domain}"

    def _check_group_response(self, owner, url, response, source):
        if owner in self.data["blocked"]:
            raise InvalidAction("This domain is blocked")
        if response is None:
            return
        responses = self._group_invitation_responses(self.data, url)
        if not responses or invitation_source(self.data["invited"][url]) != source:
            raise InvalidAction("This invitation is no longer pending")
        if response not in responses:
            raise InvalidAction("You already joined or requested this group. Use Leave a group to withdraw.")

    def _clear_group_invitation(self, url, *, observed_order=()):
        pending = self.data["invited"].pop(url, {})
        order = max(observed_order, tuple(pending.get("invitation_order", ())))
        if order:
            answered = self.data.setdefault("answered_invitations", {})
            answered[url] = max(order, tuple(answered.get(url, ())))

    def _group_action(self, action, request):
        if action == "group-create":
            slug = clean_string(request.get("slug"), 64, "Group slug", required=True)
            if not re.fullmatch(GROUP_SLUG, slug):
                raise InvalidAction("Use lowercase letters, digits and hyphens for the group slug")
            name = clean_string(request.get("name"), 100, "Group name", required=True)
            summary = clean_string(request.get("summary", ""), 1000, "Group summary")
            visibility = request.get("visibility", "private")
            if visibility not in ("public", "private"):
                raise InvalidAction("Select public or private")
            with self.change():
                if slug in self.data["groups"]:
                    raise InvalidAction("This group already exists")
                group_url = f"{self.origin}/groups/{slug}"
                self.data["groups"][slug] = {
                    "atoll": PROTOCOL_VERSION, "id": group_url, "owner": self.domain, "name": name, "summary": summary,
                    "visibility": visibility, "join": "request" if visibility == "public" else "invite",
                    "members": [self.domain], "invites": [], "requests": [],
                }
            return f"Created {group_url}"

        group_url = request.get("group")
        owner, slug = peer_ref(group_url, "groups")
        invitation = action == "group-invitation"
        if invitation or action in {"group-join", "group-leave"}:
            if owner == self.domain:
                raise InvalidAction("You own this group")
            response = None
            source = request.get("source")
            if invitation:
                response = request.get("response")
                if response not in ("accept", "decline"):
                    raise InvalidAction("Choose whether to accept or decline the invitation")
            joining = action == "group-join" or response == "accept"
            if joining:
                with self.lock:
                    self._check_group_response(owner, group_url, response, source)
                    pending = self.data["invited"].get(group_url) if invitation else None
                try:
                    group = self._fetch_group(group_url)
                except GroupUnavailable:
                    if pending is not None:
                        with self.change():
                            if self.data["invited"].get(group_url) is pending:
                                self._clear_group_invitation(group_url)
                    raise
            with self.change():
                self._check_group_response(owner, group_url, response, source)
                if joining:
                    if group_url not in self.data["joined"] and len(self.data["joined"]) >= MAX_PEERS:
                        raise InvalidAction("Group limit reached")
                    self.data["joined"][group_url] = group
                else:
                    self.data["joined"].pop(group_url, None)
                    self._drop_group_cache(group_url)
                self._clear_group_invitation(group_url)
                rel = "join" if joining else "leave"
                self._new_item("", {"kind": "direct", "domains": [owner]}, refs=[ref(rel, group_url)])
            if joining:
                return "Join sent. Refresh for membership status"
            return "Decline sent" if invitation else "Leave sent"
        domain = peer_domain(request.get("domain"))
        if owner != self.domain or domain == self.domain:
            raise InvalidAction("Choose a member of a group you own")
        with self.change():
            group = self.data["groups"].get(slug)
            if not group:
                raise InvalidAction("Group not found")
            if action == "group-invite":
                if domain in self.data["blocked"]:
                    raise InvalidAction("This domain is blocked")
                if domain not in group["invites"] and domain not in group["members"]:
                    if len(group["invites"]) >= 250:
                        raise InvalidAction("Invitation limit reached")
                    group["invites"].append(domain)
                    self._new_item(
                        "", {"kind": "direct", "domains": [domain]},
                        refs=[ref("invite", group_url), ref("mention", f"https://{domain}/")],
                    )
            elif action == "group-remove":
                self._remove_member(group, domain)
            elif action == "group-accept":
                if domain in self.data["blocked"]:
                    raise InvalidAction("This domain is blocked")
                if domain not in group["requests"]:
                    raise InvalidAction("No pending request from this domain")
                self._add_member(group, domain)
            else:
                raise InvalidAction("Unknown group action")
        return f"Updated {group_url}"

    def _remove_member(self, group, domain):
        for field in ("members", "invites", "requests"):
            if domain in group[field]:
                group[field].remove(domain)
        self._drop_group_cache(group["id"], group["members"])

    def _add_member(self, group, domain):
        if domain not in group["members"]:
            if len(group["members"]) >= 250:
                raise InvalidAction("The group has reached its membership limit")
            group["members"].append(domain)
        for key in ("invites", "requests"):
            if domain in group[key]:
                group[key].remove(domain)
        for item in self.data["items"].values():
            if item["audience"].get("group") == group["id"]:
                item["changed"] = now()

    def feed(self, reader, query):
        groups = query.get("group", [])
        if len(groups) > 10:
            raise InvalidAction("Too many groups")
        for group in groups:
            peer_ref(group, "groups")
        since = query.get("since", [""])[0]
        before = query.get("before", [""])[0]
        if since:
            since = timestamp(since)
        if before:
            cutoff_time, sep, cutoff_id = before.rpartition(",")
            if not sep or not re.fullmatch(ITEM_ID, cutoff_id):
                raise InvalidAction("Invalid page cursor")
            cutoff = (timestamp(cutoff_time), cutoff_id)
        snapshot = self.snapshot()
        group_cache = {}
        page = []
        feed = {"version": "https://jsonfeed.org/version/1.1", "title": self.name, "home_page_url": self.origin, "feed_url": f"{self.origin}/feed.json", "items": []}
        for item in entries_by_time(snapshot["items"].values()):
            group = item["_atoll"].get("group", "")
            if group not in (groups or [""]):
                continue
            if types(item) == "follow" or (item["_atoll"].get("deleted") and not since):
                continue
            if since and timestamp(item["changed"]) < since:
                continue
            if before and (timestamp(item["date_published"]), item["id"]) >= cutoff:
                continue
            if not self._visible(item, reader, snapshot, group_cache):
                continue
            page.append(item)
            if len(page) > PAGE_SIZE:
                break
        index = reply_index(snapshot)
        feed["items"] = [self._wire_item(item, reader, snapshot, group_cache, index) for item in page[:PAGE_SIZE]]
        if len(page) > PAGE_SIZE:
            last = page[PAGE_SIZE - 1]
            params = {"group": groups, "before": f"{last['date_published']},{last['id']}"}
            if since:
                params["since"] = query["since"]
            feed["next_url"] = f"{self.origin}/feed.json?{urlencode(params, doseq=True)}"
        return feed

    def item(self, identifier, reader):
        snapshot = self.snapshot()
        item = snapshot["items"].get(identifier)
        group_cache = {}
        compatible_reaction = (
            self.upstream_compatible
            and item is not None
            and types(item) == "reaction"
            and item["_atoll"].get("disclosed") is True
            and item.get("audience", {}).get("kind") == "direct"
        )
        if item and (compatible_reaction or self._visible(item, reader, snapshot, group_cache)):
            return self._wire_item(item, reader, snapshot, group_cache, reply_index(snapshot))
        return None

    def group(self, slug, reader):
        snapshot = self.snapshot()
        group = snapshot["groups"].get(slug)
        if not group or (reader and reader in snapshot["blocked"]):
            return None
        member = reader in group["members"]
        if group["visibility"] == "private" and not member and reader not in group["invites"]:
            return None
        result = {key: value for key, value in group.items() if key not in {"invites", "requests", "members"}}
        result["atoll"] = PROTOCOL_VERSION
        if member or group["visibility"] == "public":
            result["members"] = group["members"]
        return result

    def follows(self, outgoing, query):
        snapshot = self.snapshot()
        if outgoing:
            follows = [
                {"domain": domain, "url": snapshot["items"][item_id]["url"], "date": snapshot["items"][item_id]["date_published"]}
                for domain, item_id in snapshot["following"].items() if item_id
            ]
        else:
            follows = list(snapshot["followers"].values())
        total = len(follows)
        follows.sort(key=lambda entry: (entry["date"], entry["domain"]), reverse=True)
        before = query.get("before", [""])[0]
        if before:
            date, separator, domain = before.rpartition(",")
            if not separator:
                raise InvalidAction("Invalid follower cursor")
            peer_domain(domain)
            cutoff = (timestamp(date), domain)
            follows = [entry for entry in follows if (timestamp(entry["date"]), entry["domain"]) < cutoff]
        result = {"total": total, "items": follows[:PAGE_SIZE]}
        if len(follows) > PAGE_SIZE:
            last = follows[PAGE_SIZE - 1]
            path = "following" if outgoing else "followers"
            result["next_url"] = f"{self.origin}/{path}.json?" + urlencode({"before": f"{last['date']},{last['domain']}"})
        return result

    def accept_mention(self, reader, source, target):
        source_host, _ = peer_ref(source, "posts")
        if not reader or source_host != reader or source_host == self.domain:
            raise InvalidAction("A signed Atoll source is required")
        if target == self.origin + "/":
            kind, identifier = "profile", ""
        elif urlsplit(target).path.startswith("/groups/"):
            kind = "groups"
            host, identifier = peer_ref(target, kind)
            if host != self.domain:
                raise InvalidAction("Target not found")
        else:
            kind = "posts"
            host, identifier = peer_ref(target, kind)
            if host != self.domain:
                raise InvalidAction("Target not found")
        if kind == "posts":
            snapshot = self.snapshot()
            item = snapshot["items"].get(identifier)
            if not item or item["_atoll"].get("deleted") or not self._visible(item, reader, snapshot, {}):
                raise InvalidAction("Target not found")
        if kind == "groups" and self.group(identifier, reader) is None:
            raise InvalidAction("Target not found")
        with self.change():
            if reader in self.data["blocked"]:
                raise InvalidAction("Target not found")
            key = f"{source} {target}"
            if key not in self.data["incoming"] and len(self.data["incoming"]) >= MAX_INCOMING:
                raise InvalidAction("Notification queue is full")
            self.data["incoming"][key] = {"source": source, "target": target, "due": now(), "tries": 0}

    def _verify_reference(self, source, target):
        source_host, identifier = peer_ref(source, "posts")
        status, raw = self.federation.get(f"{source}.json")
        if status == 404 and raw == missing("item", identifier):
            return None, None
        if status != 200:
            raise OSError("could not verify referenced content")
        item = validated_item(source_host, raw)
        if item["id"] != identifier:
            raise ValueError("mismatched ID")
        if item["_atoll"].get("deleted"):
            return None, None
        matching = next((link["rel"] for link in item["_atoll"].get("refs", []) if link["url"] == target), None)
        return item, matching

    def _process_notification(self, record):
        source, target = record["source"], record["target"]
        source_host, _ = peer_ref(source, "posts")
        with self.lock:
            if source_host in self.data["blocked"]:
                return
        item, rel = self._verify_reference(source, target)
        order = (item.get("date_published") or item["date_modified"], source) if item else ()
        if item and rel == "mention":
            invitation = next((link["url"] for link in item["_atoll"].get("refs", []) if link["rel"] == "invite"), "")
            if invitation and target == self.origin + "/":
                try:
                    invitation_host, _ = peer_ref(invitation, "groups")
                except ValueError:
                    invitation = ""
                else:
                    if invitation_host != source_host:
                        invitation = ""
                    else:
                        try:
                            definition = self._fetch_group(invitation)
                        except ValueError:
                            invitation = ""
            else:
                invitation = ""
        else:
            invitation = ""

        with self.change():
            if source_host in self.data["blocked"]:
                return
            key = f"{source} {target}"
            if item is None or not rel:
                self.data["events"].pop(key, None)
                entry = self.data["followers"].get(source_host)
                if entry and entry["url"] == source:
                    self.data["followers"].pop(source_host, None)
                self.data["threads"].pop(source, None)
            elif invitation:
                if self.domain in definition["members"]:
                    self._clear_group_invitation(invitation, observed_order=order)
                elif invitation in self.data["invited"] or len(self.data["invited"]) < MAX_PEERS:
                    answered = self.data.get("answered_invitations", {}).get(invitation, ())
                    if order <= tuple(answered):
                        return
                    previous = self.data["invited"].get(invitation, {})
                    if tuple(previous.get("invitation_order", ())) <= order:
                        self.data["invited"][invitation] = {**definition, "invitation_order": order}
            elif rel == "follow" and target == self.origin + "/" and item["_atoll"]["visibility"] == "public" and types(item) == "follow":
                old = self.data["followers"].get(source_host)
                date = item.get("date_published", item.get("date_modified"))
                if not old or old["date"] <= date:
                    self.data["followers"][source_host] = {"domain": source_host, "url": source, "date": date}
                self._remember_event(key, source, target, rel, item)
            elif rel in {"join", "leave"}:
                group_owner, slug = peer_ref(target, "groups")
                group = self.data["groups"].get(slug)
                if group_owner != self.domain or not group or item["_atoll"]["visibility"] != "restricted":
                    return
                membership_key = f"{source_host} {target}"
                records = self.data.setdefault("membership_events", {})
                if membership_key in records and tuple(records[membership_key]) >= order:
                    return
                if rel == "leave":
                    self._remove_member(group, source_host)
                elif source_host in group["invites"]:
                    self._add_member(group, source_host)
                elif group["join"] == "request" and source_host not in group["members"] and source_host not in group["requests"]:
                    if len(group["requests"]) >= 250:
                        raise InvalidAction("Too many group requests")
                    group["requests"].append(source_host)
                records[membership_key] = order
            elif rel in {"reply", "reaction"}:
                owner, target_id = peer_ref(target, "posts")
                existing = self.data["items"].get(target_id)
                if owner != self.domain or not existing or existing["_atoll"].get("deleted"):
                    return
                if rel == "reaction" and types(item) != "reaction":
                    return
                source_group = item["_atoll"].get("group")
                if source_group and source_group != existing["_atoll"].get("group"):
                    return
                if rel == "reaction":
                    # One active reaction per author and target on this instance.
                    for other_key, event in list(self.data["events"].items()):
                        if other_key != key and event["rel"] == rel and event["target"] == target and urlsplit(event["source"]).hostname == source_host:
                            if event["date"] > (item.get("date_published") or item["date_modified"]):
                                return
                            del self.data["events"][other_key]
                self._remember_event(key, source, target, rel, item)
                self._remember_thread(source, item)
            elif rel == "mention" and target == self.origin + "/":
                self._remember_event(key, source, target, rel, item)
                self._remember_thread(source, item)
            if target.startswith(self.origin + "/posts/"):
                _, target_id = peer_ref(target, "posts")
                if target_id in self.data["items"]:
                    self.data["items"][target_id]["changed"] = now()

    def _remember_event(self, key, source, target, rel, item):
        old = self.data["events"].get(key, {})
        if not old and len(self.data["events"]) >= 5000:
            raise InvalidAction("Notification index is full")
        self.data["events"][key] = {
            "source": source, "target": target, "rel": rel,
            "date": item.get("date_published") or item["date_modified"],
            "visibility": item["_atoll"]["visibility"], "group": item["_atoll"].get("group", ""),
            "emoji": item["content_text"][:32], "disclosed": item["_atoll"].get("disclosed", False),
            "hidden": old.get("hidden", False),
        }

    def _remember_thread(self, source, item):
        index = self.data["threads"]
        index.pop(source, None)
        index[source] = item
        if len(index) > 300:
            del index[next(iter(index))]

    def _load_thread(self, url):
        host, _ = peer_ref(url, "posts")
        target = self.lookup(url)
        if host == self.domain:
            snapshot = self.snapshot()
            links = self._links_for(target, self.domain, snapshot, {}, reply_index(snapshot), owner=True)
        else:
            links = target["_atoll"].get("replies", [])
        replies = {}
        withdrawn = set()
        for link in links[-30:]:
            if link["rel"] not in {"reply", "reaction"}:
                continue
            try:
                item = self.lookup(link["url"])
            except OSError:
                continue
            except ValueError:
                withdrawn.add(link["url"])
                continue
            if match_refs(item, link["rel"], url):
                replies[item["url"]] = item
            else:
                withdrawn.add(link["url"])
        with self.change():
            for withdrawn_url in withdrawn:
                self.data["threads"].pop(withdrawn_url, None)
            if host != self.domain:
                self._remember_thread(url, target)
            for item in replies.values():
                if urlsplit(item["url"]).hostname != self.domain:
                    self._remember_thread(item["url"], item)
        return f"Loaded thread with {len(replies)} verified interactions"

    def _pull_stream(self, domain, group=""):
        origin = f"https://{domain}"
        address = f"{origin}/feed.json"
        if group:
            address += "?" + urlencode({"group": group})
        items = {}
        seen = set()
        for _ in range(MAX_PAGES):
            if not address or address in seen or len(address) > 4096:
                break
            parts = parse_peer_url(address)
            if parts.hostname != domain or parts.path != "/feed.json":
                raise InvalidAction("Feed pagination left its origin")
            seen.add(address)
            status, feed = self.federation.get(address, timeout=5)
            if status != 200 or not isinstance(feed, dict) or not isinstance(feed.get("items"), list):
                raise OSError("Feed unavailable")
            for raw in feed["items"][:PAGE_SIZE * 3]:
                try:
                    item = validated_item(domain, raw)
                except ValueError:
                    continue
                if item["_atoll"].get("deleted"):
                    items.pop(item["id"], None)
                elif item["_atoll"].get("group", "") == group:
                    items.setdefault(item["id"], item)
            address = feed.get("next_url", "")
            if not isinstance(address, str):
                break

        with self.change():
            if domain in self.data["blocked"]:
                return 0
            if group:
                owner, slug = peer_ref(group, "groups")
                if owner == self.domain:
                    definition = self.data["groups"].get(slug)
                else:
                    definition = self.data["joined"].get(group)
                if not definition or self.domain not in definition["members"] or domain not in definition["members"]:
                    return 0
            elif domain not in self.data["following"]:
                return 0
            stream = f"{domain} {group}"
            old = self.data["remote"].get(stream, {})
            self.data["remote"][stream] = items
            for identifier, item in old.items():
                cached = self.data["threads"].get(item["url"])
                if cached and identifier not in items:
                    del self.data["threads"][item["url"]]
            for item in items.values():
                if item["url"] in self.data["threads"]:
                    self._remember_thread(item["url"], item)
        return len(items)

    def sync(self):
        if not self.sync_lock.acquire(blocking=False):
            return "Refresh already running"
        try:
            return self._sync()
        finally:
            self.sync_lock.release()

    def _sync(self):
        self._prune_media()
        snapshot = self.snapshot()
        self.migration.refresh(snapshot["following"])
        result_count = 0
        failures = []
        streams = {(domain, "") for domain in snapshot["following"]}
        groups = list(snapshot["groups"].values())
        for url in snapshot["joined"]:
            if self.stop.is_set():
                break
            with self.lock:
                joined = self.data["joined"].get(url)
                pending = self.data["invited"].get(url)
            if joined is None:
                continue
            try:
                group = self._fetch_group(url)
            except GroupUnavailable:
                group = None
            except (ValueError, OSError):
                failures.append(f"Could not refresh group {url}")
                continue
            with self.change():
                # A join or invitation may be replaced while the group request is in flight.
                if self.data["joined"].get(url) is not joined or self.data["invited"].get(url) is not pending:
                    continue
                if group is None:
                    del self.data["joined"][url]
                    self._clear_group_invitation(url)
                    self._drop_group_cache(url)
                    failures.append(f"Group access ended for {url}")
                    continue
                self.data["joined"][url] = group
                if self.domain in group["members"]:
                    self._clear_group_invitation(url)
                members = group["members"] if self.domain in group["members"] else []
                self._drop_group_cache(url, members)
            if self.domain in group["members"]:
                groups.append(group)
        for group in groups:
            for member in group["members"]:
                if member != self.domain and member not in snapshot["blocked"]:
                    streams.add((member, group["id"]))

        # Parallelize bounded lookups so a slow peer does not delay healthy ones.
        def pull(stream):
            domain, group = stream
            if self.stop.is_set():
                return 0, ""
            try:
                return self._pull_stream(domain, group), ""
            except (OSError, ValueError):
                return 0, f"Could not refresh {domain}" + (f" in {group}" if group else "")

        with ThreadPoolExecutor(max_workers=8) as pool:
            for count, error in pool.map(pull, sorted(streams)):
                result_count += count
                if error:
                    failures.append(error)
        with self.lock:
            self.sync_errors = failures
        return f"Refreshed {result_count} items across {len(streams)} feeds" + (f" ({len(failures)} unavailable)" if failures else "")

    def _drop_group_cache(self, group, members=()):
        for stream in list(self.data["remote"]):
            domain, _, group_url = stream.partition(" ")
            if group_url == group and domain not in members:
                del self.data["remote"][stream]
        for address, item in list(self.data["threads"].items()):
            if item["_atoll"].get("group") == group and urlsplit(address).hostname not in members:
                del self.data["threads"][address]

    def start_background(self, interval):
        for name, worker in (
            ("atoll-poll", lambda: self._poll_loop(interval)),
            ("atoll-notifications", self._notification_loop),
        ):
            thread = threading.Thread(target=worker, name=name)
            thread.start()
            self.workers.append(thread)

    def stop_background(self):
        self.stop.set()
        self.wake.set()
        self.refresh.set()
        for thread in self.workers:
            thread.join()

    def _poll_loop(self, interval):
        while not self.stop.is_set():
            self.refresh.wait(interval)
            self.refresh.clear()
            if not self.stop.is_set():
                try:
                    self.sync()
                except (ValueError, OSError):
                    LOG.exception("Could not refresh feeds")

    def _notification_loop(self):
        while not self.stop.is_set():
            self.wake.wait(2)
            self.wake.clear()
            while not self.stop.is_set():
                with self.lock:
                    incoming = next(
                        ((key, event) for key, event in self.data["incoming"].items()
                         if event.get("due", "") <= now()),
                        None,
                    )
                    outgoing = next(
                        ((key, event) for key, event in self.data["outgoing"].items() if event["due"] <= now()),
                        None,
                    )
                if not incoming and not outgoing:
                    break
                try:
                    if incoming:
                        self._receive_one(*incoming)
                    if outgoing:
                        self._send_one(*outgoing)
                except OSError:
                    LOG.exception("Could not save notification state")
                    break

    def _receive_one(self, key, event):
        retry = False
        try:
            self._process_notification(event)
        except OSError:
            retry = event.get("tries", 0) < 6
        except ValueError as exc:
            LOG.info("Notification could not be verified (%s)", type(exc).__name__)
        with self.change():
            if self.data["incoming"].get(key) == event:
                if retry:
                    self.data["incoming"][key] = self._delay(event)
                else:
                    del self.data["incoming"][key]

    def _send_one(self, key, event):
        failed = False
        try:
            peer = parse_peer_url(event["target"]).hostname
            self.federation.mention(peer, event["source"], event["target"])
        except (OSError, ValueError):
            failed = True
        with self.change():
            if self.data["outgoing"].get(key) != event:
                return
            if not failed:
                del self.data["outgoing"][key]
                return
            self.data["outgoing"][key] = self._delay(event)

    @staticmethod
    def _delay(event):
        tries = event.get("tries", 0) + 1
        duration = min(3600, 5 * 2 ** min(tries, 10))
        due = (datetime.now(timezone.utc) + timedelta(seconds=duration)).isoformat(timespec="microseconds").replace("+00:00", "Z")
        return {**event, "tries": tries, "due": due}


def missing(kind, identifier):
    return {"error": f"{kind} {identifier} not found"}


class AtollHTTPServer(ThreadingHTTPServer):
    daemon_threads = False
    request_queue_size = 64

    def __init__(self, address, instance, *, owner):
        self.instance = instance
        self.owner = owner
        self.slots = threading.BoundedSemaphore(16 if owner else 32)
        super().__init__(address, AtollHandler)

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(10)
        return connection, address

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        def expire_request():
            try:
                request.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

        deadline = None
        if not self.owner:
            deadline = threading.Timer(45, expire_request)
            deadline.daemon = True
            deadline.start()
        try:
            super().process_request_thread(request, client_address)
        finally:
            if deadline is not None:
                deadline.cancel()
            self.slots.release()


class AtollHandler(BaseHTTPRequestHandler):
    server_version = "AtollTUI/1"

    def log_message(self, _format, *_args):
        # Request targets and headers can contain restricted identifiers and credentials.
        pass

    def do_GET(self):
        self.dispatch()

    def do_POST(self):
        self.dispatch()

    def document(self, status, value):
        data = json.dumps(value, ensure_ascii=True, separators=(",", ":")).encode("ascii")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def text_document(self, status, text):
        data = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def redirect(self, location):
        self.send_response(302)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()

    def content_length(self, maximum):
        lengths = self.headers.get_all("Content-Length") or []
        if self.headers.get("Transfer-Encoding") or len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,8}", lengths[0]):
            raise InvalidAction("A valid Content-Length is required")
        size = int(lengths[0])
        if size > maximum:
            raise InvalidAction("Request body is too large")
        return size

    def body(self):
        size = self.content_length(MAX_BODY)
        body = self.rfile.read(size)
        if len(body) != size:
            raise InvalidAction("Incomplete body")
        return body

    def json_body(self):
        if self.headers.get_content_type() != "application/json":
            raise InvalidAction("Expected JSON")
        body = json.loads(self.body())
        if not isinstance(body, dict):
            raise InvalidAction("Expected a JSON object")
        return body

    def media_response(self, file, metadata):
        with file:
            self.send_response(200)
            self.send_header("Content-Type", metadata["mime_type"])
            self.send_header("Content-Length", str(metadata["size"]))
            filename = quote(metadata["name"], safe="")
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{filename}")
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("Content-Security-Policy", "default-src 'none'; sandbox")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            try:
                shutil.copyfileobj(file, self.wfile, length=128 * 1024)
            except OSError:
                self.close_connection = True
                LOG.debug("Attachment transfer interrupted", exc_info=True)

    def dispatch(self):
        try:
            if len(self.path) > 4096 or not self.path.startswith("/") or self.path.startswith("//"):
                raise InvalidAction("Invalid request target")
            parts = urlsplit(self.path)
            if self.server.owner:
                self.owner_request(parts.path)
            else:
                self.federation_request(parts)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            return
        except (UnicodeError, ValueError, RecursionError) as exc:
            self.document(400, {"error": str(exc)[:250]})
        except OSError:
            LOG.warning("Request could not complete", exc_info=True)
            self.document(503, {"error": "Service or peer temporarily unavailable"})

    def owner_request(self, path):
        instance = self.server.instance
        supplied = self.headers.get("Authorization", "")
        if not hmac.compare_digest(supplied.encode("latin-1"), f"Bearer {instance.token}".encode("ascii")):
            self.document(401, {"error": "Unauthorized"})
        elif self.command == "GET" and path == "/api/state":
            self.document(200, instance.state())
        elif self.command == "POST" and path == "/api/action":
            self.document(200, {"message": instance.action(self.json_body())})
        elif self.command == "POST" and path == "/api/media":
            size = self.content_length(MAX_UPLOAD)
            names = self.headers.get_all("X-Atoll-Filename") or []
            if len(names) != 1 or not names[0].isascii() or len(names[0]) > 4096:
                raise InvalidAction("An encoded attachment filename is required")
            metadata = instance.media_store.upload(self.rfile, size, unquote(names[0], errors="strict"))
            self.document(201, metadata)
        elif self.command == "POST" and path == "/api/media/download":
            request = self.json_body()
            self.media_response(*instance.download_attachment(request.get("post"), request.get("url")))
        else:
            self.document(404, {"error": "Not found"})

    def federation_request(self, parts):
        instance = self.server.instance
        path = parts.path
        request_body = self.body() if self.command == "POST" and path == "/webmention" else b""
        if self.command == "GET" and path == "/":
            self.redirect("/llms.txt")
            return
        if self.command == "GET" and path == "/llms.txt":
            self.text_document(200, instance.llms_txt())
            return
        if self.command == "GET" and path == INSTANCE_DOCUMENT:
            self.document(200, instance.profile())
            return
        if self.command == "GET" and path == KEY_DIRECTORY:
            self.document(200, instance.federation.keys())
            return
        try:
            reader = instance.federation.requester(self.command, self.path, self.headers, request_body)
        except ValueError:
            self.document(401, {"error": "Invalid HTTP message signature"})
            return
        if self.command == "POST":
            if path != "/webmention":
                self.document(404, {"error": "Not found"})
                return
            if not reader:
                self.document(401, {"error": "A signed Atoll source is required"})
                return
            if self.headers.get_content_type() != "application/x-www-form-urlencoded":
                raise InvalidAction("Expected a Webmention form")
            params = parse_qs(request_body.decode("ascii"), strict_parsing=True, max_num_fields=2)
            if set(params) != {"source", "target"} or any(len(values) != 1 or len(values[0]) > 2048 for values in params.values()):
                raise InvalidAction("Expected one source and one target")
            instance.accept_mention(reader, params["source"][0], params["target"][0])
            self.document(202, {"status": "accepted"})
            return

        media = re.fullmatch(rf"/media/({ITEM_ID})/({MEDIA_ID.pattern})", path)
        if media:
            attachment = instance.federation_media(media[1], media[2], reader)
            if attachment is None:
                self.document(404, {"error": "Attachment not found"})
            else:
                self.media_response(*attachment)
            return
        if path == "/feed.json":
            self.document(200, instance.feed(reader, parse_qs(parts.query, max_num_fields=16)))
            return
        if path == "/profile.json":
            self.document(200, instance.profile_details(reader))
            return
        if path in {"/followers.json", "/following.json"}:
            self.document(200, instance.follows(path == "/following.json", parse_qs(parts.query, max_num_fields=8)))
            return
        match = re.fullmatch(rf"/posts/({ITEM_ID})\.json", path)
        if match:
            identifier = match[1]
            item = instance.item(identifier, reader)
            if item is None:
                self.document(404, missing("item", identifier))
            else:
                self.document(200, item)
            return
        match = re.fullmatch(rf"/groups/({GROUP_SLUG})\.json", path)
        if match:
            slug = match[1]
            group = instance.group(slug, reader)
            if group is None:
                self.document(404, missing("group", slug))
            else:
                self.document(200, group)
            return
        self.document(404, {"error": "Not found"})
