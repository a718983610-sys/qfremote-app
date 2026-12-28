#!/usr/bin/env python3
"""Pre-build verification gate for Android 6 QFR_NATIVE_* variables and request-domain constants.

Batch 7:
- Full SHA-256 only. A prefix-only manifest is always rejected, including when it
  carries a long prefixRetentionReason. That reason cannot select a weaker compare.
- Allowed request domains are the code constants app.qfremote.top and qfremote.top.
  A manifest that adds another host does not make that host legal.
- URL checks cover assignments, Uri.parse, '+' concatenation, adjacent string
  literals, interpolation, multi-line literals, named Uri host arguments, and
  shadowed kServerHost / kServerOrigin bindings.
"""
import argparse
import base64
import hashlib
import json
import os
import posixpath
import re
import sys
from pathlib import Path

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
HEX16_RE = re.compile(r"^[a-f0-9]{16}$")
ED25519_SPKI_PREFIX = bytes.fromhex("302a300506032b6570032100")
ALLOWED_HOST_INTERP = {"kServerHost"}
SERVICES_REL = "lib/app/services.dart"
URL_HOST_RE = re.compile(r"(?:https?|wss?)://([^\s/\\?#]*)", re.I)
IMPORT_STMT_RE = re.compile(r"(?m)^(?:import|export|part)\s+([^;]*);")
DART_SPEC_RE = re.compile(r"""['\"]([^'\"]+\.dart)['\"]""")
HOST_ARG_RE = re.compile(
    r"""\bhost\s*:\s*(?:(?P<q>['\"])(?P<lit>[^'\"]+)(?P=q)|(?P<name>[A-Za-z_][A-Za-z0-9_]*))"""
)
SHADOW_RE = re.compile(r"\b(?:kServerHost|kServerOrigin)\s*=")
PINNED_REQUEST_DOMAINS = frozenset({"app.qfremote.top", "qfremote.top"})

REQUIRED_CONSTANTS = [
    ("kServerHost", "const String kServerHost = 'app.qfremote.top';"),
    ("kServerOrigin", "const String kServerOrigin = 'https://$kServerHost';"),
    ("kTrustedSvcOrigins", "const Set<String> kTrustedSvcOrigins = {'https://app.qfremote.top'};"),
    ("kSvcBaseOrigin", "const String kSvcBaseOrigin = 'https://app.qfremote.top';"),
    ("kProductJsonUrl", "const String kProductJsonUrl = 'https://qfremote.top/product.json';"),
    ("kWebsiteUrl", "const String kWebsiteUrl = 'https://qfremote.top/';"),
]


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
    """Return a syntactically valid value with a wrong SHA-256 for CI negative testing."""
    if var_name in ("QFR_NATIVE_GATEWAY", "QFR_NATIVE_AUTHORITY", "QFR_NATIVE_DEPLOYMENT"):
        return "wrong-value.qfremote.top"
    if var_name in ("QFR_NATIVE_WEB_ASSET_SHA256", "QFR_NATIVE_MARKER_SHA256"):
        return "0123456789abcdef" * 4
    fake_spki = ED25519_SPKI_PREFIX + bytes(range(1, 33))
    return base64.urlsafe_b64encode(fake_spki).decode("ascii").rstrip("=")


def _find_string_end(text: str, i: int, quote: str, triple: bool, raw: bool) -> int:
    n = len(text)
    if triple:
        token = quote * 3
        while i < n:
            if text.startswith(token, i):
                return i
            if not raw and text[i] == "\\":
                i += 2
                continue
            i += 1
        return n
    while i < n:
        if not raw and text[i] == "\\":
            i += 2
            continue
        if text[i] == quote or text[i] == "\n":
            return i
        i += 1
    return n


def _decode_string_body(body: str, raw: bool) -> str:
    if raw:
        return body
    out: list[str] = []
    i = 0
    n = len(body)
    while i < n:
        if body[i] == "\\" and i + 1 < n:
            out.append(body[i + 1])
            i += 2
            continue
        if body[i] == "$" and i + 1 < n:
            if body[i + 1] == "{":
                depth = 1
                j = i + 2
                while j < n and depth:
                    if body[j] == "{":
                        depth += 1
                    elif body[j] == "}":
                        depth -= 1
                    j += 1
                expr = body[i + 2 : j - 1].strip() if depth == 0 else ""
                name = expr if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", expr) else "EXPR"
                out.append("\x00" + name + "\x00")
                i = j
                continue
            m = re.match(r"[A-Za-z_][A-Za-z0-9_]*", body[i + 1 :])
            if m:
                out.append("\x00" + m.group(0) + "\x00")
                i += 1 + len(m.group(0))
                continue
        out.append(body[i])
        i += 1
    return "".join(out)


def iter_string_literals(text: str) -> list[tuple[int, int, str]]:
    """Return (start, end, decoded) for Dart string literals, skipping comments."""
    found: list[tuple[int, int, str]] = []
    i = 0
    n = len(text)
    while i < n:
        if text.startswith("//", i):
            nl = text.find("\n", i)
            i = n if nl < 0 else nl + 1
            continue
        if text.startswith("/*", i):
            end = text.find("*/", i + 2)
            i = n if end < 0 else end + 2
            continue
        raw = False
        if text[i] in "rR" and i + 1 < n and text[i + 1] in "'\"":
            raw = True
            i += 1
        if i < n and text[i] in "'\"":
            quote = text[i]
            triple = text.startswith(quote * 3, i)
            start = i - (1 if raw else 0)
            content_at = i + (3 if triple else 1)
            end_at = _find_string_end(text, content_at, quote, triple, raw)
            if triple:
                if text.startswith(quote * 3, end_at):
                    body = text[content_at:end_at]
                    finish = end_at + 3
                else:
                    body = text[content_at:]
                    finish = n
            elif end_at < n and text[end_at] == quote:
                body = text[content_at:end_at]
                finish = end_at + 1
            else:
                i = content_at
                continue
            found.append((start, finish, _decode_string_body(body, raw)))
            i = finish
            continue
        i += 1
    return found


def classify_host(host: str, allowed: set[str]) -> str | None:
    if not host:
        return None
    if re.fullmatch(r"\x00[A-Za-z_][A-Za-z0-9_]*\x00", host):
        name = host[1:-1]
        return None if name in ALLOWED_HOST_INTERP else "unresolved_interpolation"
    if "\x00" in host:
        return "unresolved_interpolation"
    value = host.lower()
    if "@" in value:
        value = value.rsplit("@", 1)[-1]
    if value.startswith("["):
        return "disallowed_host"
    if ":" in value:
        value = value.split(":", 1)[0]
    if not value or value in allowed:
        return None
    return "disallowed_host"


def urls_in_decoded(decoded: str, allowed: set[str]) -> list[tuple[str, str]]:
    bad: list[tuple[str, str]] = []
    for match in URL_HOST_RE.finditer(decoded):
        host = match.group(1)
        why = classify_host(host, allowed)
        if why:
            shown = host.replace("\x00", "$")
            bad.append((match.group(0)[:180], why + ":" + shown))
    return bad


def concatenated_strings(text: str, literals: list[tuple[int, int, str]]) -> list[tuple[int, str]]:
    chains: list[tuple[int, str]] = []
    if not literals:
        return chains
    start_i = 0
    while start_i < len(literals):
        pos, end, decoded = literals[start_i]
        combined = decoded
        cursor = end
        j = start_i + 1
        joined = False
        while j < len(literals):
            gap = text[cursor : literals[j][0]]
            if not re.fullmatch(r"\s*\+\s*", gap) and not re.fullmatch(r"\s+", gap):
                break
            combined += literals[j][2]
            cursor = literals[j][1]
            joined = True
            j += 1
        if joined:
            chains.append((pos, combined))
        start_i = j if joined else start_i + 1
    return chains


def named_host_violations(text: str, allowed: set[str]) -> list[str]:
    stripped = _strip_comments_keep_strings(text)
    found: list[str] = []
    for match in HOST_ARG_RE.finditer(stripped):
        if match.group("name"):
            end = match.end()
            if end < len(stripped) and stripped[end] == ".":
                continue
            if match.group("name") != "kServerHost":
                found.append(match.group("name"))
            continue
        host = match.group("lit") or ""
        why = classify_host(host, allowed)
        if why:
            found.append(host.replace("\x00", "$"))
    return found


def shadowed_server_constants(rel: str, text: str) -> list[str]:
    official = rel.endswith("lib/core/constants.dart")
    allowed_lines = {line.strip() for _name, line in REQUIRED_CONSTANTS}
    hits: list[str] = []
    for index, line in enumerate(text.splitlines(), 1):
        if not SHADOW_RE.search(line):
            continue
        if official and line.strip() in allowed_lines:
            continue
        hits.append(f"{rel}:{index} name={SHADOW_RE.search(line).group(0).split('=')[0].strip()}")
    return hits


def line_of(text: str, index: int) -> int:
    return text.count("\n", 0, index) + 1


def resolve_dart_import(from_rel: str, spec: str) -> str | None:
    if spec.startswith("dart:"):
        return None
    if spec.startswith("package:"):
        rest = spec[len("package:") :]
        parts = rest.split("/", 1)
        if len(parts) == 2 and parts[1].endswith(".dart"):
            return posixpath.normpath("lib/" + parts[1])
        return None
    if not spec.endswith(".dart"):
        return None
    joined = posixpath.normpath(posixpath.join(posixpath.dirname(from_rel), spec))
    if joined.startswith("../") or joined.startswith("/"):
        return None
    return joined


def prove_services_not_in_package(repo_root: Path, product_manifest: Path | None = None) -> tuple[bool, str]:
    """True only when services.dart is absent from the APK stage and no staged Dart imports it."""
    manifest = product_manifest or (repo_root / "tools/qfr-cohort/android-product/files.txt")
    if not manifest.is_file():
        return False, "manifest-missing"
    staged: list[str] = []
    for raw in manifest.read_text(encoding="utf-8").splitlines():
        line = raw.strip().replace("\\", "/")
        if not line or line.startswith("#"):
            continue
        if line.startswith("android-app/"):
            line = line[len("android-app/") :]
        staged.append(line)
    if SERVICES_REL in staged:
        return False, "listed-in-android-product-files"
    seen: set[str] = set()
    queue = [p for p in staged if p.endswith(".dart")]
    while queue:
        rel = queue.pop()
        if rel in seen:
            continue
        seen.add(rel)
        if rel == SERVICES_REL:
            return False, "imported-by-staged-dart"
        full = repo_root / "android-app" / rel
        if not full.is_file():
            continue
        source = full.read_text(encoding="utf-8", errors="replace")
        stripped = _strip_comments_keep_strings(source)
        for stmt in IMPORT_STMT_RE.findall(stripped):
            for spec in DART_SPEC_RE.findall(stmt):
                resolved = resolve_dart_import(rel, spec)
                if resolved and resolved not in seen:
                    queue.append(resolved)
    return True, "proven-not-in-package"


def _strip_comments_keep_strings(text: str) -> str:
    out: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        if text.startswith("//", i):
            nl = text.find("\n", i)
            out.append("\n")
            i = n if nl < 0 else nl + 1
            continue
        if text.startswith("/*", i):
            end = text.find("*/", i + 2)
            out.append(" ")
            i = n if end < 0 else end + 2
            continue
        if text[i] in "rR" and i + 1 < n and text[i + 1] in "'\"":
            # Copy the raw string verbatim so its contents are not treated as code.
            raw_mark = i
            i += 1
        else:
            raw_mark = -1
        if i < n and text[i] in "'\"":
            quote = text[i]
            triple = text.startswith(quote * 3, i)
            content_at = i + (3 if triple else 1)
            end_at = _find_string_end(text, content_at, quote, triple, raw_mark >= 0)
            finish = end_at + (3 if triple and text.startswith(quote * 3, end_at) else 1 if end_at < n and not triple and text[end_at] == quote else 0)
            if finish <= i:
                out.append(text[i])
                i += 1
                continue
            start = raw_mark if raw_mark >= 0 else i
            out.append(text[start:finish])
            i = finish
            continue
        out.append(text[i])
        i += 1
    return "".join(out)


def verify_origin_constants(
    repo_root: Path,
    allowed_domains: set[str],
    product_manifest: Path | None = None,
) -> tuple[bool, list[str], list[str], int]:
    """Scan Dart strings for request URLs. Classification uses the pinned domains only."""
    checked: list[str] = []
    errors: list[str] = []
    requested = {str(d).lower() for d in allowed_domains}
    if requested != set(PINNED_REQUEST_DOMAINS):
        errors.append(
            "allowed_request_domains_not_pinned requested=" + ",".join(sorted(requested))
        )
    allowed = set(PINNED_REQUEST_DOMAINS)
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

    excluded, why = prove_services_not_in_package(repo_root, product_manifest)
    if excluded:
        checked.append("services_dart_excluded=proven-not-in-package")
    else:
        checked.append(f"services_dart_excluded=scanned:{why}")

    dart_files = sorted(lib_dir.rglob("*.dart"))
    scanned_files = 0
    services_repo = "android-app/" + SERVICES_REL
    for df in dart_files:
        rel = df.relative_to(repo_root).as_posix()
        if excluded and rel == services_repo:
            continue
        scanned_files += 1
        text = df.read_text(encoding="utf-8", errors="replace")
        literals = iter_string_literals(text)
        pieces: list[tuple[int, str, str]] = [(start, decoded, "literal") for start, _end, decoded in literals]
        for start, decoded in concatenated_strings(text, literals):
            pieces.append((start, decoded, "concat"))
        for start, decoded, form in pieces:
            line = line_of(text, start)
            for match in URL_HOST_RE.finditer(decoded):
                host = match.group(1)
                why = classify_host(host, allowed)
                shown = (host or "").replace("\x00", "$")
                checked.append(f"{df.name}:{line}={shown or '-'}")
                if why:
                    errors.append(
                        f"disallowed_request_domain {rel}:{line} form={form} url={match.group(0)[:180]} host={shown} ({why})"
                    )
        for host_hit in named_host_violations(text, allowed):
            errors.append(f"disallowed_request_domain {rel} form=uri_host host={host_hit}")
            checked.append(f"{df.name}:uri_host={host_hit}")
        for shadow_hit in shadowed_server_constants(rel, text):
            errors.append(f"shadowed_server_constant {shadow_hit}")
            checked.append(f"shadow={shadow_hit}")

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
    full_map = manifest.get("expectedSha256") if isinstance(manifest.get("expectedSha256"), dict) else {}
    prefix_map = manifest.get("expectedSha256Prefixes") if isinstance(manifest.get("expectedSha256Prefixes"), dict) else {}
    if full_map:
        compare_mode = "full"
    else:
        compare_mode = "prefix-only-unregistered"
    manifest_domains = {
        str(d).lower() for d in (manifest.get("allowedRequestDomains") or []) if isinstance(d, str)
    }

    origin_ok, checked_consts, origin_errors, scanned_dart_files = verify_origin_constants(
        repo_root, PINNED_REQUEST_DOMAINS
    )
    if manifest_domains != set(PINNED_REQUEST_DOMAINS):
        origin_ok = False
        origin_errors.append(
            "allowed_request_domains_not_pinned manifest=" + ",".join(sorted(manifest_domains))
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

        fp_full = hashlib.sha256(val.encode("utf-8")).hexdigest() if val else "none"
        fp_prefix = fp_full[:16] if val else "none"
        exp_full = str(full_map.get(n, "")).strip().lower()
        exp_prefix = str(prefix_map.get(n, "")).strip().lower()
        ok, status = VALIDATORS[n](val)
        if ok:
            if compare_mode != "full":
                ok = False
                status = "prefix_only_without_registered_reason"
            else:
                if not HEX64_RE.match(exp_full):
                    ok = False
                    status = "invalid_expected_sha256_config"
                elif exp_prefix and exp_prefix != exp_full[:16]:
                    ok = False
                    status = "prefix_inconsistent_with_full_sha256"
                elif fp_full != exp_full:
                    ok = False
                    status = "fingerprint_mismatch"
        if not ok:
            all_ok = False
        rows.append((n, status, fp_full, fp_prefix, exp_full or exp_prefix))

    services_note = next(
        (c.split("=", 1)[1] for c in checked_consts if c.startswith("services_dart_excluded=")),
        "unknown",
    )
    try:
        manifest_rel = manifest_path.relative_to(repo_root).as_posix()
    except ValueError:
        manifest_rel = str(manifest_path)
    out_lines = [
        f"commit={commit}",
        "stage=prebuild_variable_gate",
        "signed=false (unsigned candidate)",
        f"expected_fingerprint_manifest={manifest_rel}",
        f"sha256_compare={compare_mode}",
        f"simulate_missing_var={sim_missing or 'none'}",
        f"simulate_wrong_var={sim_wrong or 'none'}",
        f"origin_constants_scanned_dart_files={scanned_dart_files}",
        f"origin_constants_checked_count={len(checked_consts)}",
        f"origin_constants_checked={','.join(checked_consts[:30])}",
        f"services_dart_excluded={services_note}",
        f"url_forms=assignment,uri_parse,concat,interpolation,multiline",
        f"pinned_server_origin_ok={'yes' if origin_ok else 'no'} (expected={manifest.get('expectedServerOrigin', '')})",
    ]
    if origin_errors:
        out_lines.append(f"origin_errors={'; '.join(origin_errors)}")
    for n, status, fp_full, fp_prefix, expected in rows:
        out_lines.append(
            f"var_{n}={status} (sha256={fp_full}, sha256_prefix={fp_prefix}, expected={expected})"
        )
    out_lines.append(f"variables_provisioned={'yes' if all_ok else 'no'}")
    if not all_ok:
        out_lines.append("apk_uploaded=no (blocked before native build; no placeholder APK generated)")
    return all_ok, "\n".join(out_lines) + "\n"


def formal_placeholder_acceptance(values: dict) -> dict:
    """Count how many of the six formal assembly values would be accepted.

    Placeholder, empty, and low-entropy values must not be counted as provisioned.
    """
    accepted = []
    rejected = []
    for name in VAR_NAMES:
        raw = "" if values is None else values.get(name, "")
        ok, reason = VALIDATORS[name]("" if raw is None else str(raw))
        if ok:
            accepted.append(name)
        else:
            rejected.append({"name": name, "reason": reason})
    return {"accepted": accepted, "rejected": rejected, "acceptedCount": len(accepted)}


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
