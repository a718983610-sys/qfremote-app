#!/usr/bin/env python3
"""Compare a previously captured JSON path inventory with immutable git blobs.

No network, working-tree reads, mutation, rename guesses or automatic recovery.
These comparisons cannot authenticate a deployment or the inventory's author.
"""
import argparse
import csv
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args])


def revision(value):
    if not re.fullmatch(r"[a-f0-9]{40}", value):
        raise ValueError("a full revision is required")
    if git("cat-file", "-t", value).strip() != b"commit":
        raise ValueError("expected commit")
    return value


def inventory(rows):
    if not isinstance(rows, list):
        raise ValueError("expected JSON array")
    seen = set()
    for row in rows:
        name = row["path"]
        path = PurePosixPath(name)
        if (str(path) != name or path.is_absolute() or len(path.parts) < 2
                or '..' in path.parts or name in seen or not re.fullmatch(r"[a-zA-Z0-9_][A-Za-z0-9_./@+ -]+", name)):
            raise ValueError("ambiguous or invalid path")
        seen.add(name)
        digest = row.get("sha256")
        if digest is not None and not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("invalid digest")
        yield name, digest


def digest(commit, path):
    entry = git("ls-tree", "-z", commit, "--", path)
    if not entry.startswith((b"100644 blob ", b"100755 blob ")):
        return ""
    return hashlib.sha256(git("cat-file", "blob", commit + ":" + path)).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    for name in ("base", "candidate", "comparison"):
        parser.add_argument("--" + name, required=True, type=revision)
    args = parser.parse_args()
    rows = list(inventory(json.loads(args.snapshot.read_text(encoding="utf-8"))))
    writer = csv.writer(sys.stdout)
    writer.writerow(["path", "historical_sha256", args.base, args.candidate, args.comparison,
                     "base_equals_history", "candidate_equals_history", "action"])
    for path, old in rows:
        values = [digest(c, path) for c in (args.base, args.candidate, args.comparison)]
        matches = ["unknown" if not old or not v else "yes" if v == old else "no" for v in values[:2]]
        writer.writerow([path, old, *values, *matches, "hold: no current provenance"])


if __name__ == "__main__":
    main()
