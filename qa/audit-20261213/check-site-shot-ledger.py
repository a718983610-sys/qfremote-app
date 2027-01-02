"""Check archived candidate provenance and absence of retired public slots, not real-device signoff."""
import hashlib
import re
import struct
from collections import Counter
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools/release"))
from site_shot_slots import EXPECTED, PAGES, check_public_slots

SITE = Path(__file__).resolve().parents[2] / "website" / "official"
ARCHIVE = Path(__file__).resolve().parent / "site-shot-archive"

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
    # Retired public slots and the frozen historical archive have different
    # inventories. Keep an independent, exact check on both sets.
    archived = {f"{prefix}-{n:02d}" for prefix, count in (("D", 1), ("F", 3), ("H", 5), ("T", 8))
                for n in range(1, count + 1)}
    if set(SHOTS) != archived or len(disk) != len(archived):
        raise ValueError("the archived 17-slot inventory has changed")
    if EXPECTED or PAGES:
        raise ValueError("retired screenshot slots returned to the public catalog")
    check_public_slots(site)
    print(f"Checked {len(disk)} archived hashes and {len(EXPECTED)} public slots; 0 real-device signoffs.")


if __name__ == "__main__":
    check()
