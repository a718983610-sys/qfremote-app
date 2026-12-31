"""Static receipt disclosure check. No network, browser, or product execution."""
from pathlib import Path
import subprocess

BASE = "d779f9161ad60eab1374f5324e039a1414f31832"
PAGE = "website/live-snapshot-20261228/channels/index.html"
START = "<h2>四、输入回显</h2>"
END = "<h2>五、流量占用</h2>"
CLAUSES = {
    "host_execution": "宿主执行后回执才算生效",
    "rejection_timeout": "拒绝与超时要分开报",
    "unconfirmed": "“已发送/未确认”不等于生效",
    "server_receipt_distinct": "服务端接收不等于宿主执行",
    "no_frame_guarantee": "回执不保证下一帧显示",
    "visual_not_receipt": "画面变化不能代替回执",
    "no_blind_retry": "未确认时不要盲目重复操作",
}
def split_section(source):
    assert source.count(START) == 1 and source.count(END) == 1
    before, tail = source.split(START)
    section, after = tail.split(END)
    return before, section, after

def scan(label, section):
    checks = {name: clause in section for name, clause in CLAUSES.items()}
    for name, ok in checks.items():
        print(f"{label} {name}: {'PASS' if ok else 'FAIL'}")
    print(f"{label} {sum(checks.values())}/{len(checks)}")
    return checks

original = subprocess.check_output(["git", "show", f"{BASE}:{PAGE}"]).decode("utf-8")
candidate = Path(PAGE).read_text(encoding="utf-8")
old_pre, old_part, old_post = split_section(original)
new_pre, new_part, new_post = split_section(candidate)
assert not all(scan("BASE", old_part).values())
assert all(scan("CURRENT", new_part).values())
assert old_pre == new_pre and old_post == new_post
assert "回执回来即可在下一帧看到结果" not in new_part
print("OUTSIDE_RECEIPT_SECTION_UNCHANGED PASS")
print("Static disclosure only, no independent host execution or acceptance tested.")
