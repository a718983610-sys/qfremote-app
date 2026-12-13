"""Check the official site's candidate shot register without making network requests."""
import hashlib
import re
import struct
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SITE = ROOT / "website" / "official"
F03 = "F-03-multi-platform.png"
NAMES = {"D-01", *(f"F-{i:02d}" for i in range(1, 4)),
         *(f"H-{i:02d}" for i in range(1, 6)), *(f"T-{i:02d}" for i in range(1, 9))}


class ShotRefs(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []
        self.slot = None
        self.in_caption = False
        self.f03_caption = []
        self.captions = {}
        self.heading_claims = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "figure":
            self.slot = attrs.get("data-slot")
        if tag == "figcaption":
            self.in_caption = True
            if self.slot:
                self.captions.setdefault(self.slot, [])
        if tag != "img":
            return
        path = (attrs.get("src") or "").split("?", 1)[0]
        if "assets/shots/" not in path:
            return
        name = path.split("assets/shots/", 1)[1]
        alt = attrs.get("alt") or ""
        if self.slot != name[:4] or not alt.strip():
            raise ValueError(f"wrong figure slot or missing alt: {name}")
        if self.slot == "F-03":
            if path != "/assets/shots/" + F03 or attrs.get("srcset"):
                raise ValueError("unexpected F-03 image source")
            if not all(word in alt for word in ("拼图", "示例数据", "远程会话", "Windows", "Web 控制台")):
                raise ValueError("F-03 alt must describe the three sample panels")
        self.refs.append(name)

    def handle_data(self, data):
        if self.slot and self.in_caption:
            self.captions[self.slot].append(data)
        elif self.slot and ("实拍" in data or "实际界面" in data):
            self.heading_claims.append((self.slot, data))
        if self.slot == "F-03":
            if self.in_caption:
                self.f03_caption.append(data)
            elif "实拍" in data or "Android" in data:
                raise ValueError("F-03 heading must not claim an Android or live capture")
        elif self.slot in NAMES and not self.in_caption and "实拍" in data:
            # The only captured Android frames show the emulator, not a real device.
            if self.slot not in {"H-03", "T-07"} or "实拍" in data.replace("模拟器实拍", ""):
                raise ValueError(f"{self.slot}: unqualified capture claim on a preview")

    def handle_endtag(self, tag):
        if tag == "figcaption":
            self.in_caption = False
        if tag == "figure":
            self.slot = None


def check():
    folder = SITE / "assets" / "shots"
    disk = {p.name for p in folder.glob("*.png") if p.is_file()}
    register = (SITE / "SHOTS.md").read_text(encoding="utf-8")
    rows = re.findall(
        r"^\| ([DFHT]-\d{2}) \| \[([^\]]+)\]\(assets/shots/([^)]+)\)"
        r" \| ([^|]+) \| ([^|]+) \|$", register, re.M,
    )
    if Counter(r[0] for r in rows) != Counter(NAMES):
        raise ValueError("missing or duplicate shot slots")
    for slot, label, path, source, signoff in rows:
        if label != path or not path.startswith(slot + "-") or not source.strip() or not signoff.strip():
            raise ValueError(f"incomplete or inconsistent register row: {slot}")
    if {r[2] for r in rows} != disk:
        raise ValueError("shot register does not match the PNG files")
    digest = hashlib.sha256((folder / F03).read_bytes()).hexdigest()
    current = register.partition("## F-03｜")[2].split("\n## ", 1)[0]
    if f"`{digest}`" not in current:
        raise ValueError("F-03 bytes do not match the recorded SHA-256")
    _, _, _, source, signoff = next(row for row in rows if row[0] == "F-03")
    if "示例拼图" not in source or "不含 Android" not in source or signoff != "未见":
        raise ValueError("the current F-03 is not an independently signed-off three-client capture")
    features = SITE / "features" / "index.html"
    if not features.is_file():
        raise ValueError("missing features page")
    browser_refs = Counter()
    for page in SITE.rglob("*.html"):
        parser = ShotRefs()
        parser.feed(page.read_text(encoding="utf-8"))
        if page == features:
            caption = "".join(parser.f03_caption).strip()
            expected = "图位 F-03 · 示例数据拼图，不含 Android 画面，非三端同场实拍"
            if F03 not in parser.refs or caption != expected:
                raise ValueError("missing F-03 disclosure on the features page")
        if parser.heading_claims:
            raise ValueError(f"unverified capture claim in figure heading: {parser.heading_claims}")
        for slot, parts in parser.captions.items():
            caption = "".join(parts).strip()
            if slot != "F-03" and "非正式实拍，待独立验收" not in caption:
                raise ValueError(f"missing candidate provenance disclosure: {slot}")
        if set(parser.captions) != {name[:4] for name in parser.refs}:
            raise ValueError(f"missing figure caption: {page}")
        browser_refs.update(parser.refs)
    if browser_refs != Counter(disk):
        raise ValueError("HTML shot references differ from the registered files/counts")
    for name in disk:
        with (folder / name).open("rb") as fh:
            head = fh.read(24)
        if (len(head) != 24 or head[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR"
                or not all(struct.unpack(">II", head[16:24]))):
            raise ValueError(f"bad PNG header: {name}")
    history = register.find("## 历史记录")
    if "现为空槽" in (SITE / "README.md").read_text(encoding="utf-8") or (
        "15/17" in (register[:history] if history >= 0 else register)
    ):
        raise ValueError("historical screenshot count appears as current status")
    print(f"Checked {len(disk)} PNG headers, HTML references and provenance rows. Not a signoff.")


if __name__ == "__main__":
    check()
