"""Check archived candidate provenance and public text-only slots, not real-device signoff."""
import hashlib
import re
import struct
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

SITE = Path(__file__).resolve().parents[2] / "website" / "official"
ARCHIVE = Path(__file__).resolve().parent / "site-shot-archive"
PAGES = {"D": "download/index.html", "F": "features/index.html",
         "H": "index.html", "T": "3.0/index.html"}

# Source class, visible caption, accessible description. Changing a candidate to
# a real capture requires a separate review, not just replacing the PNG.
SHOTS = {
    "D-01": ("Windows 界面示例", "Windows 更新就绪示例", "Windows 安装与更新界面示例（示例数据）"),
    "F-01": ("网页 staging 会话", "隔离会话示例", "网页版远程会话发送到手机界面示例（本地隔离 staging，示例设备）"),
    "F-02": ("网页 staging 示例", "文件管理界面示例", "网页版文件管理界面示例（示例数据）"),
    "F-03": ("Windows 与网页版示例拼图（不含 Android）", "示例数据拼图，不含 Android 画面，非三端同场实拍",
             "界面拼图（示例数据）：左侧为网页版远程会话，右上为 Windows 设备列表，右下为 Web 控制台"),
    "H-01": ("网页 staging 会话", "隔离会话示例", "网页版远程桌面会话界面示例（本地隔离 staging，示例设备）"),
    "H-02": ("Windows 界面示例", "Windows 界面示例", "Windows 客户端设备页界面示例（示例数据）"),
    "H-03": ("Android 模拟器", "Android 模拟器截图", "Android 客户端登录页界面示例（模拟器截图）"),
    "H-04": ("网页 staging 示例", "Web 界面示例", "网页版首页界面示例（示例数据）"),
    "H-05": ("网页 staging 示例", "文件管理界面示例", "网页版文件页界面示例（示例数据）"),
    "T-01": ("网页 staging 会话", "隔离会话示例", "网页版远程会话界面示例（本地隔离 staging，示例笔记本）"),
    "T-02": ("网页助手示例桥", "本机助手界面（示例桥）", "本机助手已链接界面示例（示例桥）"),
    "T-03": ("网页脱敏示例", "密钥管理界面示例（脱敏）", "API 密钥管理界面示例（脱敏示例）"),
    "T-04": ("Windows 界面示例", "Windows 更新失败恢复示例", "Windows 更新失败恢复界面示例（示例数据）"),
    "T-05": ("网页 staging 会话", "隔离终端示例", "远程终端指令验证界面示例（本地隔离 staging，示例设备）"),
    "T-06": ("Windows 界面示例", "Windows 界面示例", "Windows 客户端深色设备页界面示例（示例数据）"),
    "T-07": ("Android 模拟器", "Android 模拟器截图", "Android 客户端深色启动页界面示例（模拟器截图）"),
    "T-08": ("网页 staging 示例", "Web 界面示例", "网页版设备页界面示例（示例数据）"),
}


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
            if self.slot or slot not in SHOTS or self.page != PAGES[slot[0]]:
                raise ValueError(f"unexpected slot: {self.page} {slot}")
            self.slot = slot
            self.in_caption = self.has_caption = self.has_notice = False
            self.caption = []
        if not self.slot:
            return
        if (tag in {"img", "picture", "source", "video", "canvas", "svg", "object", "embed", "iframe"}
                or "hidden" in attrs or attrs.get("aria-hidden") == "true" and tag == "figure"
                or "style" in attrs or "srcset" in attrs):
            raise ValueError(f"{self.slot}: unsupported media or hidden placeholder")
        if "shot-awaiting" in attrs.get("class", "").split():
            self.has_notice = True
        if tag == "figcaption":
            if self.has_caption:
                raise ValueError(f"{self.slot}: duplicate caption")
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
                raise ValueError(f"{self.slot}: missing text-only disclosure")
            self.slots.append(self.slot)
            self.slot = None


def check(site=SITE, archive=ARCHIVE):
    folder = archive / "assets" / "shots"
    disk = {p.name for p in folder.glob("*.png") if p.is_file()}
    register = (archive / "SHOTS.md").read_text(encoding="utf-8")
    rows = re.findall(
        r"^\| ([DFHT]-\d{2}) \| \[([^\]]+)\]\(assets/shots/([^)]+)\)"
        r" \| ([^|]+) \| ([^|]+) \|$", register, re.M,
    )
    if Counter(r[0] for r in rows) != Counter(SHOTS.keys()) or {r[2] for r in rows} != disk:
        raise ValueError("missing, duplicate or unregistered shot slots")
    hashes = re.findall(r"^([a-f0-9]{64})  ([\w.-]+\.png)$", register, re.M)
    if Counter(name for _, name in hashes) != Counter(disk):
        raise ValueError("missing or duplicate registered fingerprints")
    expected = {name: sha for sha, name in hashes}
    for slot, label, name, source, signoff in rows:
        if (label != name or not name.startswith(slot + "-")
                or source != SHOTS[slot][0] or signoff != "未见"):
            raise ValueError(f"{slot}: inconsistent register row or unsupported signoff")
        data = (folder / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != expected[name]:
            raise ValueError(f"{slot}: candidate does not match registered SHA-256")
        if len(data) < 24 or data[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR":
            raise ValueError(f"bad PNG header: {name}")
        dims = struct.unpack(">II", data[16:24])
        if not all(dims):
            raise ValueError(f"empty PNG: {name}")
        if slot == "F-03":
            current = register.partition("## F-03｜")[2].split("\n## ", 1)[0]
            if name != "F-03-multi-platform.png" or f"`{expected[name]}`" not in current:
                raise ValueError("F-03 panel record differs from registered artwork")
    if (site / "assets" / "shots").exists() or "0 张正式实拍" not in (site / "SHOTS.md").read_text(encoding="utf-8"):
        raise ValueError("historical artwork is public or the public register is inaccurate")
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
                raise ValueError(f"unclosed figure: {file}")
            slots.update(parser.slots)
    if slots != Counter(SHOTS.keys()):
        raise ValueError("missing or duplicate public text-only slots")
    print(f"Checked {len(disk)} archived hashes and {sum(slots.values())} public text-only slots; 0 real-device signoffs.")


if __name__ == "__main__":
    check()
