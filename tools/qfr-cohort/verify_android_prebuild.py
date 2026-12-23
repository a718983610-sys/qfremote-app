#!/usr/bin/env python3
"""Pre-build verification gate for Android 6 QFR_NATIVE_* variables & all request-domain constants.

Enforces:
1. All 6 QFR_NATIVE_* variables pass grammar/format/domain/entropy/SPKI validation AND strictly
   match their repository-pinned sha256_prefix in android-app/config/expected-native-fingerprints.json.
2. Expanded request-domain / origin verification across ALL Dart files in android-app/lib/
   (verifying constants.dart core origin constants AND every const/final URL literal across lib/,
   excluding only explicitly excluded legacy test-memory fixture).
3. Emits machine-readable BUILD_PROVENANCE.txt; exits non-zero on any failure so Gradle never runs.
"""
import argparse
import base64
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

VAR_NAMES = [
    "QFR_NATIVE_GATEWAY",
    "QFR_NATIVE_AUTHORITY",
    "QFR_NATIVE_DEPLOYMENT",
    "QFR_NATIVE_WEB_ASSET_SHA256",
    "QFR_NATIVE_MARKER_SHA256",
    "QFR_NATIVE_ISSUER_PUBLIC_KEY_SPKI",
]

PLACEHOLDER_RE = re.compile(
    r"(ci-compile-only|example|placeholder|localhost|127\.0\.0\.1|changeme|todo|dummy|invalid|staging|test-only)",
    re.I,
)
IDENT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$")
DOMAIN_TLD_RE = re.compile(r"\.(?:com|net|org|io|cn|top|dev|app|local|invalid|xyz|info|biz)$", re.I)
HEX64_RE = re.compile(r"^[a-f0-9]{64}$")
ED25519_SPKI_PREFIX = bytes.fromhex("302a300506032b6570032100")

# Required exact definitions in android-app/lib/core/constants.dart
REQUIRED_CONSTANTS = [
    ("kServerHost", "const String kServerHost = 'app.qfremote.top';"),
    ("kServerOrigin", "const String kServerOrigin = 'https://$kServerHost';"),
    ("kTrustedSvcOrigins", "const Set<String> kTrustedSvcOrigins = {'https://app.qfremote.top'};"),
    ("kSvcBaseOrigin", "const String kSvcBaseOrigin = 'https://app.qfremote.top';"),
    ("kProductJsonUrl", "const String kProductJsonUrl = 'https://qfremote.top/product.json';"),
    ("kWebsiteUrl", "const String kWebsiteUrl = 'https://qfremote.top/';"),
]

# Legacy 2.x excluded file (not in tools/qfr-cohort/android-product/files.txt) with in-memory test factory
EXCLUDED_LEGACY_FILES = {
    "android-app/lib/app/services.dart",
}

URL_LITERAL_RE = re.compile(r"""(?:const|final|static)[^;\n]*?['"]((?:https?|wss?)://[^'"\s$]+)['"]""")


def check_identifier(v: str) -> tuple[bool, str]:
    if not v:
        return False, "missing"
    if v == "constructor" or not IDENT_RE.match(v):
        return False, "invalid_identifier_grammar"
    if PLACEHOLDER_RE.search(v):
        return False, "placeholder_rejected"
    if DOMAIN_TLD_RE.search(v) and not (v.lower() == "qfremote.top" or v.lower().endswith(".qfremote.top")):
        return False, "wrong_domain_rejected"
    return True, "ok"


def check_sha256(v: str) -> tuple[bool, str]:
    if not v:
        return False, "missing"
    if not HEX64_RE.match(v):
        return False, "invalid_sha256_format"
    if len(set(v)) <= 2:
        return False, "low_entropy_placeholder_hash"
    return True, "ok"


def check_ed25519_spki(v: str) -> tuple[bool, str]:
    if not v:
        return False, "missing"
    if PLACEHOLDER_RE.search(v) or "AAAAAAAAAAAAAAAA" in v:
        return False, "placeholder_key_rejected"
    try:
        pad = "=" * ((4 - len(v) % 4) % 4)
        raw = base64.urlsafe_b64decode(v + pad)
    except Exception:
        return False, "invalid_base64url"
    if len(raw) != 44:
        return False, f"invalid_spki_length_{len(raw)}"
    if not raw.startswith(ED25519_SPKI_PREFIX):
        return False, "invalid_ed25519_spki_asn1_header"
    key_bytes = raw[12:]
    if len(set(key_bytes)) <= 2:
        return False, "low_entropy_public_key"
    return True, "ok"


VALIDATORS = {
    "QFR_NATIVE_GATEWAY": check_identifier,
    "QFR_NATIVE_AUTHORITY": check_identifier,
    "QFR_NATIVE_DEPLOYMENT": check_identifier,
    "QFR_NATIVE_WEB_ASSET_SHA256": check_sha256,
    "QFR_NATIVE_MARKER_SHA256": check_sha256,
    "QFR_NATIVE_ISSUER_PUBLIC_KEY_SPKI": check_ed25519_spki,
}


def make_synthetic_wrong_value(var_name: str) -> str:
    """Return a syntactically valid value with a WRONG sha256_prefix for CI negative testing."""
    if var_name in ("QFR_NATIVE_GATEWAY", "QFR_NATIVE_AUTHORITY", "QFR_NATIVE_DEPLOYMENT"):
        return "wrong-value.qfremote.top"
    if var_name in ("QFR_NATIVE_WEB_ASSET_SHA256", "QFR_NATIVE_MARKER_SHA256"):
        return "0123456789abcdef" * 4
    # Syntactically valid 44-byte Ed25519 SPKI with wrong key bytes
    fake_spki = ED25519_SPKI_PREFIX + bytes(range(1, 33))
    return base64.urlsafe_b64encode(fake_spki).decode("ascii").rstrip("=")


def verify_origin_constants(repo_root: Path, allowed_domains: set[str]) -> tuple[bool, list[str], list[str], int]:
    """Verify core constants in constants.dart AND all const/final URL literals across android-app/lib."""
    checked: list[str] = []
    errors: list[str] = []
    lib_dir = repo_root / "android-app/lib"
    constants_path = lib_dir / "core/constants.dart"
    if not constants_path.is_file():
        return False, checked, ["missing android-app/lib/core/constants.dart"], 0

    const_text = constants_path.read_text(encoding="utf-8")
    for cname, expected_line in REQUIRED_CONSTANTS:
        if expected_line in const_text:
            checked.append(f"constants.dart:{cname}")
        else:
            errors.append(f"constants.dart missing or altered {cname}")

    dart_files = sorted(lib_dir.rglob("*.dart"))
    scanned_files = 0
    for df in dart_files:
        rel = df.relative_to(repo_root).as_posix()
        if rel in EXCLUDED_LEGACY_FILES:
            continue
        scanned_files += 1
        lines = df.read_text(encoding="utf-8").splitlines()
        for idx, line in enumerate(lines, start=1):
            stripped = line.strip()
            if stripped.startswith("//") or stripped.startswith("/*") or stripped.startswith("*"):
                continue
            for m in URL_LITERAL_RE.finditer(line):
                url = m.group(1)
                parsed = urlparse(url)
                host = (parsed.hostname or "").lower()
                checked.append(f"{df.name}:{idx}={host}")
                if host not in allowed_domains:
                    errors.append(f"disallowed_request_domain {rel}:{idx} url={url} host={host}")

    return len(errors) == 0, checked, errors, scanned_files


def run_prebuild_gate(
    repo_root: Path,
    manifest_path: Path,
    env: dict[str, str],
    commit: str,
    sim_missing: str = "",
    sim_wrong: str = "",
) -> tuple[bool, str]:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    expected_prefixes: dict[str, str] = manifest["expectedSha256Prefixes"]
    allowed_domains = {d.lower() for d in manifest["allowedRequestDomains"]}

    origin_ok, checked_consts, origin_errors, scanned_dart_files = verify_origin_constants(
        repo_root, allowed_domains
    )

    all_ok = origin_ok
    rows = []
    for n in VAR_NAMES:
        if sim_missing and sim_missing == n:
            val = ""
        elif sim_wrong and sim_wrong == n:
            val = make_synthetic_wrong_value(n)
        else:
            val = (env.get(n) or "").strip()

        exp_prefix = str(expected_prefixes.get(n, "")).strip().lower()
        ok, status = VALIDATORS[n](val)
        fp = hashlib.sha256(val.encode("utf-8")).hexdigest()[:16] if val else "none"
        if ok:
            if not re.match(r"^[0-9a-f]{16}$", exp_prefix):
                ok = False
                status = "invalid_expected_prefix_config"
            elif fp != exp_prefix:
                ok = False
                status = "fingerprint_mismatch"
        if not ok:
            all_ok = False
        rows.append((n, status, fp, exp_prefix))

    out_lines = [
        f"commit={commit}",
        "stage=prebuild_variable_gate",
        "signed=false (unsigned candidate)",
        f"expected_fingerprint_manifest={manifest_path.relative_to(repo_root).as_posix() if manifest_path.is_relative_to(repo_root) else manifest_path}",
        f"simulate_missing_var={sim_missing or 'none'}",
        f"simulate_wrong_var={sim_wrong or 'none'}",
        f"origin_constants_scanned_dart_files={scanned_dart_files}",
        f"origin_constants_checked_count={len(checked_consts)}",
        f"origin_constants_checked={','.join(checked_consts[:30])}",
        f"pinned_server_origin_ok={'yes' if origin_ok else 'no'} (expected={manifest['expectedServerOrigin']})",
    ]
    if origin_errors:
        out_lines.append(f"origin_errors={'; '.join(origin_errors)}")
    for n, status, fp, exp_prefix in rows:
        out_lines.append(f"var_{n}={status} (sha256_prefix={fp}, expected_prefix={exp_prefix})")
    out_lines.append(f"variables_provisioned={'yes' if all_ok else 'no'}")
    if not all_ok:
        out_lines.append("apk_uploaded=no (blocked before Gradle build; no placeholder APK generated)")
    return all_ok, "\n".join(out_lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--manifest", default="android-app/config/expected-native-fingerprints.json")
    parser.add_argument("--out", required=True)
    parser.add_argument("--commit", default=os.environ.get("GITHUB_SHA", "local"))
    args = parser.parse_args()

    repo_root = Path(args.repo_root).resolve()
    manifest_path = (repo_root / args.manifest).resolve() if not Path(args.manifest).is_absolute() else Path(args.manifest)
    sim_missing = (os.environ.get("SIMULATE_MISSING_VAR") or "").strip()
    sim_wrong = (os.environ.get("SIMULATE_WRONG_VAR") or "").strip()

    all_ok, report = run_prebuild_gate(
        repo_root=repo_root,
        manifest_path=manifest_path,
        env=dict(os.environ),
        commit=args.commit,
        sim_missing=sim_missing,
        sim_wrong=sim_wrong,
    )
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(report, encoding="utf-8")
    sys.stdout.write(report)
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
