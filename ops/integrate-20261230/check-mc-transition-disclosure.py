"""Read-only release disclosure check: no package or service execution."""
from pathlib import Path
import subprocess

BASE = "d779f9161ad60eab1374f5324e039a1414f31832"
ROOT = "website/live-snapshot-20261228/"
PAGE = ROOT + "3.0/index.html"
CLAUSES = {
    "legacy_identified": "MeshCentral",
    "current_release": "当前正式版 2.4.4",
    "no_premature_acceptance": "正式分发验收及生产切换尚未完成",
    "no_false_clearance": "不表示旧组件已清除",
    "separate_approval": "正式切换须另行批准",
    "user_instructions": "公布适用版本和安装、卸载说明",
}

def original(path):
    return subprocess.check_output(["git", "show", f"{BASE}:{path}"])

def notice(source):
    lines = [x for x in source.splitlines() if "MeshCentral" in x and "QFCore" in x]
    assert len(lines) == 1
    return lines[0]

def scan(label, source):
    line = notice(source)
    checks = {name: text in line for name, text in CLAUSES.items()}
    for name, ok in checks.items():
        print(f"{label} {name}: {'PASS' if ok else 'FAIL'}")
    print(f"{label} {sum(checks.values())}/{len(checks)}")
    return checks

base = original(PAGE).decode("utf-8")
candidate = Path(PAGE).read_text(encoding="utf-8")
assert not all(scan("BASE", base).values())
assert all(scan("CURRENT", candidate).values())
assert base.replace(notice(base), "<NOTICE>") == candidate.replace(notice(candidate), "<NOTICE>")
print("OUTSIDE_MIGRATION_NOTICE_UNCHANGED PASS")
for path in [ROOT + "download/index.html", ROOT + "changelog/index.html"]:
    assert original(path) == Path(path).read_bytes(), path
    print(f"RELEASE_PAGE_UNCHANGED PASS {path}")
print("Disclosure only; no distribution package validation, component removal, service switch or release.")
