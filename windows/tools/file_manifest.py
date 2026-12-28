#!/usr/bin/env python3
"""file-manifest.txt generator and bad-line repair.

Line rule matches lea_parse_manifest_line: 64 lowercase hex, whitespace,
then a relative path using '/' with no '..' segment, no drive, no absolute
root. Blank lines are skipped. Anything else is a bad line.

Usage:
  python3 windows/tools/file_manifest.py --payload DIR --out FILE
  python3 windows/tools/file_manifest.py --repair IN --out OUT
"""
import argparse
import hashlib
import re
import sys
from pathlib import Path

HEX64 = re.compile(r"^[0-9a-f]{64}$")


def path_ok(rel: str) -> bool:
    if not rel or rel[0] in "/\\":
        return False
    if len(rel) >= 2 and rel[1] == ":" and rel[0].isalpha():
        return False
    parts = re.split(r"[/\\]", rel)
    return ".." not in parts and all(parts)


def parse_line(line: str):
    raw = line.strip().lstrip("\ufeff")
    if not raw or raw.startswith("#"):
        return None
    # certutil / "SHA256  path" / quoted path / backslash path
    raw = raw.replace("\\", "/")
    if raw.upper().startswith("SHA256"):
        raw = raw.split(None, 1)[-1]
    m = re.match(r"^([0-9a-fA-F]{64})\s+\*?(.*)$", raw)
    if not m:
        return False
    digest = m.group(1).lower()
    rel = m.group(2).strip().strip('"').strip("'")
    if not HEX64.match(digest) or not path_ok(rel):
        return False
    return digest, rel.replace("\\", "/")


def render(entries) -> str:
    lines = [f"{h}  {rel}\n" for rel, h in sorted(entries)]
    return "".join(lines)


def from_payload(payload: Path):
    entries = []
    for p in payload.rglob("*"):
        if not p.is_file():
            continue
        rel = p.relative_to(payload).as_posix()
        if rel == "file-manifest.txt":
            continue
        if not path_ok(rel):
            raise SystemExit(f"unsafe path in payload: {rel}")
        h = hashlib.sha256(p.read_bytes()).hexdigest()
        entries.append((rel, h))
    return entries


def repair_text(text: str):
    good = []
    bad = 0
    for line in text.splitlines():
        parsed = parse_line(line)
        if parsed is None:
            continue
        if parsed is False:
            bad += 1
            continue
        good.append(parsed)
    # unique by path, last wins
    uniq = {}
    for digest, rel in good:
        uniq[rel] = digest
    entries = [(rel, uniq[rel]) for rel in uniq]
    return entries, bad


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--payload")
    ap.add_argument("--repair")
    ap.add_argument("--out")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    if args.payload:
        entries = from_payload(Path(args.payload))
        bad = 0
    elif args.repair:
        entries, bad = repair_text(Path(args.repair).read_text(encoding="utf-8", errors="replace"))
    else:
        print("need --payload or --repair", file=sys.stderr)
        return 2
    body = render(entries)
    # reparse written form: zero bad lines
    again, bad2 = repair_text(body)
    if bad2 or len(again) != len(entries):
        print(f"FATAL: generator emitted bad lines ({bad2})", file=sys.stderr)
        return 1
    if args.check and not args.out:
        print(f"ok files={len(entries)} repaired_bad={bad}")
        return 0
    if not args.out:
        sys.stdout.write(body)
        return 0
    Path(args.out).write_text(body, encoding="utf-8")
    print(f"ok files={len(entries)} repaired_bad={bad} out={args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
