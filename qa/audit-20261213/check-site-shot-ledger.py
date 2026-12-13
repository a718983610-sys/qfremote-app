"""Check offline candidate provenance. This is not evidence of a real-device capture."""
import hashlib
import re
import struct
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

SITE = Path(__file__).resolve().parents[2] / "website" / "official"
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


class ShotRefs(HTMLParser):
    def __init__(self, page, dimensions):
        super().__init__()
        self.page = page
        self.dimensions = dimensions
        self.refs = []
        self.slot = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "figure":
            slot = attrs.get("data-slot")
            if self.slot or slot not in SHOTS or self.page != PAGES[slot[0]]:
                raise ValueError(f"unexpected figure: {self.page} {slot}")
            self.slot = slot
            self.heading = []
            self.caption = []
            self.in_caption = self.has_caption = self.has_image = False
        if not self.slot:
            if tag in ("img", "source") and "assets/shots/" in str(attrs):
                raise ValueError(f"unregistered shot outside figure: {self.page}")
            return
        if ("hidden" in attrs or attrs.get("aria-hidden") == "true" or tag == "source"
                or attrs.get("srcset") or "aria-label" in attrs or "aria-labelledby" in attrs):
            raise ValueError(f"{self.slot}: hidden or alternate shot content")
        if tag == "figcaption":
            if self.has_caption:
                raise ValueError(f"{self.slot}: duplicate caption")
            self.has_caption = self.in_caption = True
        if tag == "img":
            path = (attrs.get("src") or "").split("?", 1)[0]
            name = path.rsplit("/", 1)[-1]
            if (self.has_image or name not in self.dimensions or not name.startswith(self.slot + "-")
                    or path != "/assets/shots/" + name):
                raise ValueError(f"{self.slot}: unexpected image: {path}")
            if attrs.get("alt") != "QFRemote 3.0 " + SHOTS[self.slot][2]:
                raise ValueError(f"{self.slot}: mismatched accessible description")
            if (attrs.get("width"), attrs.get("height")) != self.dimensions[name]:
                raise ValueError(f"{self.slot}: wrong declared dimensions")
            self.refs.append(name)
            self.has_image = True

    def handle_data(self, data):
        if self.slot:
            (self.caption if self.in_caption else self.heading).append(data)

    def handle_endtag(self, tag):
        if tag == "figcaption" and self.slot:
            self.in_caption = False
        if tag == "figure" and self.slot:
            slot = self.slot
            heading = "".join(self.heading).strip()
            if (re.search("实拍|真机|实际界面|已验收|已签认", heading)
                    or (slot == "F-03" and "Android" in heading) or not heading.endswith(slot)):
                raise ValueError(f"{slot}: wrong slot label or unverified capture claim")
            expected = f"图位 {slot} · 3.0 预览 · {SHOTS[slot][1]}"
            if slot != "F-03":
                expected += "；非正式实拍，待独立验收"
            if (not self.has_image or self.in_caption or "".join(self.caption).strip() != expected):
                raise ValueError(f"{slot}: missing image or inaccurate disclosure")
            self.slot = None


def check(site=SITE):
    folder = site / "assets" / "shots"
    disk = {p.name for p in folder.glob("*.png") if p.is_file()}
    register = (site / "SHOTS.md").read_text(encoding="utf-8")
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
    dimensions = {}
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
        dimensions[name] = tuple(map(str, dims))
        if slot == "F-03":
            current = register.partition("## F-03｜")[2].split("\n## ", 1)[0]
            if name != "F-03-multi-platform.png" or f"`{expected[name]}`" not in current:
                raise ValueError("F-03 panel record differs from registered artwork")
    browser_refs = Counter()
    for page in site.rglob("*.html"):
        parser = ShotRefs(page.relative_to(site).as_posix(), dimensions)
        parser.feed(page.read_text(encoding="utf-8"))
        parser.close()
        if parser.slot:
            raise ValueError(f"unclosed figure: {page}")
        browser_refs.update(parser.refs)
    if browser_refs != Counter(disk):
        raise ValueError("HTML references differ from the registered files/counts")
    current = register.split("## 历史记录", 1)[0]
    if ("现为空槽" in (site / "README.md").read_text(encoding="utf-8")
            or "15/17" in current or "**0/17 有凭**" not in current):
        raise ValueError("inconsistent screenshot status")
    print(f"Checked {len(disk)} candidate hashes, dimensions, pages, alt texts and disclosures; 0 signoffs.")


if __name__ == "__main__":
    check()
