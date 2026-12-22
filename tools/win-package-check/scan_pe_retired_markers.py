#!/usr/bin/env python3
"""Scan Windows PE files (.exe/.dll) for retired legacy kernel markers and emit JSON evidence."""
import argparse
import hashlib
import json
import sys
from pathlib import Path

RETIRED_MARKERS = (
    "agent-heal",
    "meshagent",
    "qf-agent-heal",
    "control.ashx",
)

def scan_pe_file(path: Path, root: Path | None) -> dict:
    raw = path.read_bytes()
    sha256 = hashlib.sha256(raw).hexdigest()
    lower_ascii = raw.lower()
    lower_utf16le = raw.decode("utf-16le", errors="ignore").lower()
    hits = []
    for marker in RETIRED_MARKERS:
        m_bytes = marker.encode("ascii")
        if m_bytes in lower_ascii or marker in lower_utf16le:
            hits.append(marker)
    rel = str(path)
    if root is not None:
        try:
            rel = str(path.resolve().relative_to(root.resolve()))
        except ValueError:
            rel = str(path)
    return {
        "path": rel,
        "bytes": len(raw),
        "sha256": sha256,
        "markers": sorted(hits),
        "status": "REJECTED_RETIRED_MARKERS" if hits else "NO_KNOWN_MARKERS",
    }

def collect_targets(inputs: list[str]) -> list[Path]:
    files: list[Path] = []
    for item in inputs:
        p = Path(item)
        if p.is_file():
            files.append(p)
        elif p.is_dir():
            for child in sorted(p.rglob("*")):
                if child.is_file() and child.suffix.lower() in (".exe", ".dll"):
                    files.append(child)
    return files

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("targets", nargs="+", help="PE files or directories to scan")
    parser.add_argument("--out", required=True, help="Output JSON evidence path")
    parser.add_argument("--root", default=".", help="Repository root for relative paths")
    parser.add_argument("--stage", default="prebuild", help="Scan stage label (prebuild / postbuild)")
    parser.add_argument("--external-companions", default="none", help="External B2 companion source label")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    pe_files = collect_targets(args.targets)
    rows = [scan_pe_file(p, root) for p in pe_files]
    failed = [r for r in rows if r["status"] != "NO_KNOWN_MARKERS"]
    passed = len(pe_files) > 0 and len(failed) == 0

    report = {
        "stage": args.stage,
        "status": "PASS" if passed else "FAIL_RETIRED_MARKERS",
        "classification": (
            "clean-pe-flow-verified (still unsigned; requires official signing before release)"
            if passed
            else "flow-verification-only (BLOCKED: retired markers present — NOT a candidate)"
        ),
        "markersChecked": list(RETIRED_MARKERS),
        "externalCompanionsSource": args.external_companions,
        "scannedPeCount": len(rows),
        "failedPeCount": len(failed),
        "files": rows,
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[scan-pe-retired-markers] stage={args.stage} scanned={len(rows)} failed={len(failed)} status={report['status']}")
    for r in failed:
        print(f"  [REJECTED] {r['path']} ({r['bytes']} B, sha256={r['sha256'][:16]}...) markers={','.join(r['markers'])}")
    return 0 if passed else 1

if __name__ == "__main__":
    raise SystemExit(main())
