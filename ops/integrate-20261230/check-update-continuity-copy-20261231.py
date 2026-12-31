"""Exact-copy verification on the website preview, without running product."""
from pathlib import Path
import subprocess
import sys

BASE = "1abe2cc1bce4cac60a25c1245e02077b2499446a"
PAGE = "website/live-snapshot-20261230/3.0/index.html"
CHECK = "ops/integrate-20261230/check-update-continuity-copy-20261231.py"
WF = ".github/workflows/website-update-continuity-disclosure-20261231.yml"
ORIGINAL = "更新中断时，查看失败原因和恢复步骤。远程会话意外断开后，仅尝试重新连接原来已获授权的设备。"
ADDITION = "3.0 规划中，正常更新或修复不应要求重新提供仍有效的密钥；原绑定与仍有效的原授权应保留，不扩大权限。已撤销、失效或到期的密钥与授权不得因更新或修复而恢复。安装包签名与完整性须独立核验。此项属 3.0 未发布规划，不表示当前正式版 2.4.4 已实现。"
CLAUSES = (
    "正常更新或修复不应要求重新提供仍有效的密钥",
    "原绑定与仍有效的原授权应保留",
    "不扩大权限",
    "已撤销、失效或到期的密钥与授权不得因更新或修复而恢复",
    "安装包签名与完整性须独立核验",
    "此项属 3.0 未发布规划，不表示当前正式版 2.4.4 已实现",
)

def git(*args):
    return subprocess.check_output(["git", *args])

print("HEAD=" + git("rev-parse", "HEAD").decode().strip())
allowed = {PAGE,CHECK,WF}
actual = {x for x in git("diff","--name-only","-z",BASE,"HEAD").decode().split("\0") if x}
assert actual <= allowed
assert git("diff","--exit-code",BASE,"HEAD","--",".",*(":(exclude)"+x for x in sorted(allowed))) == b""
print("OUTSIDE_DISCLOSURE_FILES_UNCHANGED PASS")
base = git("show", f"{BASE}:{PAGE}")
current = Path(PAGE).read_bytes()
old = ORIGINAL.encode()
new = (ORIGINAL+ADDITION).encode()
assert base.count(old)==1 and base.count(new)==0
expected = base.replace(old,new)
base_hits = sum(clause.encode() in base for clause in CLAUSES)
current_hits = sum(clause.encode() in current for clause in CLAUSES)
print(f"BASE_UPDATE_CONTINUITY_DISCLOSURES {base_hits}/{len(CLAUSES)}")
print(f"CURRENT_UPDATE_CONTINUITY_DISCLOSURES {current_hits}/{len(CLAUSES)}")
assert "3.0 尚未开放下载。".encode() in current and "当前正式版仍为 2.4.4".encode() in current
print("EXISTING_UNPUBLISHED_AND_RELEASE_STATUS_PRESERVED PASS")
if current != expected or current_hits != len(CLAUSES):
    print("EXACT_COPY_ONLY FAIL")
    print("No build, no updater test, no release, no deployment.")
    sys.exit(1)
print("EXACT_COPY_ONLY PASS")
print("ALL_OTHER_PAGE_BYTES_AND_LINKS_UNCHANGED PASS")
print("STATIC USER GUIDANCE ONLY; no updater, authorization, binding or product functionality tested")
print("FORMAL_ACCEPTANCE 0/8")
