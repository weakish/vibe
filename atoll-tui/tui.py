"""Terminal client for the local Atoll owner API."""

import curses
from http.client import HTTPException
import ipaddress
import json
import os
from pathlib import Path
import stat
import sys
import time
import unicodedata
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import (
    HTTPRedirectHandler,
    ProxyHandler,
    Request,
    build_opener,
)

MAX_MEDIA_BYTES = 32 * 1024 * 1024
MAX_JSON_BYTES = 16 * 1024 * 1024
MAX_ATTACHMENTS = 8


class APIError(Exception):
    pass


class Cancelled(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class OwnerAPI:
    def __init__(self, base_url, token):
        url = urlsplit(base_url)
        try:
            loopback = ipaddress.ip_address(url.hostname or "").is_loopback
        except ValueError:
            loopback = False
        if (
            (url.scheme != "https" and not (url.scheme == "http" and loopback))
            or not url.hostname
            or url.username is not None
            or url.query
            or url.fragment
            or url.path not in ("", "/")
        ):
            raise ValueError("Use an HTTPS server URL or an HTTP loopback address.")
        if not token or not token.isascii() or not token.isprintable() or " " in token:
            raise ValueError("A valid owner token is required.")
        self.base_url = base_url.rstrip("/")
        self.headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
        self.opener = build_opener(ProxyHandler({}), NoRedirect())

    def request(self, path, fields=None):
        if fields is None:
            return self.exchange(path)
        return self.exchange(path, json.dumps(fields).encode("utf-8"), {"Content-Type": "application/json"})

    def exchange(self, path, body=None, extra_headers=None, *, binary=False):
        headers = {**self.headers, **(extra_headers or {})}
        request = Request(self.base_url + path, data=body, headers=headers)
        try:
            with self.opener.open(request, timeout=25) as response:
                limit = MAX_MEDIA_BYTES if binary else MAX_JSON_BYTES
                raw = response.read(limit + 1)
                if len(raw) > limit:
                    raise APIError("Server response is too large.")
                if binary:
                    length = response.headers.get("Content-Length")
                    if length is None or len(raw) != int(length):
                        raise APIError("Incomplete attachment download.")
                    return raw
                result = json.loads(raw)
                if not isinstance(result, dict):
                    raise APIError("Invalid server response.")
                return result
        except HTTPError as error:
            with error:
                try:
                    message = json.loads(error.read(32768)).get("error")
                except (ValueError, AttributeError):
                    message = None
            raise APIError(message or f"Server responded with HTTP {error.code}.") from None
        except (URLError, OSError, HTTPException) as error:
            reason = getattr(error, "reason", error)
            raise APIError(f"Could not reach the server ({reason}).") from None
        except ValueError:
            raise APIError("Invalid server response.") from None

    def state(self):
        return self.request("/api/state")

    def action(self, action, **fields):
        return self.request("/api/action", {"action": action, **fields}).get("message") or "Done."

    def upload(self, path):
        try:
            descriptor = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
            with os.fdopen(descriptor, "rb") as source:
                info = os.fstat(source.fileno())
                if not stat.S_ISREG(info.st_mode):
                    raise APIError("Choose a regular file.")
                if info.st_size > MAX_MEDIA_BYTES:
                    raise APIError("Attachments can be up to 32 MiB each.")
                data = source.read(MAX_MEDIA_BYTES + 1)
        except OSError as error:
            raise APIError(f"Could not read attachment ({error.strerror}).") from None
        if len(data) > MAX_MEDIA_BYTES:
            raise APIError("Attachments can be up to 32 MiB each.")
        attachment = self.exchange("/api/media", data, {
            "Content-Type": "application/octet-stream",
            "X-Atoll-Filename": quote(path.name, safe=""),
        })
        if not isinstance(attachment.get("id"), str) or not attachment["id"]:
            raise APIError("Invalid attachment metadata from server.")
        return attachment

    def download(self, post, url, path):
        body = json.dumps({"post": post, "url": url}).encode("utf-8")
        try:
            descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            raise APIError("That path already exists. Choose a new filename.") from None
        except OSError as error:
            raise APIError(f"Could not create file ({error.strerror}).") from None
        created = None
        try:
            with os.fdopen(descriptor, "wb") as destination:
                created = os.fstat(destination.fileno())
                destination.write(self.exchange("/api/media/download", body, {
                    "Content-Type": "application/json", "Accept": "application/octet-stream",
                }, binary=True))
        except BaseException as error:
            try:
                if created and os.path.samestat(created, path.lstat()):
                    path.unlink()
            except OSError:
                pass
            if isinstance(error, OSError):
                raise APIError(f"Could not save attachment ({error.strerror}).") from None
            raise


TABS = ("Timeline", "My posts", "People", "Groups", "Inbox")
ENTER = ("\n", "\r", curses.KEY_ENTER)
ESCAPE = "\x1b"
PALETTE = (
    ("n", "New post", "post"),
    ("p", "Reply to selected post", "reply"),
    ("x", "React to selected post", "react"),
    ("", "Remove your reaction", "unreact"),
    ("e", "Edit your selected post", "edit"),
    ("d", "Delete your selected post", "delete"),
    ("", "Hide a reply under your post", "hide-reply"),
    ("", "Save attachment", "save-attachment"),
    ("f", "Follow someone", "follow"),
    ("", "Unfollow someone", "unfollow"),
    ("", "Block a domain", "block"),
    ("", "Unblock a domain", "unblock"),
    ("", "Create group", "group-create"),
    ("", "Invite someone to a group", "group-invite"),
    ("", "Accept or decline a group invitation", "group-invitation"),
    ("", "Approve a group join request", "group-accept"),
    ("", "Remove a group member", "group-remove"),
    ("", "Join a group", "group-join"),
    ("", "Leave a group", "group-leave"),
    ("", "Announce or clear a domain move", "migration-set"),
    ("", "Confirm an old domain", "migration-confirm"),
    ("", "Revoke an old domain confirmation", "migration-revoke"),
    ("", "Follow a migration offer", "migration-follow"),
    ("r", "Sync remote feeds", "sync"),
)
SHORTCUTS = {key: action for key, _, action in PALETTE if key}


def terminal_text(value, multiline=False):
    """Untrusted content can occupy cells but cannot send terminal controls."""
    if not isinstance(value, str):
        return ""
    return "".join(
        " " if ch in ("\t", "\u00a0") or (ch == "\n" and not multiline) else ch
        for ch in value
        if ch.isprintable() or ch in ("\n", "\t", "\u00a0", "\u200c", "\u200d")
    )


def cells(ch):
    if unicodedata.category(ch) in ("Mn", "Me") or ch in ("\u200c", "\u200d"):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1


def wrap(text, width):
    """Wrap at terminal cells and keep source offsets for the composer caret."""
    width = max(1, width)
    lines = []
    start = used = 0
    for index, char in enumerate(text):
        size = cells(char)
        if char == "\n":
            lines.append((start, text[start:index]))
            start, used = index + 1, 0
        elif used and used + size > width:
            lines.append((start, text[start:index]))
            start, used = index, size
        else:
            used += size
    lines.append((start, text[start:]))
    return lines


def domain_of(url):
    try:
        return urlsplit(url).hostname or ""
    except ValueError:
        return ""


def details(post):
    return post.get("_atoll") or {}


def post_label(post):
    attachments = post.get("attachments", [])
    fallback = attachment_name(attachments[0]) if attachments else "Untitled"
    headline = post.get("title") or post.get("content_text") or fallback
    return terminal_text(headline).strip()


def attachment_name(attachment):
    return attachment.get("name") or attachment.get("title") or "Attachment"


def attachment_label(attachment):
    parts = [attachment_name(attachment)]
    if attachment.get("mime_type"):
        parts.append(attachment["mime_type"])
    size = attachment.get("size_in_bytes", attachment.get("size"))
    if isinstance(size, int) and size >= 0:
        parts.append(f"{size:,} bytes")
    return " · ".join(parts)


class Terminal:
    def __init__(self, screen, api):
        self.screen = screen
        self.api = api
        self.state = {}
        self.tab = 0
        self.index = 0
        self.offset = 0
        self.detail_offset = 0
        self.filter_url = ""
        self.filter_domain = ""
        self.thread = None
        self.status = ""
        self.next_refresh = time.monotonic()
        try:
            curses.curs_set(0)
        except curses.error:
            pass
        if curses.has_colors():
            try:
                curses.start_color()
                curses.use_default_colors()
                curses.init_pair(1, curses.COLOR_CYAN, -1)
            except curses.error:
                pass
        self.accent = curses.A_BOLD | (curses.color_pair(1) if curses.has_colors() else 0)

    def entries(self):
        if self.tab < 2:
            return [
                (post.get("url"), post_label(post), post)
                for post in self.state.get("posts", [])
                if (self.tab == 0 or post.get("local"))
                and (not self.filter_url or details(post).get("group") == self.filter_url)
                and (not self.filter_domain or domain_of(post.get("url", "")) == self.filter_domain)
            ]
        if self.tab == 2:
            following = set(self.state.get("following", []))
            followers = set(self.state.get("followers", []))
            blocked = set(self.state.get("blocked", []))
            return [(name, name, name) for name in sorted(following | followers | blocked)]
        if self.tab == 3:
            return [(g["id"], g["name"], g) for g in self.state.get("groups", [])]
        notices = [
            (
                f"invite:{group['id']}",
                f"Invitation to {group.get('name') or group['id']}",
                group,
            )
            for group in self.invitations()
        ]
        notices.extend((i, notice, notice) for i, notice in enumerate(self.state.get("notices", [])))
        migration = self.state.get("migration", {})
        if migration.get("moved_to"):
            notice = f"You announced a move to @{migration['moved_to']}."
            notices.append(("moved-to", notice, notice))
        for domain in migration.get("moved_from", []):
            notice = f"You confirmed a move from @{domain}."
            notices.append((f"moved-from:{domain}", notice, notice))
        return notices

    def selected(self):
        rows = self.entries()
        return rows[self.index] if 0 <= self.index < len(rows) else (None, "", None)

    def refresh(self):
        self.next_refresh = time.monotonic() + 20
        selected_id = self.selected()[0]
        self.state = self.api.state()
        rows = self.entries()
        positions = {key: index for index, (key, _, _) in enumerate(rows)}
        self.index = positions.get(selected_id, min(self.index, max(0, len(rows) - 1)))
        if self.thread:
            current = self.find_post(self.thread.get("url"))
            if current is None:
                self.thread = None
                self.status = "This post is no longer available in your timeline."
            else:
                self.thread = current

    def switch(self, tab, *, group="", domain=""):
        self.tab, self.index, self.offset, self.detail_offset = tab, 0, 0, 0
        self.filter_url, self.filter_domain = group, domain
        self.thread = None

    def find_post(self, url):
        return next((post for post in self.state.get("posts", []) if post.get("url") == url), None)

    def put(self, row, col, text, width, attrs=0):
        height, columns = self.screen.getmaxyx()
        width = min(width, columns - col - 1)
        if not (0 <= row < height and width > 0):
            return
        text = terminal_text(text)
        used = 0
        for index, char in enumerate(text):
            used += cells(char)
            if used > width:
                text = text[:index]
                break
        try:
            self.screen.addstr(row, col, text, attrs)
        except curses.error:
            pass

    def post_details(self, post, thread=False):
        post_meta = details(post)
        audience = (post.get("audience") or {}).get("kind") or post_meta.get("visibility", "public")
        label = f"@{domain_of(post.get('url', ''))} · {audience}"
        date = (post.get("date_published") or post.get("date_modified", ""))[:16].replace("T", " ")
        if date:
            label += f" · {date} UTC"
        lines = [(label, self.accent)]
        if post.get("title"):
            lines.append((post["title"], curses.A_BOLD))
        lines += [("", 0), (post.get("content_text", ""), 0), ("", 0)]
        if post.get("url"):
            lines.append((post["url"], curses.A_DIM))
        if post_meta.get("group"):
            lines.append((f"Group  {post_meta['group']}", curses.A_DIM))
        for ref in post_meta.get("refs", []):
            lines.append((f"{ref.get('rel', '').capitalize()}  {ref.get('url', '')}", curses.A_DIM))
        attachments = post.get("attachments", [])
        if attachments:
            lines.extend([("", 0), ("Attachments", self.accent)])
        for attachment in attachments:
            lines.append((attachment_label(attachment), 0))
            if attachment.get("url"):
                lines.append((attachment["url"], curses.A_DIM))
        replies = post_meta.get("replies", [])
        if replies:
            lines.extend([("", 0), ("Replies and reactions", self.accent)])
        for reply in replies:
            url = reply.get("url")
            linked = self.find_post(url) if thread and reply.get("rel") == "reply" else None
            if linked:
                lines.append((f"@{domain_of(url)}  {linked.get('content_text', '')}", 0))
            else:
                label = reply.get("emoji") or reply.get("rel", "reply")
                lines.append((f"{label}  {url}", 0))
        return lines

    def selected_details(self, item):
        if item is None:
            return []
        if self.tab < 2:
            return self.post_details(item)
        if self.tab == 2:
            lines = [(f"@{item}", self.accent)]
            if item in self.state.get("following", []):
                lines.append(("You follow this domain", 0))
            if item in self.state.get("followers", []):
                lines.append(("This domain follows you", 0))
            if item in self.state.get("blocked", []):
                lines.append(("Blocked", 0))
            destination = self.state.get("migration", {}).get("offers", {}).get(item)
            if destination:
                lines.append((f"Move offered to @{destination}", 0))
            return lines + [("Enter to view posts", curses.A_DIM)]
        if self.tab == 3:
            return [
                (item.get("name", ""), self.accent),
                (f"{item.get('visibility', '')} · @{item.get('owner', '')}", curses.A_DIM),
                (item.get("summary", ""), 0),
                (item.get("id", ""), curses.A_DIM),
                ("", 0),
                ("Members", curses.A_BOLD),
                *((f"@{member}", 0) for member in item.get("members", [])),
            ]
        if isinstance(item, dict):
            lines = [
                (f"Invitation to {item.get('name') or item['id']}", self.accent),
                (f"{item.get('visibility', '')} · @{item.get('owner', '')}", curses.A_DIM),
            ]
            if item.get("summary"):
                lines.append((item["summary"], 0))
            responses = self.state["invited"][item["id"]]["responses"]
            lines.extend([
                (item["id"], curses.A_DIM),
                ("", 0),
                (f"Enter to {' or '.join(responses)}", curses.A_DIM),
            ])
            return lines
        return [(item, 0)]

    def detail_rows(self, lines, width, height, top, col):
        rows = [
            (row, attr)
            for line, attr in lines
            for _, row in wrap(terminal_text(line, multiline=True), width)
        ]
        self.detail_offset = min(self.detail_offset, max(0, len(rows) - height))
        for row, (text, attr) in enumerate(rows[self.detail_offset:self.detail_offset + height], top):
            self.put(row, col, text, width, attr)

    def draw(self):
        height, width = self.screen.getmaxyx()
        self.screen.erase()
        if height < 10 or width < 34:
            self.put(0, 0, "Enlarge terminal. q quits.", width, self.accent)
            self.screen.refresh()
            return
        name = self.state.get("name") or self.state.get("domain") or ""
        domain = self.state.get("domain", "")
        self.put(0, 1, f"ATOLL   {name}" + (f"  @{domain}" if domain and domain != name else ""), width - 2, self.accent)
        col = 1
        for index, tab_name in enumerate(TABS):
            label = f" {index + 1} {tab_name} "
            self.put(2, col, label, width - col, curses.A_REVERSE if index == self.tab else curses.A_DIM)
            col += len(label) + 1
        rows = self.entries()
        section = self.filter_url or self.filter_domain
        if section:
            self.put(3, 1, section, width - 2, curses.A_DIM)
        top = 4
        room = height - top - 3
        if self.thread:
            self.detail_rows(self.post_details(self.thread, thread=True), width - 3, room, top, 1)
        elif rows:
            side_by_side = width >= 76
            left_width = min(42, width // 3) if side_by_side else width - 3
            list_room = room if side_by_side else max(1, room // 2)
            self.offset = max(0, min(self.offset, self.index), self.index - list_room + 1)
            for index, (_, label, value) in enumerate(rows[self.offset:self.offset + list_room], self.offset):
                prefix = "› " if index == self.index else "  "
                if self.tab < 2:
                    author = domain_of(value.get("url", ""))
                    prefix += f"{author} · " if author else ""
                self.put(top + index - self.offset, 1, prefix + label, left_width, curses.A_REVERSE if index == self.index else 0)
            if side_by_side:
                for row in range(top, top + room):
                    self.put(row, left_width + 2, "│", 1, curses.A_DIM)
                detail_col = left_width + 4
                self.detail_rows(self.selected_details(self.selected()[2]), width - detail_col - 1, room, top, detail_col)
            elif room > list_room:
                self.detail_rows(self.selected_details(self.selected()[2]), width - 3, room - list_room, top + list_room, 1)
        else:
            self.put(top, 1, ("No posts yet. Press n to write or f to follow someone." if self.tab < 2 else "Nothing here yet."), width - 2, curses.A_DIM)
        self.put(height - 3, 1, self.status, width - 2, self.accent)
        help_text = "Esc timeline · PgUp/PgDn scroll · p reply · x react · ? actions" if self.thread else "↑↓ move · Enter open · n post · r sync · ? actions · q quit"
        self.put(height - 2, 1, help_text, width - 2, curses.A_DIM)
        self.screen.refresh()

    def read_key(self):
        try:
            return self.screen.get_wch()
        except curses.error:
            return None

    def choose(self, title, options):
        index = 0
        while True:
            self.screen.erase()
            height, width = self.screen.getmaxyx()
            room = max(1, height - 4)
            offset = max(0, index - room + 1)
            self.put(0, 1, title, width - 2, self.accent)
            for row, label in enumerate(options[offset:offset + room], offset):
                self.put(2 + row - offset, 1, label, width - 2, curses.A_REVERSE if row == index else 0)
            self.put(height - 1, 1, "↑↓ move · Enter select · Esc cancel", width - 2, curses.A_DIM)
            self.screen.refresh()
            key = self.read_key()
            if key in (ESCAPE, "\x03"):
                raise Cancelled
            if key in ENTER:
                return index
            if key in (curses.KEY_DOWN, "j"):
                index = min(index + 1, len(options) - 1)
            elif key in (curses.KEY_UP, "k"):
                index = max(index - 1, 0)
            elif key == curses.KEY_HOME:
                index = 0
            elif key == curses.KEY_END:
                index = len(options) - 1

    def prompt(self, title, value="", *, multiline=False, message="", attachments=None):
        value = terminal_text(value, multiline=multiline)
        cursor = len(value)
        try:
            curses.curs_set(1)
        except curses.error:
            pass
        try:
            while True:
                height, width = self.screen.getmaxyx()
                room = max(1, height - 5)
                content_width = max(1, width - 3)
                rows = wrap(value, content_width)
                caret_row = max(i for i, (start, _) in enumerate(rows) if start <= cursor)
                caret_col = sum(cells(ch) for ch in value[rows[caret_row][0]:cursor])
                offset = max(0, caret_row - room + 1)
                self.screen.erase()
                self.put(0, 1, title, width - 2, self.accent)
                if attachments is not None:
                    label = f"{len(attachments)} of {MAX_ATTACHMENTS} attachments"
                    self.put(0, max(len(title) + 3, width - len(label) - 2), label, len(label), curses.A_DIM)
                self.put(1, 1, message, width - 2, curses.A_DIM)
                for row, (_, line) in enumerate(rows[offset:offset + room], 2):
                    self.put(row, 1, line, content_width)
                help_text = "Ctrl+D submit · Enter line break · Esc cancel" if multiline else "Enter continue · Ctrl+U clear · Esc cancel"
                if attachments is not None:
                    help_text = "Ctrl+O attachments · " + help_text
                self.put(height - 2, 1, help_text, width - 2, curses.A_DIM)
                try:
                    self.screen.move(2 + caret_row - offset, 1 + min(caret_col, content_width))
                except curses.error:
                    pass
                self.screen.refresh()
                key = self.read_key()
                if key in (ESCAPE, "\x03"):
                    raise Cancelled
                if (not multiline and key in ENTER) or (multiline and key == "\x04"):
                    return value
                if attachments is not None and key == "\x0f":
                    self.attachment_menu(attachments)
                elif key in (curses.KEY_LEFT, "\x02"):
                    cursor = max(0, cursor - 1)
                elif key in (curses.KEY_RIGHT, "\x06"):
                    cursor = min(len(value), cursor + 1)
                elif key in (curses.KEY_HOME, "\x01"):
                    cursor = value.rfind("\n", 0, cursor) + 1
                elif key in (curses.KEY_END, "\x05"):
                    end = value.find("\n", cursor)
                    cursor = len(value) if end < 0 else end
                elif key in (curses.KEY_UP, curses.KEY_DOWN):
                    target = caret_row + (-1 if key == curses.KEY_UP else 1)
                    if 0 <= target < len(rows):
                        start, line = rows[target]
                        cursor = start
                        remaining = caret_col
                        for char in line:
                            remaining -= cells(char)
                            if remaining < 0:
                                break
                            cursor += 1
                elif key in (curses.KEY_BACKSPACE, "\b", "\x7f") and cursor:
                    value = value[:cursor - 1] + value[cursor:]
                    cursor -= 1
                elif key == curses.KEY_DC:
                    value = value[:cursor] + value[cursor + 1:]
                elif key == "\x15":
                    start = value.rfind("\n", 0, cursor) + 1
                    value = value[:start] + value[cursor:]
                    cursor = start
                elif isinstance(key, str) and len(value) < 24000:
                    added = "\n" if multiline and key in ENTER else terminal_text(key, multiline=multiline)
                    value = value[:cursor] + added + value[cursor:]
                    cursor += len(added)
        finally:
            try:
                curses.curs_set(0)
            except curses.error:
                pass

    def ask_domain(self, title, default=""):
        value = self.prompt(title, default).strip()
        if not value:
            raise Cancelled
        return value

    def attachment_menu(self, attachments):
        try:
            while True:
                options = ["Continue editing", "Add a file…"]
                options.extend(f"Remove {attachment_name(item)}" for item in attachments)
                selected = self.choose(f"Attachments ({len(attachments)}/{MAX_ATTACHMENTS})", options)
                if selected == 0:
                    return
                if selected == 1:
                    if len(attachments) >= MAX_ATTACHMENTS:
                        self.choose("Remove an attachment before adding another.", ["Back"])
                    else:
                        self.add_attachment(attachments)
                else:
                    del attachments[selected - 2]
        except Cancelled:
            return
        finally:
            try:
                curses.curs_set(1)
            except curses.error:
                pass

    def add_attachment(self, attachments):
        value, message = "", "Files are uploaded when you submit the draft."
        while True:
            try:
                value = self.prompt("Attachment file path", value, message=message)
            except Cancelled:
                return
            if not value:
                return
            try:
                path = Path(value).expanduser()
                info = path.stat()
            except (OSError, RuntimeError, ValueError):
                message = "Could not read that path."
                continue
            if not stat.S_ISREG(info.st_mode):
                message = "Choose a regular file."
            elif info.st_size > MAX_MEDIA_BYTES:
                message = "Attachments can be up to 32 MiB each."
            else:
                attachments.append({"name": path.name, "path": path, "size": info.st_size})
                return

    def save_attachment(self):
        post = self.thread or (self.selected()[2] if self.tab < 2 else None)
        attachments = [item for item in (post or {}).get("attachments", []) if item.get("url")]
        if not attachments:
            raise APIError("Select a post with an attachment first.")
        chosen = self.choose("Save an attachment", [attachment_label(item) for item in attachments])
        item = attachments[chosen]
        default = Path(attachment_name(item)).name
        value = default if default not in ("", ".", "..") else "attachment"
        message = "Choose a new local filename."
        while True:
            value = self.prompt("Save attachment to", value, message=message)
            if not value:
                raise Cancelled
            try:
                path = Path(value).expanduser()
                self.status = "Downloading…"
                self.draw()
                self.api.download(post["url"], item["url"], path)
            except (APIError, RuntimeError, ValueError) as error:
                message = str(error)
                continue
            self.status = f"Saved {path}"
            return

    def post_command(self, action):
        selected = self.thread or (self.selected()[2] if self.tab < 2 else None)
        if action != "post" and not selected:
            raise APIError("Select a post first.")
        if action == "delete":
            if not selected.get("local"):
                raise APIError("You can only delete your own posts.")
            if self.choose("Delete this post?", ["Keep post", "Delete post"]):
                self.perform(action, id=selected["id"])
            return
        if action == "unreact":
            self.perform(action, url=selected["url"])
            return
        if action == "hide-reply":
            if not selected.get("local"):
                raise APIError("You can only hide replies under your own posts.")
            replies = details(selected).get("replies", [])
            if not replies:
                raise APIError("This post has no replies to hide.")
            labels = [f"{reply.get('emoji') or reply.get('rel', '')}  {reply['url']}" for reply in replies]
            chosen = self.choose("Hide a reply", labels)
            self.perform(action, url=replies[chosen]["url"])
            return
        if action == "react":
            emoji = self.prompt("Reaction emoji or :shortcode:").strip()
            public = self.choose("Reaction audience", ["Post author only", "Public within the post audience"]) == 1
            self.perform(action, url=selected["url"], text=emoji, public=public)
            return
        fields = {}
        initial_body = ""
        attachments = []
        if action == "edit":
            if not selected.get("local"):
                raise APIError("You can only edit your own posts.")
            fields = {"id": selected["id"], "title": self.prompt("Title", selected.get("title", ""))}
            initial_body = selected.get("content_text", "")
            attachments = [item for item in selected.get("attachments", []) if item.get("id")]
        elif action == "reply":
            fields["url"] = selected["url"]
            if details(selected).get("visibility", "public") == "public":
                fields["public"] = self.choose("Reply audience", ["Post author only", "Everyone"]) == 1
        else:
            fields["title"] = self.prompt("Title (optional)")
            options = ("public", "following", "direct", "group")
            audience = self.choose("Who can read this post?", ["Everyone", "People I follow", "Specific domains", "Choose a group…"])
            fields["visibility"] = options[audience]
            if audience == 2:
                domains = self.prompt("Recipients (space or comma separated)")
                fields["domains"] = domains.replace(",", " ").split()
            if audience == 3:
                fields["group"] = self.ask_domain("Group URL", self.filter_url)
        body, message = initial_body, ""
        while True:
            body = self.prompt({"post": "New post", "reply": "Write a reply", "edit": "Edit post"}[action], body, multiline=True, message=message, attachments=attachments)
            if not body.strip() and not attachments:
                message = "Write something or attach a file before submitting."
                continue
            if fields.get("group"):
                fields["public"] = self.choose(
                    "Group audience", ["Members only", "Allow everyone to read if public"],
                ) == 1
            self.status = "Saving…"
            self.draw()
            try:
                for index, attachment in enumerate(attachments):
                    if "path" in attachment:
                        attachments[index] = self.api.upload(attachment["path"])
                fields["attachments"] = [item["id"] for item in attachments]
                message = self.api.action(action, text=body, **fields)
            except APIError as error:
                message = str(error)
                continue
            self.refresh_after_action(message)
            return

    def perform(self, action, **fields):
        self.status = "Syncing…" if action == "sync" else "Working…"
        self.draw()
        self.refresh_after_action(self.api.action(action, **fields))

    def refresh_after_action(self, message):
        self.status = message
        try:
            self.refresh()
        except APIError as error:
            self.status = f"{message} · {error}"

    def command(self, action):
        if action in {"post", "reply", "react", "unreact", "edit", "delete", "hide-reply"}:
            self.post_command(action)
        elif action == "save-attachment":
            self.save_attachment()
        elif action.startswith("migration-"):
            self.migration_command(action)
        elif action in {"follow", "unfollow", "block", "unblock"}:
            default = self.selected()[1] if self.tab == 2 else ""
            domain = self.ask_domain(f"{action.capitalize()} domain", default)
            if action == "follow":
                public = self.choose("Follow visibility", ["Private follow", "Announce this follow"]) == 1
                self.perform(action, domain=domain, public=public)
            else:
                self.perform(action, domain=domain)
        elif action == "group-create":
            name = self.prompt("Group name")
            slug = self.prompt("Group slug (lowercase letters, digits, hyphens)")
            summary = self.prompt("Group description (optional)")
            visibility = ("private", "public")[self.choose("Group visibility", ["Private", "Public"])]
            self.perform(action, name=name, slug=slug, summary=summary, visibility=visibility)
        elif action == "group-invitation":
            group = self.selected_invitation()
            if group is None:
                invitations = self.invitations()
                if not invitations:
                    raise APIError("There are no pending group invitations.")
                labels = [f"{item.get('name') or item['id']} ({item['id']})" for item in invitations]
                group = invitations[self.choose("Select a group invitation", labels)]
            self.respond_to_invitation(group)
        elif action.startswith("group-"):
            group = self.ask_domain("Group URL", self.selected_group_url(action))
            fields = {"group": group}
            if action in {"group-invite", "group-accept", "group-remove"}:
                fields["domain"] = self.ask_domain("Member domain")
            self.perform(action, **fields)
        elif action == "sync":
            self.perform(action)

    def migration_command(self, action):
        migration = self.state.get("migration", {})
        if action == "migration-set":
            domain = self.prompt("Announce a move to", migration.get("moved_to") or "",
                                 message="Leave blank to clear the announcement.").strip()
            self.perform(action, domain=domain)
        elif action == "migration-confirm":
            domain = self.ask_domain("Confirm a move from this old domain")
            self.perform(action, domain=domain)
        elif action == "migration-revoke":
            domains = sorted(migration.get("moved_from", []))
            if not domains:
                raise APIError("There are no old domain confirmations to revoke.")
            self.perform(action, domain=domains[self.choose("Revoke confirmation for", domains)])
        elif action == "migration-follow":
            offers = sorted(migration.get("offers", {}).items())
            if not offers:
                raise APIError("There are no confirmed migration offers. Sync to check for updates.")
            choice = self.choose("Follow a new domain and keep the old follow", [f"{old} → {new}" for old, new in offers])
            old, new = offers[choice]
            public = self.choose("New follow visibility", ["Private follow", "Announce this follow"]) == 1
            self.perform(action, domain=old, destination=new, public=public)

    def invitations(self):
        invited = self.state.get("invited", {})
        return [group for group in self.state.get("groups", []) if group["id"] in invited]

    def selected_invitation(self):
        item = self.selected()[2] if self.tab == 4 else None
        return item if isinstance(item, dict) else None

    def selected_group_url(self, action):
        if self.tab == 3:
            return self.selected()[0] or ""
        if action in {"group-join", "group-leave"}:
            invitation = self.selected_invitation()
            if invitation is not None:
                return invitation["id"]
        return self.filter_url or ""

    def respond_to_invitation(self, group):
        name = group.get("name") or group["id"]
        owner = group.get("owner")
        title = f"Invitation to {name}" + (f" (@{owner})" if owner else "")
        invitation = self.state["invited"][group["id"]]
        responses = invitation["responses"]
        choice = self.choose(title, [f"{response.capitalize()} invitation" for response in responses])
        try:
            self.perform("group-invitation", group=group["id"], response=responses[choice], source=invitation["source"])
        except APIError as error:
            # The server can remove an unavailable invitation even when acceptance fails.
            self.refresh_after_action(str(error))

    def open_selected(self):
        key, _, item = self.selected()
        if item is None or self.thread:
            return
        if self.tab < 2:
            self.thread = item
            self.detail_offset = 0
            try:
                self.perform("thread", url=key)
            except APIError as error:
                self.status = str(error)
        elif self.tab == 2:
            self.switch(0, domain=key)
        elif self.tab == 3:
            self.switch(0, group=key)
        elif self.tab == 4 and isinstance(item, dict):
            self.respond_to_invitation(item)

    def run(self):
        curses.raw()
        curses.set_escdelay(40)
        self.screen.keypad(True)
        self.screen.timeout(300)
        while True:
            if time.monotonic() >= self.next_refresh:
                try:
                    self.refresh()
                except APIError as error:
                    self.status = str(error)
            self.draw()
            key = self.read_key()
            while key is None and time.monotonic() < self.next_refresh:
                key = self.read_key()
            if key in ("q", "\x03"):
                return
            try:
                if key == ESCAPE:
                    if self.thread:
                        self.thread, self.detail_offset = None, 0
                    elif self.filter_url or self.filter_domain:
                        self.switch(0)
                elif key in ("\t", curses.KEY_RIGHT, curses.KEY_LEFT):
                    direction = -1 if key == curses.KEY_LEFT else 1
                    self.switch((self.tab + direction) % len(TABS))
                elif isinstance(key, str) and key in "12345":
                    self.switch(int(key) - 1)
                elif key in (curses.KEY_UP, curses.KEY_DOWN, "j", "k"):
                    direction = -1 if key in (curses.KEY_UP, "k") else 1
                    if self.thread:
                        self.detail_offset = max(0, self.detail_offset + direction)
                    else:
                        self.index = max(0, min(self.index + direction, len(self.entries()) - 1))
                        self.detail_offset = 0
                elif key in (curses.KEY_PPAGE, curses.KEY_NPAGE):
                    amount = max(1, self.screen.getmaxyx()[0] - 8)
                    self.detail_offset = max(0, self.detail_offset + (amount if key == curses.KEY_NPAGE else -amount))
                elif key in ENTER:
                    self.open_selected()
                elif key in (":", "?"):
                    labels = [f"{label}  [{shortcut}]" if shortcut else label for shortcut, label, _ in PALETTE]
                    self.command(PALETTE[self.choose("Actions", labels)][2])
                elif key in SHORTCUTS:
                    self.command(SHORTCUTS[key])
            except Cancelled:
                self.status = "Cancelled."
            except APIError as error:
                self.status = str(error)


def run_tui(base_url, token):
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise ValueError("The Atoll client needs an interactive terminal.")
    api = OwnerAPI(base_url, token)
    try:
        curses.wrapper(lambda screen: Terminal(screen, api).run())
    except curses.error as error:
        raise RuntimeError(f"Could not use this terminal ({error}).") from None
    except KeyboardInterrupt:
        return
