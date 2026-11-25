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

    def flush(self):
        self.parts.append("\n")
        for url, label in self.links:
            if not re.match(r"^[a-z]+:", url) and PurePosixPath(url).suffix == ".html":
                url = url[:-5] + ".gmi"
            self.parts.append(f"=> {url} {label}\n")
        self.links.clear()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "main":
            self.main = True
        if not self.main:
            return
        if tag == "a":
            self.href, self.label = attrs["href"], ""
        elif tag == "img":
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
        if self.main:
            value = data if self.pre else re.sub(r"\s+", " ", data)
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
        elif tag in ("p", "li", "ol", "ul", "h1", "h2", "h3", "h4", "h5", "h6"):
            self.flush()

    def render(self, html):
        self.feed(html)
        self.close()
        return "".join(self.parts).strip() + "\n"
