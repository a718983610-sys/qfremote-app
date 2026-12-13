"""Check the official site's candidate shot register without making network requests."""
import re
import struct
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SITE = ROOT / "website" / "official"
NAMES = {"D-01", *(f"F-{i:02d}" for i in range(1, 4)),
         *(f"H-{i:02d}" for i in range(1, 6)), *(f"T-{i:02d}" for i in range(1, 9))}


class ShotRefs(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []

    def handle_starttag(self, tag, attrs):
        if tag != "img":
            return
        src = dict(attrs).get("src") or ""
        path = src.split("?", 1)[0]
        if "assets/shots/" in path:
            self.refs.append(path.split("assets/shots/", 1)[1])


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
    browser_refs = Counter()
    for page in SITE.rglob("*.html"):
        parser = ShotRefs()
        parser.feed(page.read_text(encoding="utf-8"))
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
