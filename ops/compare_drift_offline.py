#!/usr/bin/env python3
"""Compare a provided historical inventory with explicit local Git commits, never a live host."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SHA256 = re.compile(r"[0-9a-f]{64}")
OID = re.compile(r"[0-9a-f]{40}")
PATH_PATTERN = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_./@+ -]{1,254}")
MAX_BLOB = 64 * 1024 * 1024
MAX_INPUT = 1024 * 1024
PROTECTED_LIVE_PATHS = frozenset({"server/friends/friends.html"})


def unique_fields(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError("duplicate inventory JSON field")
        result[key] = value
    return result


def inventory(rows):
    if not isinstance(rows, list) or not 1 <= len(rows) <= 2000:
        raise ValueError("expected 1 to 2000 inventory rows")
    seen = set()
    result = []
    for row in rows:
        if not isinstance(row, dict) or not set(row) <= {"path", "sha256"}:
            raise ValueError("invalid inventory row")
        name, old = row.get("path"), row.get("sha256")
        if not isinstance(name, str) or not PATH_PATTERN.fullmatch(name):
            raise ValueError("unsupported inventory path")
        p = PurePosixPath(name)
        if p.is_absolute() or p.as_posix() != name or len(p.parts) < 2 or ".." in p.parts or name in seen:
            raise ValueError("ambiguous or duplicate inventory path")
        if old is not None and (not isinstance(old, str) or not SHA256.fullmatch(old)):
            raise ValueError("expected lower-case SHA-256 or no historical digest")
        seen.add(name)
        result.append((name, old))
    return result


def git(root, *args):
    return subprocess.check_output(
        ["git", "--no-replace-objects", "--no-lazy-fetch", "--literal-pathspecs", "-C", str(root), *args],
        timeout=20,
    )


def compare(root, revisions, rows):
    paths = inventory(rows)
    for rev in revisions:
        if not OID.fullmatch(rev) or git(root, "cat-file", "-t", rev).strip() != b"commit":
            raise ValueError("full local Git commit ID required")
    result = []
    for path, old in paths:
        info = []
        for rev in revisions:
            entry = git(root, "ls-tree", "-z", rev, "--", path)
            sha = mode = None
            if not entry:
                state = "missing"
            else:
                record, name = entry.rstrip(b"\0").split(b"\t", 1)
                if name != path.encode():
                    raise ValueError("tree returned an unexpected path")
                mode, kind, oid = record.decode("ascii").split()
                if (mode, kind) not in {("100644", "blob"), ("100755", "blob")}:
                    state = "non_regular"
                elif int(git(root, "cat-file", "-s", oid)) > MAX_BLOB:
                    state = "oversize"
                else:
                    sha = hashlib.sha256(git(root, "cat-file", "blob", oid)).hexdigest()
                    state = "regular_blob"
            info.append({"commit":rev, "state":state, "sha256":sha, "git_mode":mode,
                         "history_match": ("match" if old == sha else "different") if old and sha else "unknown"})
        action = "hold_protected_live_path" if path in PROTECTED_LIVE_PATHS else "hold_no_current_provenance"
        result.append({"path":path, "historical_sha256":old, "comparisons":info,
                       "action":action})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--revision", required=True, action="append", help="Full local commit ID, repeat to compare.")
    parser.add_argument("--expected-rows", type=int, help="Refuse partial snapshots when the audit count is known.")
    parser.add_argument("--inventory-sha256", help="Digest supplied independently with the inventory; include it in the report.")
    args = parser.parse_args()
    if args.inventory_sha256 is not None and not SHA256.fullmatch(args.inventory_sha256):
        parser.error("inventory digest must be 64 lowercase hex characters")
    if args.expected_rows is not None and not 1 <= args.expected_rows <= 2000:
        parser.error("expected row count must be 1 to 2000")
    if not 1 <= len(set(args.revision)) == len(args.revision) <= 4:
        parser.error("supply one to four distinct revisions")
    try:
        with args.snapshot.open("rb") as source:
            data = source.read(MAX_INPUT + 1)
        if len(data) > MAX_INPUT:
            raise ValueError("snapshot exceeds size limit")
        digest = hashlib.sha256(data).hexdigest() if args.inventory_sha256 is not None else None
        if digest is not None and digest != args.inventory_sha256:
            raise ValueError("inventory SHA-256 differs from the supplied digest")
        try:
            rows = json.loads(data, object_pairs_hook=unique_fields)
        except RecursionError as exc:
            raise ValueError("inventory JSON nested too deeply") from exc
        if args.expected_rows is not None and isinstance(rows, list) and len(rows) != args.expected_rows:
            raise ValueError(f"expected {args.expected_rows} inventory rows, got {len(rows)}")
        report = compare(ROOT, args.revision, rows)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        parser.exit(1, f"offline inventory comparison stopped: {exc}\n")
    if digest is not None:
        report = {"classification":"offline-comparison-only", "inventory_sha256":digest,
                  "row_count":len(report), "rows":report}
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
