"""Convert Journay's rendered prose, headings, lists, images and links to Gemtext."""
from html.parser import HTMLParser
from pathlib import PurePosixPath
import re


class Gemtext(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.links = []
        self.href = None
        self.label = ""
        self.main = False
        self.pre = False
        self.block_at = 0
        self.has_image = False

    def flush(self, paragraph=False):
        text = "".join(self.parts[self.block_at:]).rstrip(" ")
        del self.parts[self.block_at:]
        link_only = (paragraph and not self.has_image and len(self.links) == 1
                     and text.strip() == self.links[0][1])
        if text and not link_only:
            self.parts.append(text + "\n")
        for url, label in self.links:
            if not re.match(r"^[a-z]+:", url) and PurePosixPath(url).suffix == ".html":
                url = url[:-5] + ".gmi"
            self.parts.append(f"=> {url} {label}\n")
        self.links.clear()
        self.has_image = False
        self.block_at = len(self.parts)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "main":
            self.main = True
        if not self.main:
            return
        if tag == "a":
            self.href, self.label = attrs["href"], ""
        elif tag == "img":
            self.has_image = True
            self.links.append((attrs["src"], attrs.get("alt", "")))
        elif tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
            self.parts.append("\n" + "#" * min(int(tag[1]), 3) + " ")
        elif tag == "li":
            self.parts.append("* ")
        elif tag == "pre":
            self.pre = True
            self.parts.append("\n```\n")
        elif tag == "br":
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.main:
            return
        if self.pre:
            value = data
        else:
            value = re.sub(r"\s+", " ", data)
            if not self.parts or self.parts[-1].endswith((" ", "\n")):
                value = value.lstrip(" ")
            if not value:
                return
        if self.href is not None:
            self.label += value
        self.parts.append(value)

    def handle_endtag(self, tag):
        if tag == "main":
            self.flush()
            self.main = False
        if not self.main:
            return
        if tag == "a":
            self.links.append((self.href, self.label.strip()))
            self.href = None
        elif tag == "pre":
            self.pre = False
            self.parts.append("\n```\n")
            self.block_at = len(self.parts)
        elif tag in ("p", "li", "ol", "ul", "h1", "h2", "h3", "h4", "h5", "h6"):
            self.flush(paragraph=tag == "p")

    def render(self, html):
        self.feed(html)
        self.close()
        return "".join(self.parts).strip() + "\n"
