#!/usr/bin/env python3
"""Scan Windows PE/script files (.exe/.dll/.node/.sys/.ps1/.bat) for retired legacy kernel markers and emit JSON evidence."""
import argparse
import hashlib
import json
from pathlib import Path

# Aligned 1:1 with scripts/gates/gate-meshcentral.mjs LEGACY_MARKERS
RETIRED_MARKERS = (
    "meshcentral",
    "mesh central",
    "mesh-central",
    "mesh_central",
    "meshagent",
    "mesh agent",
    "mesh-agent",
    "mesh_agent",
    "meshcore",
    "meshcmd",
    "meshserver",
    "meshrelay",
    "meshctrl",
    "amtmanager",
    "control.ashx",
    "meshservice",
    "meshcommander",
    "agent-heal",
    "agent heal",
    "agent_heal",
    "qf-agent-heal",
    "qf_agent_heal",
)

SCAN_EXTENSIONS = (".exe", ".dll", ".node", ".sys", ".ps1", ".bat")
BINARY_UTF16_EXTENSIONS = (".exe", ".dll", ".node", ".sys")


def scan_file(path: Path, root: Path | None) -> dict:
    raw = path.read_bytes()
    sha256 = hashlib.sha256(raw).hexdigest()
    lower_ascii = raw.decode("latin1").lower()
    lower_utf16le = (
        raw.decode("utf-16le", errors="ignore").lower()
        if path.suffix.lower() in BINARY_UTF16_EXTENSIONS
        else ""
    )
    hits = []
    for marker in RETIRED_MARKERS:
        if marker in lower_ascii or (lower_utf16le and marker in lower_utf16le):
            hits.append(marker)
    rel = str(path)
    if root is not None:
        try:
            rel = str(path.resolve().relative_to(root.resolve()))
        except ValueError:
            rel = str(path)
    return {
        "path": rel,
        "name": path.name,
        "bytes": len(raw),
        "sha256": sha256,
        "markers": sorted(hits),
        "status": "REJECTED_RETIRED_MARKERS" if hits else "NO_KNOWN_MARKERS",
    }


def collect_targets(inputs: list[str]) -> tuple[list[Path], list[str]]:
    files: list[Path] = []
    missing: list[str] = []
    seen: set[Path] = set()
    for item in inputs:
        p = Path(item)
        if not p.exists():
            missing.append(item)
            continue
        if p.is_file():
            rp = p.resolve()
            if rp not in seen:
                seen.add(rp)
                files.append(p)
        elif p.is_dir():
            for child in sorted(p.rglob("*")):
                if child.is_file() and child.suffix.lower() in SCAN_EXTENSIONS:
                    rp = child.resolve()
                    if rp not in seen:
                        seen.add(rp)
                        files.append(child)
    return files, missing


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("targets", nargs="+", help="Files or directories to scan (missing target => fail)")
    parser.add_argument("--out", required=True, help="Output JSON evidence path")
    parser.add_argument("--root", default=".", help="Repository root for relative paths")
    parser.add_argument("--stage", default="prebuild", help="Scan stage label (prebuild / postbuild)")
    parser.add_argument("--external-companions", default="none", help="External B2 companion source label")
    parser.add_argument(
        "--expected-companions",
        default="",
        help="Comma-separated list of expected companion basenames that MUST be present in scanned files",
    )
    args = parser.parse_args()

    root = Path(args.root).resolve()
    files, missing_targets = collect_targets(args.targets)
    rows = [scan_file(p, root) for p in files]
    failed = [r for r in rows if r["status"] != "NO_KNOWN_MARKERS"]

    expected_list = [x.strip() for x in args.expected_companions.split(",") if x.strip()]
    scanned_names = [r["name"] for r in rows]
    scanned_name_set = set(scanned_names)
    missing_companions = [name for name in expected_list if name not in scanned_name_set]

    errors = []
    if missing_targets:
        errors.append(f"MISSING_TARGETS: {', '.join(missing_targets)}")
    if len(files) == 0:
        errors.append("ZERO_FILES_SCANNED")
    if missing_companions:
        errors.append(f"MISSING_EXPECTED_COMPANIONS: {', '.join(missing_companions)}")
    if failed:
        errors.append(f"RETIRED_MARKERS_FOUND_IN_{len(failed)}_FILES")

    passed = len(errors) == 0
    status = "PASS" if passed else ("FAIL_MISSING_TARGETS" if missing_targets or missing_companions else "FAIL_RETIRED_MARKERS")

    report = {
        "stage": args.stage,
        "status": status,
        "classification": (
            "clean-pe-flow-verified (still unsigned; requires official signing before release)"
            if passed
            else "flow-verification-only (BLOCKED: retired markers or missing targets — NOT a candidate)"
        ),
        "extensionsChecked": list(SCAN_EXTENSIONS),
        "markersChecked": list(RETIRED_MARKERS),
        "externalCompanionsSource": args.external_companions,
        "missingTargets": missing_targets,
        "expectedCompanions": expected_list,
        "expectedCompanionCount": len(expected_list),
        "matchedExpectedCompanionCount": len(expected_list) - len(missing_companions),
        "missingExpectedCompanions": missing_companions,
        "scannedFileCount": len(rows),
        "failedFileCount": len(failed),
        "errors": errors,
        "files": rows,
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(
        f"[scan-pe-retired-markers] stage={args.stage} scanned={len(rows)} "
        f"failed={len(failed)} missing_targets={len(missing_targets)} "
        f"expected_matched={len(expected_list) - len(missing_companions)}/{len(expected_list)} status={status}"
    )
    for err in errors:
        print(f"  [ERROR] {err}")
    for r in failed:
        print(f"  [REJECTED] {r['path']} ({r['bytes']} B, sha256={r['sha256'][:16]}...) markers={','.join(r['markers'])}")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
