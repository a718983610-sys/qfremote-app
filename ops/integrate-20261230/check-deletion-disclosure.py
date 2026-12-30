"""Static user-disclosure regression. Does not import or execute product code."""
from pathlib import Path
import subprocess

BASE = "d779f9161ad60eab1374f5324e039a1414f31832"
PAGE = "server/ext/account-selfservice-page.js"
CLAUSES = {
    "cooling_window": "15 天冷静期",
    "same_account": "同一账号",
    "interactive_success": "成功登录",
    "no_false_cancel": "登录失败、后台刷新或静默续期均不会取消",
    "expiry_not_completion": "到期不代表已注销",
    "approval_required": "删除执行须经批准",
    "retention": "必要订单与审计依法留存",
    "irreversible": "不可恢复",
}

def notice(source):
    matches = [line for line in source.splitlines() if "确认后进入 15 天冷静期" in line]
    assert len(matches) == 1, "Expected exactly one V3 disclosure line"
    return matches[0]

def scan(label, source):
    line = notice(source)
    results = {name: clause in line for name, clause in CLAUSES.items()}
    for name, passed in results.items():
        print(f"{label} {name}: {'PASS' if passed else 'FAIL'}")
    print(f"{label} {sum(results.values())}/{len(results)}")
    return results

base = subprocess.check_output(["git", "show", f"{BASE}:{PAGE}"]).decode("utf-8")
current = Path(PAGE).read_text(encoding="utf-8")
old = scan("BASE", base)
new = scan("CURRENT", current)
assert not all(old.values()), "Baseline should expose disclosure gap"
assert all(new.values()), "Candidate disclosure incomplete"
# Verify the exact restricted edit surface, including legacy copy and all scripts.
assert base.replace(notice(base), "<V3_DISCLOSURE>") == current.replace(
    notice(current), "<V3_DISCLOSURE>"), "Unexpected changes outside V3 notice"
print("NON_DISCLOSURE_BYTES_UNCHANGED PASS")
print("Disclosures only; no account lifecycle, authorization, or production execution tested.")
