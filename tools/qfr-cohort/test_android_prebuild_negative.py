#!/usr/bin/env python3
"""Negative tests for Android pre-build 6-variable fingerprint & request-domain constant gate."""
import json
import shutil
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify_android_prebuild as vap

REPO_ROOT = Path(__file__).resolve().parents[2]
MANIFEST = REPO_ROOT / "android-app/config/expected-native-fingerprints.json"
passed = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global passed
    if not cond:
        raise AssertionError(f"[FAIL] {name}: {detail}")
    passed += 1
    print(f"[PASS] {name}" + (f" ({detail})" if detail else ""))


def main() -> int:
    # 1. Verify current repo's android-app/lib origin constants pass cleanly
    m = json.loads(MANIFEST.read_text(encoding="utf-8"))
    origin_ok, checked, errs, scanned = vap.verify_origin_constants(
        REPO_ROOT, {d.lower() for d in m["allowedRequestDomains"]}
    )
    check(
        "pos-1: repo android-app/lib origin constants verified",
        origin_ok and scanned > 0 and len(checked) >= 10,
        f"scanned={scanned} dart files, checked={len(checked)} constants",
    )

    # 2. Neg-1: syntactically valid value with WRONG sha256_prefix -> REJECTED
    fake_env = {n: vap.make_synthetic_wrong_value(n) for n in vap.VAR_NAMES}
    ok, report = vap.run_prebuild_gate(REPO_ROOT, MANIFEST, fake_env, commit="neg-test")
    check(
        "neg-1: syntactically valid values with wrong sha256_prefix rejected",
        (not ok) and "fingerprint_mismatch" in report and "variables_provisioned=no" in report,
        "fingerprint_mismatch detected",
    )

    # 3. Neg-2: SIMULATE_WRONG_VAR=QFR_NATIVE_GATEWAY -> REJECTED with fingerprint_mismatch
    ok_sim, rep_sim = vap.run_prebuild_gate(
        REPO_ROOT, MANIFEST, fake_env, commit="neg-test", sim_wrong="QFR_NATIVE_GATEWAY"
    )
    check(
        "neg-2: simulate_wrong_var=QFR_NATIVE_GATEWAY triggers fingerprint_mismatch",
        (not ok_sim) and "var_QFR_NATIVE_GATEWAY=fingerprint_mismatch" in rep_sim,
        "simulate_wrong_var works",
    )

    # 4. Neg-3: missing variable -> REJECTED
    ok_miss, rep_miss = vap.run_prebuild_gate(
        REPO_ROOT, MANIFEST, fake_env, commit="neg-test", sim_missing="QFR_NATIVE_MARKER_SHA256"
    )
    check(
        "neg-3: simulate_missing_var=QFR_NATIVE_MARKER_SHA256 triggers missing",
        (not ok_miss) and "var_QFR_NATIVE_MARKER_SHA256=missing" in rep_miss,
        "missing var rejected",
    )

    # 5. Neg-4: wrong request domain constant in another Dart file -> REJECTED
    with tempfile.TemporaryDirectory() as td:
        tmp_repo = Path(td)
        shutil.copytree(REPO_ROOT / "android-app/lib", tmp_repo / "android-app/lib")
        (tmp_repo / "android-app/lib/ui/evil_endpoint.dart").write_text(
            "const String kEvilApiUrl = 'https://evil-domain.com/v1/login';\n",
            encoding="utf-8",
        )
        ok_dom, _, dom_errs, _ = vap.verify_origin_constants(
            tmp_repo, {d.lower() for d in m["allowedRequestDomains"]}
        )
        check(
            "neg-4: disallowed request domain constant in android-app/lib rejected",
            (not ok_dom) and any("evil-domain.com" in e for e in dom_errs),
            str(dom_errs),
        )

    print(f"test_android_prebuild_negative PASS {passed}/{passed}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
