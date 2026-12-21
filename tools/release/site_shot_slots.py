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

    def fail(self):
        raise ValueError(f"{self.page} {self.slot}: invalid shot slot or missing visible text-only disclosure")

    def handle_startendtag(self, tag, attrs):
        if self.slot or tag == "figure":
            self.fail()

    def handle_starttag(self, tag, pairs):
        attrs = dict(pairs)
        classes = set((attrs.get("class") or "").split())
        if tag == "figure":
            slot = attrs.get("data-slot")
            if self.slot or slot not in EXPECTED or self.page != PAGES[slot[0]]:
                self.fail()
            self.slot = slot
            self.stack = []
            self.notice = []
            self.caption = []
            self.has_notice = self.has_caption = False
        if not self.slot:
            return

        parent = self.stack[-1] if self.stack else None
        is_notice = "shot-awaiting" in classes
        if (tag not in {"figure", "div", "span", "i", "strong", "figcaption"}
                or len(attrs) != len(pairs)
                or not set(attrs).issubset({"aria-hidden", "class", "data-slot"})
                or ("data-slot" in attrs and tag != "figure")):
            self.fail()
        if "aria-hidden" in attrs and not (
                tag == "span" and "stage-dots" in classes and not is_notice and attrs["aria-hidden"] == "true"
                and parent == ("div", "bar")):
            self.fail()
        kind = "bar" if tag == "div" and "stage-bar" in classes else ""
        if is_notice:
            if tag != "div" or parent != ("figure", "") or self.has_notice:
                self.fail()
            self.has_notice, kind = True, "notice"
        if tag == "figcaption":
            if self.has_caption or parent != ("figure", ""):
                self.fail()
            self.has_caption, kind = True, "caption"
        self.stack.append((tag, kind))

    def handle_data(self, data):
        if not self.slot or not data.strip():
            return
        if ("div", "notice") in self.stack:
            self.notice.append(data.strip())
        if ("figcaption", "caption") in self.stack:
            self.caption.append(data.strip())

    def handle_endtag(self, tag):
        if not self.slot:
            return
        if not self.stack or self.stack[-1][0] != tag:
            self.fail()
        self.stack.pop()
        if tag == "figure":
            if (not self.has_notice or not self.has_caption or self.stack
                    or "".join(self.notice) != "新版实拍待验收未放入示例图。可先查看本页功能说明和发布状态。"
                    or "".join(self.caption) != f"图位 {self.slot} · 待新版实拍"):
                self.fail()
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
            page_order = sorted(slot for slot in EXPECTED if PAGES[slot[0]] == parser.page)
            if Counter(parser.slots) == Counter(page_order) and parser.slots != page_order:
                raise ValueError(f"{parser.page}: incorrect shot slot order")
            slots.update(parser.slots)
    if slots != Counter(EXPECTED):
        raise ValueError("missing or duplicate public text-only slots")
