"""Read-only Android package disclosure regression; no APK build or execution."""
from pathlib import Path
import subprocess

BASE = "d779f9161ad60eab1374f5324e039a1414f31832"
PAGE = "android-app/lib/ui/about.dart"
CLAUSES = {
    "integrity": "下载完成，完整性核对通过",
    "signature_distinction": "完整性通过不代表签名已验证",
    "release_distinction": "也不代表正式发布",
    "official_verified_only": "仅安装官方发布且签名已核验的安装包",
    "unknown_stop": "无法核验时，请勿安装",
}

def notice(source):
    lines = [line for line in source.splitlines() if "下载完成，完整性核对通过" in line]
    assert len(lines) == 1, "Expected exactly one download completion disclosure"
    return lines[0]

def scan(label, source):
    line = notice(source)
    checks = {name: clause in line for name, clause in CLAUSES.items()}
    for name, result in checks.items():
        print(f"{label} {name}: {'PASS' if result else 'FAIL'}")
    print(f"{label} {sum(checks.values())}/{len(checks)}")
    return checks

original = subprocess.check_output(["git", "show", f"{BASE}:{PAGE}"]).decode("utf-8")
current = Path(PAGE).read_text(encoding="utf-8")
assert not all(scan("BASE", original).values())
assert all(scan("CURRENT", current).values())
assert original.replace(notice(original), "<NOTICE>") == current.replace(
    notice(current), "<NOTICE>"), "Change outside download notice"
print("NON_DISCLOSURE_BYTES_UNCHANGED PASS")
print("No Android build, signature, package install, or update behavior tested.")
