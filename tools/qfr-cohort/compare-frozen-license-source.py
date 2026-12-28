#!/usr/bin/env python3
"""Compare known frozen source bytes to a local committed file; no runtime approval."""
import argparse
import difflib
import hashlib
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[2]
SOURCE = "server/ext/license-core.js"
REFERENCE = {
    "commit": "52633454c9e09fa5141311cab86468a7274a172e",
    "git_blob": "580808b5d1badb876ce92e31fa1dfaa87f9b53bf",
    "sha256": "fa94352c04207e7b806812460bb62bec1b8a2378708f57ed9119db00debf0322",
}
READS = ("activeKeys", "effectiveExpiry", "activeBansFor", "proState")
LIMIT = 4 * 1024 * 1024


def git(*args, input_bytes=None):
    return subprocess.check_output(
        ["git", "--no-replace-objects", "--no-lazy-fetch", "-C", str(ROOT), *args],
        timeout=12, input=input_bytes,
    )


def compare(original, candidate):
    with original.open("rb") as stream:
        reference = stream.read(LIMIT + 1)
    if len(reference) > LIMIT or hashlib.sha256(reference).hexdigest() != REFERENCE["sha256"]:
        raise ValueError("frozen source SHA-256 did not match")
    if git("hash-object", "--stdin", input_bytes=reference).decode().splitlines() != [REFERENCE["git_blob"]]:
        raise ValueError("frozen source Git blob did not match")
    if not re.fullmatch(r"[a-f0-9]{40}", candidate) or git("cat-file", "-t", candidate).strip() != b"commit":
        raise ValueError("full local comparison commit required")
    spec = f"{candidate}:{SOURCE}"
    if int(git("cat-file", "-s", spec)) > LIMIT:
        raise ValueError("candidate source exceeds the comparison limit")
    current = git("cat-file", "blob", spec)
    functions = {}
    for name in READS:
        expression = rb"^  function "+name.encode()+rb"\([^\n]*\n.*?^  }"
        before = re.findall(expression, reference, re.M | re.S)
        after = re.findall(expression, current, re.M | re.S)
        if len(before) != 1 or len(after) != 1:
            raise ValueError(f"could not identify one body for {name}")
        functions[name] = {"same_bytes": before[0] == after[0]}
    diff = list(difflib.unified_diff(reference.decode().splitlines(), current.decode().splitlines()))
    return {"source":SOURCE, "reference":REFERENCE, "candidate_commit":candidate,
            "candidate_sha256":hashlib.sha256(current).hexdigest(),
            "exact_source_match":current == reference,
            "diff_hunks":sum(line.startswith("@@ ") for line in diff),
            "read_only_function_bodies":functions, "formal_authority_verified":False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("frozen_local_file", type=Path)
    parser.add_argument("--commit", required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(compare(args.frozen_local_file,args.commit),indent=2))
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        parser.exit(1,f"frozen source comparison refused: {exc}\n")


if __name__ == "__main__":
    main()
