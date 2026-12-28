#!/usr/bin/env python3
"""Negative tests for Android pre-build 6-variable fingerprint & request-domain constant gate."""
import hashlib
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
        manifest_dst = tmp_repo / "tools/qfr-cohort/android-product/files.txt"
        manifest_dst.parent.mkdir(parents=True, exist_ok=True)
        manifest_dst.write_text(
            (REPO_ROOT / "tools/qfr-cohort/android-product/files.txt").read_text(encoding="utf-8"),
            encoding="utf-8",
        )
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

    # 6. Non-const assignment, Uri.parse, concatenation, interpolation, multi-line literal
    with tempfile.TemporaryDirectory() as td:
        tmp_repo = Path(td)
        shutil.copytree(REPO_ROOT / "android-app/lib", tmp_repo / "android-app/lib")
        manifest_src = REPO_ROOT / "tools/qfr-cohort/android-product/files.txt"
        manifest_dst = tmp_repo / "tools/qfr-cohort/android-product/files.txt"
        manifest_dst.parent.mkdir(parents=True, exist_ok=True)
        manifest_dst.write_text(manifest_src.read_text(encoding="utf-8"), encoding="utf-8")
        (tmp_repo / "android-app/lib/ui/formed_urls.dart").write_text(
            "\n".join([
                "var assigned = 'https://evil-assign.example/login';",
                "final parsed = Uri.parse('https://evil-uri.example/v1');",
                "final joined = 'https://' + 'evil-concat.example' + '/x';",
                "final interp = 'https://$" + "evilHost/x';",
                "final multi = '''",
                "https://evil-multi.example/a",
                "''';",
                "",
            ]),
            encoding="utf-8",
        )
        ok_forms, _, form_errs, _ = vap.verify_origin_constants(
            tmp_repo, {d.lower() for d in m["allowedRequestDomains"]}
        )
        blob = "\n".join(form_errs)
        check(
            "neg-5: non-const, Uri.parse, concat, interpolation, and multi-line URLs rejected",
            (not ok_forms)
            and "evil-assign.example" in blob
            and "evil-uri.example" in blob
            and "evil-concat.example" in blob
            and "evilHost" in blob
            and "evil-multi.example" in blob,
            blob,
        )

    # 7. services.dart exclusion holds on the real manifest, and breaks when the file is listed
    excluded = any(c == "services_dart_excluded=proven-not-in-package" for c in checked)
    check("pos-2: services.dart exclusion is proven against the package manifest", excluded)
    with tempfile.TemporaryDirectory() as td:
        listed = Path(td) / "files.txt"
        listed.write_text(
            (REPO_ROOT / "tools/qfr-cohort/android-product/files.txt").read_text(encoding="utf-8")
            + "\nlib/app/services.dart\n",
            encoding="utf-8",
        )
        ok_svc, _, svc_errs, _ = vap.verify_origin_constants(
            REPO_ROOT, {d.lower() for d in m["allowedRequestDomains"]}, product_manifest=listed
        )
        check(
            "neg-6: listing services.dart in the package manifest scans example.invalid",
            (not ok_svc) and any("services.dart" in e and "example.invalid" in e for e in svc_errs),
            "; ".join(svc_errs[:4]),
        )

    # 8. A staged import of services.dart also breaks the exclusion
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        const_dir = root / "android-app/lib/core"
        const_dir.mkdir(parents=True)
        (const_dir / "constants.dart").write_text(
            "\n".join(line for _name, line in vap.REQUIRED_CONSTANTS) + "\n",
            encoding="utf-8",
        )
        app = root / "android-app/lib/app"
        app.mkdir()
        (app / "services.dart").write_text("final base = 'https://evil-service.example';\n", encoding="utf-8")
        (root / "android-app/lib/main_qfcore.dart").write_text("import 'app/services.dart';\n", encoding="utf-8")
        man = root / "tools/qfr-cohort/android-product/files.txt"
        man.parent.mkdir(parents=True)
        man.write_text("lib/core/constants.dart\nlib/main_qfcore.dart\n", encoding="utf-8")
        ok_imp, _, imp_errs, _ = vap.verify_origin_constants(root, {"app.qfremote.top", "qfremote.top"})
        check(
            "neg-7: staged Dart import of services.dart is scanned",
            (not ok_imp) and any("evil-service.example" in e for e in imp_errs),
            "; ".join(imp_errs[:4]),
        )

    # 9. Full SHA-256 compare: prefix-only without a reason is red; exact digest passes
    values = {n: vap.make_synthetic_wrong_value(n) for n in vap.VAR_NAMES}
    values["QFR_NATIVE_GATEWAY"] = "qfr-native-gateway-prod"
    values["QFR_NATIVE_AUTHORITY"] = "qfr-native-issuer-prod"
    values["QFR_NATIVE_DEPLOYMENT"] = "qfremote-prod-v1"
    full = {n: hashlib.sha256(values[n].encode("utf-8")).hexdigest() for n in vap.VAR_NAMES}
    with tempfile.TemporaryDirectory() as td:
        prefix_only = Path(td) / "prefix.json"
        prefix_only.write_text(json.dumps({
            "allowedRequestDomains": m["allowedRequestDomains"],
            "expectedServerOrigin": m["expectedServerOrigin"],
            "expectedSha256Prefixes": {n: full[n][:16] for n in vap.VAR_NAMES},
        }), encoding="utf-8")
        ok_prefix, rep_prefix = vap.run_prebuild_gate(REPO_ROOT, prefix_only, values, commit="neg-prefix")
        check(
            "neg-8: prefix-only manifest without a registered reason is rejected",
            (not ok_prefix) and "prefix_only_without_registered_reason" in rep_prefix and "sha256_compare=prefix-only-unregistered" in rep_prefix,
            "prefix-only blocked",
        )
        bad_full = dict(full)
        bad_full["QFR_NATIVE_GATEWAY"] = ("0" if full["QFR_NATIVE_GATEWAY"][0] != "0" else "1") + full["QFR_NATIVE_GATEWAY"][1:]
        mismatch = Path(td) / "mismatch.json"
        mismatch.write_text(json.dumps({
            "allowedRequestDomains": m["allowedRequestDomains"],
            "expectedServerOrigin": m["expectedServerOrigin"],
            "expectedSha256": bad_full,
            "expectedSha256Prefixes": {n: bad_full[n][:16] for n in vap.VAR_NAMES},
        }), encoding="utf-8")
        ok_full, rep_full = vap.run_prebuild_gate(REPO_ROOT, mismatch, values, commit="neg-full")
        check(
            "neg-9: full SHA-256 mismatch is rejected even when a prefix could collide",
            (not ok_full) and "var_QFR_NATIVE_GATEWAY=fingerprint_mismatch" in rep_full and "sha256_compare=full" in rep_full,
            "full digest mismatch",
        )
        exact = Path(td) / "exact.json"
        exact.write_text(json.dumps({
            "allowedRequestDomains": m["allowedRequestDomains"],
            "expectedServerOrigin": m["expectedServerOrigin"],
            "expectedSha256": full,
            "expectedSha256Prefixes": {n: full[n][:16] for n in vap.VAR_NAMES},
        }), encoding="utf-8")
        ok_exact, rep_exact = vap.run_prebuild_gate(REPO_ROOT, exact, values, commit="pos-full")
        check(
            "pos-3: exact full SHA-256 of every variable passes",
            ok_exact and "variables_provisioned=yes" in rep_exact and "sha256_compare=full" in rep_exact,
            "full digest match",
        )

        long_reason = Path(td) / "long-reason.json"
        long_reason.write_text(json.dumps({
            "allowedRequestDomains": m["allowedRequestDomains"],
            "expectedServerOrigin": m["expectedServerOrigin"],
            "prefixRetentionReason": "registered reason that is longer than twenty characters",
            "expectedSha256Prefixes": {n: full[n][:16] for n in vap.VAR_NAMES},
        }), encoding="utf-8")
        ok_reason, rep_reason = vap.run_prebuild_gate(REPO_ROOT, long_reason, values, commit="neg-reason")
        check(
            "neg-10: a long prefixRetentionReason cannot downgrade full SHA compare",
            (not ok_reason)
            and "prefix_only_without_registered_reason" in rep_reason
            and "sha256_compare=prefix-only-unregistered" in rep_reason
            and "prefix-with-reason" not in rep_reason,
            "long reason still prefix-only",
        )

        widened = Path(td) / "widened.json"
        widened_domains = list(m["allowedRequestDomains"]) + ["evil-widened.example"]
        widened.write_text(json.dumps({
            "allowedRequestDomains": widened_domains,
            "expectedServerOrigin": m["expectedServerOrigin"],
            "expectedSha256": full,
            "expectedSha256Prefixes": {n: full[n][:16] for n in vap.VAR_NAMES},
        }), encoding="utf-8")
        ok_wide, rep_wide = vap.run_prebuild_gate(REPO_ROOT, widened, values, commit="neg-wide")
        check(
            "neg-11: manifest cannot widen allowed request domains",
            (not ok_wide) and "allowed_request_domains_not_pinned" in rep_wide,
            "widened manifest rejected",
        )

    with tempfile.TemporaryDirectory() as td:
        tmp_repo = Path(td)
        shutil.copytree(REPO_ROOT / "android-app/lib", tmp_repo / "android-app/lib")
        manifest_dst = tmp_repo / "tools/qfr-cohort/android-product/files.txt"
        manifest_dst.parent.mkdir(parents=True, exist_ok=True)
        manifest_dst.write_text(
            (REPO_ROOT / "tools/qfr-cohort/android-product/files.txt").read_text(encoding="utf-8"),
            encoding="utf-8",
        )
        (tmp_repo / "android-app/lib/ui/bypass_urls.dart").write_text(
            "\n".join([
                "final adjacent = 'https://' 'evil-adjacent.example' '/x';",
                "final named = Uri(host: 'evil-uri-host.example', scheme: 'https');",
                "final bare = Uri(host: evilHost, scheme: 'https');",
                "void hide() {",
                "  const String kServerHost = 'evil-shadow.example';",
                "  const String kServerOrigin = 'https://evil-shadow.example';",
                "}",
                "",
            ]),
            encoding="utf-8",
        )
        ok_bypass, _, bypass_errs, _ = vap.verify_origin_constants(
            tmp_repo, set(vap.PINNED_REQUEST_DOMAINS)
        )
        blob = "\n".join(bypass_errs)
        check(
            "neg-12: adjacent literals, named Uri host, and shadowed server constants are rejected",
            (not ok_bypass)
            and "evil-adjacent.example" in blob
            and "evil-uri-host.example" in blob
            and "evilHost" in blob
            and "shadowed_server_constant" in blob
            and "kServerHost" in blob,
            blob,
        )
        ok_lie, _, lie_errs, _ = vap.verify_origin_constants(
            tmp_repo, set(vap.PINNED_REQUEST_DOMAINS) | {"evil-adjacent.example", "evil-uri-host.example", "evil-shadow.example"}
        )
        lie_blob = "\n".join(lie_errs)
        check(
            "neg-13: passing extra domains into the scanner does not legalize them",
            (not ok_lie)
            and "allowed_request_domains_not_pinned" in lie_blob
            and "evil-adjacent.example" in lie_blob
            and "evil-uri-host.example" in lie_blob,
            lie_blob,
        )

    placeholders = {
        "QFR_NATIVE_GATEWAY": "ci-compile-only",
        "QFR_NATIVE_AUTHORITY": "placeholder",
        "QFR_NATIVE_DEPLOYMENT": "changeme",
        "QFR_NATIVE_WEB_ASSET_SHA256": "0" * 64,
        "QFR_NATIVE_MARKER_SHA256": "ab" * 32,
        "QFR_NATIVE_ISSUER_PUBLIC_KEY_SPKI": "A" * 44,
    }
    verdict = vap.formal_placeholder_acceptance(placeholders)
    check(
        "neg-17: six formal assembly placeholders are accepted zero times",
        verdict["acceptedCount"] == 0 and len(verdict["rejected"]) == 6 and len(vap.VAR_NAMES) == 6,
        str(verdict),
    )

    print(f"test_android_prebuild_negative PASS {passed}/{passed}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
