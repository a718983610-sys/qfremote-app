"""Shared offline check for the still-unfilled public 3.0 photo slots."""
from collections import Counter
from html.parser import HTMLParser

PAGES = {"D": "download/index.html", "F": "features/index.html",
         "H": "index.html", "T": "3.0/index.html"}
EXPECTED = {f"{prefix}-{index:02d}" for prefix, count in (("D",1),("F",3),("H",5),("T",8))
            for index in range(1,count+1)}


class ShotSlots(HTMLParser):
    def __init__(self, page):
        super().__init__()
        self.page = page
        self.slots = []
        self.slot = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "figure":
            slot = attrs.get("data-slot")
            if self.slot or slot not in EXPECTED or self.page != PAGES[slot[0]]:
                raise ValueError(f"unexpected shot slot: {self.page} {slot}")
            self.slot = slot
            self.in_caption = self.has_caption = self.has_notice = False
            self.caption = []
        if not self.slot:
            return
        if (tag not in {"figure", "div", "span", "i", "strong", "figcaption"}
                or "hidden" in attrs or attrs.get("aria-hidden") == "true" and tag == "figure"
                or not set(attrs).issubset({"aria-hidden", "class", "data-slot"})):
            raise ValueError(f"{self.slot}: shot slot contains unsupported media or hidden content")
        if "shot-awaiting" in attrs.get("class", "").split():
            self.has_notice = True
        if tag == "figcaption":
            if self.has_caption:
                raise ValueError(f"{self.slot}: duplicate shot slot caption")
            self.has_caption = self.in_caption = True

    def handle_data(self, data):
        if self.slot and self.in_caption:
            self.caption.append(data)

    def handle_endtag(self, tag):
        if tag == "figcaption":
            self.in_caption = False
        if tag == "figure" and self.slot:
            if (not self.has_notice or self.in_caption
                    or "".join(self.caption).strip() != f"图位 {self.slot} · 待新版实拍"):
                raise ValueError(f"{self.slot}: missing shot slot text-only disclosure")
            self.slots.append(self.slot)
            self.slot = None


def check_public_slots(site):
    if (site / "assets" / "shots").exists() or "0 张正式实拍" not in (site / "SHOTS.md").read_text(encoding="utf-8"):
        raise ValueError("shot slot artwork is public or the public register is inaccurate")
    slots = Counter()
    for file in site.rglob("*"):
        if file.suffix not in {".html", ".css", ".js"} or not file.is_file():
            continue
        source = file.read_text(encoding="utf-8")
        if "assets/shots/" in source or "site-shot-archive/" in source:
            raise ValueError(f"archived artwork referenced by public renderer: {file}")
        if file.suffix == ".html":
            parser = ShotSlots(file.relative_to(site).as_posix())
            parser.feed(source)
            parser.close()
            if parser.slot:
                raise ValueError(f"unclosed shot slot: {file}")
            slots.update(parser.slots)
    if slots != Counter(EXPECTED):
        raise ValueError("missing or duplicate public text-only slots")
