#!/usr/bin/env python3
"""Reject retired transport traces in embedded Windows companion files, read-only."""
import argparse
import json
from pathlib import Path
import shutil
import sys
import tempfile

from check_win_package import SevenZip, InspectionError, file_digest, is_directory, member_path
from read_qfcore_companion_pe import read_x64_executable
from bind_qfcore_companion_inputs import MEMBERS, load_expected, verify_extracted

MARKERS = ("meshcentral", "meshagent", "meshcmd", "meshinstall", "qf-agent-heal",
           "agent-heal", "/console-engine", "control.ashx", "x-qf-login-result", "qf-login")
NEED = set(MEMBERS.values())
ENCODED = {m: tuple(m.encode(c) for c in ("ascii", "utf-16le", "utf-16be")) for m in MARKERS}


def nsis_files(backend, path):
    listing = backend.listing(path)
    if listing["archive"].get("Type", "").casefold() != "nsis":
        raise ValueError("expected NSIS layer")
    files = {}
    for entry in listing["entries"]:
        name = member_path(entry["Path"])
        key = name.casefold()
        if key in files or entry.get("Symbolic Link") or entry.get("Hard Link"):
            raise ValueError("duplicate or link member")
        files[key] = (name, entry)
    return {k: v for k, v in files.items() if not is_directory(v[1])}


def scan(path, name):
    found = {m for m in MARKERS if m in name.casefold()}
    overlap = b""
    with path.open("rb") as source:
        while chunk := source.read(1 << 20):
            window = overlap + chunk.lower()
            found.update(m for m, tokens in ENCODED.items() if any(t in window for t in tokens))
            overlap = window[-64:]
    return sorted(found)


def inspect(candidate, executable, expected):
    before = file_digest(candidate)
    with tempfile.TemporaryDirectory(prefix="qfr-companions-") as work:
        work = Path(work)
        backend = SevenZip(executable, work, 90, 512 << 20)
        outer = nsis_files(backend, candidate)
        key = "$pluginsdir/qfrsetupadmin.exe"
        if key not in outer or sum(k.rsplit("/", 1)[-1] == "qfrsetupadmin.exe" for k in outer) != 1:
            raise ValueError("expected one inner installer")
        inner = backend.extract(candidate, outer[key][1], work / "inner.exe")
        entries = nsis_files(backend, inner)
        companions = {k: v for k, v in entries.items() if k.startswith(("lock/", "lea/"))}
        if not NEED <= companions.keys():
            raise ValueError("required privacy-lock or LEA binaries missing")
        unexpected = set(entries) - set(companions) - {
            "$pluginsdir/system.dll", "$pluginsdir/nsexec.dll", "$pluginsdir/nsis7z.dll",
            "$pluginsdir/app.7z", "uninstall qfremote.exe",
        }
        if unexpected:
            raise ValueError("unclassified inner installer member; review the package inventory")
        hits = []
        verified = []
        for name, entry in companions.values():
            local = backend.extract(inner, entry, work / "companion.bin")
            try:
                if name.casefold() in NEED:
                    with local.open("rb") as reader:
                        read_x64_executable(reader, local.stat().st_size)
                    verified.append(verify_extracted(expected, name.casefold(), local))
                marks = scan(local, name)
                if marks:
                    hits.append({"member": name, "markers": marks})
            finally:
                local.unlink()
    if file_digest(candidate) != before:
        raise ValueError("candidate changed during inspection")
    return {"installer_sha256": before, "companion_members": len(companions), "matches": hits,
            "matched_prebuild": sorted(verified, key=lambda row: row["member"]),
            "scope": "static Lock/LEA markers only; not a Windows execution or upgrade result",
            "status": "REFUSED" if hits else "NO_KNOWN_COMPANION_MARKERS"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--seven-zip")
    parser.add_argument("--input-receipt", required=True, type=Path)
    parser.add_argument("--revision", required=True)
    args = parser.parse_args()
    executable = shutil.which(args.seven_zip) if args.seven_zip else shutil.which("7zz") or shutil.which("7z")
    try:
        if not executable or not args.candidate.is_file():
            raise ValueError("trusted 7-Zip or candidate missing")
        expected = load_expected(args.input_receipt, args.revision)
        result = inspect(args.candidate.resolve(), executable, expected)
    except (InspectionError, OSError, ValueError, KeyError) as exc:
        print(f"INCOMPLETE: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return int(bool(result["matches"]))


if __name__ == "__main__":
    raise SystemExit(main())
