#!/usr/bin/env python3
"""Check Windows candidate companion inputs before the packaging job."""
from hashlib import file_digest
import argparse
import re
import json
from pathlib import Path
import stat

from check_qfcore_companions import scan
from read_qfcore_companion_pe import read_x64_executable

ROOT = Path(__file__).resolve().parents[2]
INPUTS = (
    "windows/lea/QFRLEA.exe",
    "windows/privacy-lock/app/QFLockService.exe",
    "windows/privacy-lock/app/qf-lockctl.exe",
)

def inspect(root):
    report = []
    for name in INPUTS:
        source = root / name
        row = {"path": name}
        try:
            st = source.lstat()
            if not stat.S_ISREG(st.st_mode) or source.resolve() != source:
                raise ValueError("expected a plain local source file")
            if not 2 <= st.st_size <= 64 << 20:
                raise ValueError("unexpected companion size")
            with source.open("rb") as reader:
                row["architecture"] = read_x64_executable(reader, st.st_size)
                reader.seek(0)
                digest = file_digest(reader, "sha256").hexdigest()
            marks = scan(source, name)
            row.update(bytes=st.st_size, sha256=digest, markers=marks,
                       status="REJECTED_RETIRED_MARKERS" if marks else "NO_KNOWN_MARKERS")
        except (OSError, ValueError) as exc:
            row.update(status="UNAVAILABLE_OR_INVALID", reason=str(exc))
        report.append(row)
    return report

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision")
    args = parser.parse_args()
    if args.revision is not None and not re.fullmatch(r"[0-9a-f]{40}", args.revision):
        parser.error("full checkout revision required")
    rows = inspect(ROOT)
    passed = all(r["status"] == "NO_KNOWN_MARKERS" for r in rows)
    print(json.dumps({"status": "PREBUILD_OK" if passed else "BLOCKED_PREBUILD",
                      "scope": "x64 PE input inventory/known markers only; no installer or release approval",
                      "companions": rows, "revision": args.revision}, ensure_ascii=False, indent=2))
    return 0 if passed else 1

if __name__ == "__main__":
    raise SystemExit(main())
