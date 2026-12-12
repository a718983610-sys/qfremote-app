#!/usr/bin/env python3
"""Read-only QFRemote NSIS package profile inspection (Python standard library).

The candidate and its DLLs are data, never programs to execute. The only child
program is a user-trusted 7-Zip executable, with l, x -so, and t operations.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import ntpath
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import subprocess
import tempfile
import time
from datetime import datetime, timedelta, timezone

REGISTRATION = "QFR-300-CODEX-WINPKG-CHECK-20261212-001"
PASS, FAIL, NOT_VERIFIED = "PASS", "FAIL", "NOT_VERIFIED"
EXIT_CODES = {PASS: 0, FAIL: 1, NOT_VERIFIED: 2}
NSIS_MAGIC = b"\xef\xbe\xad\xdeNullsoftInst"
EXPECTED_NSIS7Z_BYTES = 543232
EXPECTED_DICTIONARY_BYTES = 1 << 20
MAX_LISTING_BYTES = 8 << 20
PROFILE = {
    "installer_target": "amd64-unicode",
    "pe_machine": "0x8664",
    "pe_optional_magic": "0x020b",
    "plugins": "AMD64 DLLs associated with a Unicode NSIS target",
    "nsis7z_bytes": EXPECTED_NSIS7Z_BYTES,
    "app_archive": "app.7z",
    "solid": False,
    "filter": "BCJ",
    "compression": "LZMA2",
    "dictionary_bytes": EXPECTED_DICTIONARY_BYTES,
}


class InspectionError(Exception):
    """Evidence could not be acquired; never a successful skipped check."""


def overall(checks):
    statuses = {row["status"] for row in checks}
    if FAIL in statuses:
        return FAIL
    if not checks or NOT_VERIFIED in statuses:
        return NOT_VERIFIED
    return PASS


def add_check(report, ident, name, expected, observed, status, *evidence):
    assert status in EXIT_CODES
    report["checks"].append({
        "id": ident, "name": name, "expected": expected,
        "observed": observed, "status": status,
        "evidence": [str(item) for item in evidence],
    })


def file_digest(path):
    digest = hashlib.sha256()
    with open(path, "rb") as source:
        for chunk in iter(lambda: source.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_pe(path):
    """Validate COFF/optional headers and section bounds, not just an MZ string."""
    size = Path(path).stat().st_size
    with open(path, "rb") as source:
        dos = source.read(64)
        if len(dos) != 64 or dos[:2] != b"MZ":
            raise ValueError("not a DOS/PE image (MZ header missing)")
        offset = struct.unpack_from("<I", dos, 60)[0]
        if offset < 64 or offset + 24 > size:
            raise ValueError("PE offset outside the file")
        source.seek(offset)
        header = source.read(24)
        if header[:4] != b"PE\0\0":
            raise ValueError("PE signature missing")
        machine, sections, _, _, _, opt_size, flags = struct.unpack("<HHIIIHH", header[4:])
        if not 1 <= sections <= 96 or opt_size < 64:
            raise ValueError("invalid COFF section count or optional header")
        section_offset = offset + 24 + opt_size
        if section_offset + sections * 40 > size:
            raise ValueError("truncated optional header/section table")
        optional = source.read(opt_size)
        magic = struct.unpack_from("<H", optional)[0]
        if magic not in (0x10B, 0x20B):
            raise ValueError("unknown PE optional header magic")
        minimum = 112 if magic == 0x20B else 96
        if opt_size < minimum:
            raise ValueError("truncated PE32/PE32+ optional header")
        headers_size = struct.unpack_from("<I", optional, 60)[0]
        if headers_size < section_offset + sections * 40 or headers_size > size:
            raise ValueError("invalid PE SizeOfHeaders")
        overlay = headers_size
        source.seek(section_offset)
        for _ in range(sections):
            section = source.read(40)
            raw_size, raw_start = struct.unpack_from("<II", section, 16)
            if raw_size and (raw_start < headers_size or raw_start + raw_size > size):
                raise ValueError("PE section raw data outside the file")
            if raw_size:
                overlay = max(overlay, raw_start + raw_size)
    names = {0x8664: "AMD64", 0x14C: "I386/x86", 0xAA64: "ARM64"}
    return {"machine": f"0x{machine:04x}", "architecture": names.get(machine, "OTHER"),
            "optional_magic": f"0x{magic:04x}", "pe_offset": offset,
            "is_dll": bool(flags & 0x2000), "sections": sections,
            "overlay_offset": overlay}


def nsis_header(path, overlay_offset):
    """Look for a bounded NSIS firstheader in the PE overlay, not source strings."""
    size = Path(path).stat().st_size
    overlap = b""
    position = overlay_offset
    with open(path, "rb") as source:
        source.seek(position)
        while True:
            chunk = source.read(1 << 20)
            if not chunk:
                break
            data = overlap + chunk
            start = position - len(overlap)
            cursor = 0
            while True:
                index = data.find(NSIS_MAGIC, cursor)
                if index < 0:
                    break
                first = start + index - 4
                if first >= overlay_offset and first + 28 <= size:
                    old_position = source.tell()
                    source.seek(first)
                    header = source.read(28)
                    source.seek(old_position)
                    flags = struct.unpack_from("<I", header)[0]
                    header_length, following_length = struct.unpack_from("<II", header, 20)
                    if (0 < header_length <= 64 << 20 and following_length >= 28
                            and first + following_length <= size):
                        return {"offset": first, "flags": flags,
                                "header_length": header_length,
                                "following_length": following_length,
                                "signature": "DEADBEEF + NullsoftInst"}
                cursor = index + 1
            overlap = data[-31:]
            position += len(chunk)
    raise ValueError("no bounded NSIS firstheader found in PE overlay")


def parse_slt(text):
    """Parse 7-Zip technical listing, keeping archive and member records separate."""
    lines = text.replace("\r\n", "\n").splitlines()
    try:
        split = lines.index("----------")
    except ValueError as exc:
        raise InspectionError("7-Zip listing has no technical member separator") from exc

    def fields(block):
        result = {}
        for line in block:
            if " = " not in line:
                continue
            key, value = line.split(" = ", 1)
            if key in result:
                raise InspectionError("duplicate technical listing field: " + key)
            result[key] = value
        return result

    root = fields(lines[:split])
    if "Type" not in root:
        raise InspectionError("7-Zip did not identify archive Type")
    entries, block = [], []
    for line in lines[split + 1:] + [""]:
        if not line:
            item = fields(block)
            block = []
            if item:
                if "Path" not in item:
                    raise InspectionError("member record has no Path")
                entries.append(item)
        else:
            block.append(line)
    return {"archive": root, "entries": entries}


def member_path(value):
    value = value.replace("\\", "/")
    if (not value or any(ord(char) < 32 for char in value)
            or value.startswith("/") or ntpath.splitdrive(value)[0]
            or any(part in ("", ".", "..") or ":" in part for part in value.split("/"))):
        raise ValueError("unsafe/ambiguous archive member path: " + repr(value))
    return value


def is_directory(entry):
    return entry.get("Folder") == "+" or "D" in entry.get("Attributes", "").split(" ")[0]


class SevenZip:
    """Read/list or stream named members; never extract archive-supplied paths."""

    def __init__(self, executable, workspace, timeout, max_extracted_bytes):
        self.executable = executable
        self.workspace = Path(workspace)
        self.timeout = timeout
        self.remaining = max_extracted_bytes
        self.counter = 0

    def _run(self, args, output, limit):
        self.counter += 1
        error_path = self.workspace / f"tool-{self.counter}.stderr"
        started = time.monotonic()
        process = None
        try:
            with open(output, "wb") as stdout, open(error_path, "wb") as stderr:
                process = subprocess.Popen(
                    [self.executable, *args], stdin=subprocess.DEVNULL,
                    stdout=stdout, stderr=stderr, shell=False,
                )
                while process.poll() is None:
                    if time.monotonic() - started > self.timeout:
                        raise InspectionError("7-Zip timeout")
                    if (Path(output).stat().st_size > limit
                            or error_path.stat().st_size > MAX_LISTING_BYTES):
                        raise InspectionError("7-Zip output/resource limit exceeded")
                    time.sleep(0.02)
                if Path(output).stat().st_size > limit:
                    raise InspectionError("7-Zip output/resource limit exceeded")
                if error_path.stat().st_size > MAX_LISTING_BYTES:
                    raise InspectionError("7-Zip diagnostic resource limit exceeded")
                return process.returncode, error_path.read_text(encoding="utf-8", errors="replace")[:2000]
        except OSError as exc:
            raise InspectionError("cannot run trusted 7-Zip: " + str(exc)) from exc
        finally:
            if process is not None and process.poll() is None:
                process.kill()
                process.wait()

    def listing(self, archive):
        target = self.workspace / f"listing-{self.counter}.txt"
        code, error = self._run(
            ["l", "-slt", "-sccUTF-8", "-bd", "--", str(archive)],
            target, MAX_LISTING_BYTES,
        )
        if code != 0:
            raise InspectionError(f"7-Zip l exit={code}; {error or 'see unsupported/corrupt input'}")
        try:
            return parse_slt(target.read_text(encoding="utf-8-sig", errors="strict"))
        except UnicodeError as exc:
            raise InspectionError("7-Zip listing is not UTF-8; cannot attest complete inventory") from exc

    def extract(self, archive, entry, destination):
        try:
            expected = int(entry["Size"])
        except (KeyError, ValueError) as exc:
            raise InspectionError("member Size missing or not an integer") from exc
        if expected < 0 or expected > self.remaining:
            raise InspectionError("aggregate extraction limit would be exceeded")
        # -spd disables wildcard expansion; -- prevents option injection.
        # The output filename is generated by us; entry Path is never a disk path.
        code, error = self._run(
            ["x", "-so", "-bd", "-y", "-spd", "-ssc", "--", str(archive), entry["Path"]],
            destination, expected,
        )
        actual = Path(destination).stat().st_size
        self.remaining -= actual
        if code != 0 or actual != expected:
            raise InspectionError(f"member stream incomplete: exit={code}, bytes={actual}, expected={expected}; {error}")
        return Path(destination)

    def test(self, archive):
        target = self.workspace / f"test-{self.counter}.txt"
        code, error = self._run(
            ["t", "-bd", "-sccUTF-8", "--", str(archive)], target, MAX_LISTING_BYTES,
        )
        diagnostic = target.read_text(encoding="utf-8", errors="replace") + error
        if code != 0 and not re.search(r"CRC Failed|Data Error|Headers Error|Unexpected end", diagnostic, re.I):
            raise InspectionError(f"7-Zip t could not verify data: exit={code}")
        return code


def method_properties(value):
    """Exact tokens: BCJ2 must never accidentally pass a substring BCJ test."""
    result = {"raw": value, "filters": [], "methods": [], "dictionaries": [], "unknown": []}
    for token in value.split():
        upper = token.upper()
        if upper in ("BCJ", "BCJ2", "ARM", "ARMT", "ARM64", "PPC", "SPARC", "IA64", "RISCV"):
            result["filters"].append(upper)
            continue
        match = re.fullmatch(r"(LZMA2|LZMA)(?::([0-9]+)([BKMG]?))?", upper)
        if match:
            method, number, unit = match.groups()
            result["methods"].append(method)
            if number is None:
                result["unknown"].append(token + " (dictionary missing)")
            else:
                number = int(number)
                if not unit:
                    if number > 63:
                        result["unknown"].append(token + " (unrecognized dictionary exponent)")
                        continue
                    dictionary = 1 << number
                else:
                    dictionary = number * {"B": 1, "K": 1 << 10, "M": 1 << 20, "G": 1 << 30}[unit]
                result["dictionaries"].append(dictionary)
        else:
            result["unknown"].append(token)
    return result


def inspect_archive_profile(report, backend, path, location):
    prefix = "P05." + location
    try:
        listing = backend.listing(path)
        header = listing["archive"]
        if header.get("Type", "").casefold() != "7z":
            add_check(report, prefix + ".format", "app.7z format", "7z", header.get("Type"), FAIL)
            return
        add_check(report, prefix + ".format", "app.7z format", "7z", "7z", PASS)
        solid = header.get("Solid")
        status = PASS if solid == "-" else FAIL if solid == "+" else NOT_VERIFIED
        add_check(report, prefix + ".solid", "non-solid archive", "Solid = -", solid, status,
                  "archive-level technical property, not a file-name search")
        data_entries = []
        blocks = []
        for entry in listing["entries"]:
            member_path(entry["Path"])
            if is_directory(entry):
                continue
            try:
                size = int(entry["Size"])
            except (KeyError, ValueError) as exc:
                raise InspectionError("payload member Size cannot be determined") from exc
            if size < 0:
                raise InspectionError("negative payload member Size")
            if size:
                data_entries.append(entry)
                blocks.append(entry.get("Block"))
        block_status = (NOT_VERIFIED if not data_entries or any(b in (None, "") for b in blocks)
                        else FAIL if len(blocks) != len(set(blocks)) else PASS)
        add_check(report, prefix + ".blocks", "non-solid data block independence",
                  "nonempty files have distinct Block identifiers",
                  {"nonempty_files": len(data_entries), "blocks": blocks}, block_status)
        chains = [("archive", header.get("Method", ""))]
        chains.extend((entry["Path"], entry.get("Method", "")) for entry in data_entries)
        for index, (name, method) in enumerate(chains):
            props = method_properties(method)
            known = bool(method) and not props["unknown"]
            filter_status = (FAIL if "BCJ2" in props["filters"]
                             else PASS if props["filters"] == ["BCJ"] and known
                             else FAIL if known else NOT_VERIFIED)
            method_status = (PASS if props["methods"] == ["LZMA2"] and known
                             else FAIL if known else NOT_VERIFIED)
            dict_status = (FAIL if any(n != EXPECTED_DICTIONARY_BYTES for n in props["dictionaries"])
                           else PASS if props["dictionaries"] == [EXPECTED_DICTIONARY_BYTES] and known
                           else NOT_VERIFIED)
            base = prefix + f".chain{index}"
            add_check(report, base + ".filter", "BCJ filter: " + name, "BCJ; never BCJ2",
                      props, filter_status, "exact codec tokens, archive and each nonempty member")
            add_check(report, base + ".method", "compression: " + name, "LZMA2 only", props, method_status)
            add_check(report, base + ".dictionary", "dictionary: " + name,
                      EXPECTED_DICTIONARY_BYTES, props, dict_status,
                      "bare 7-Zip dictionary number is a power-of-two exponent")
        code = backend.test(path)
        add_check(report, prefix + ".integrity", "archive integrity (additional evidence)",
                  "7-Zip t exit 0", code, PASS if code == 0 else FAIL,
                  "modern 7-Zip integrity does NOT prove old nsis7z runtime compatibility")
    except ValueError as exc:
        add_check(report, prefix + ".inventory", "payload inventory safety", "unambiguous member names",
                  str(exc), FAIL)
    except InspectionError as exc:
        add_check(report, prefix + ".verification", "app.7z complete verification",
                  "all required compression properties and data readable", str(exc), NOT_VERIFIED)


class PackageInspector:
    def __init__(self, report, backend, workspace):
        self.report = report
        self.backend = backend
        self.workspace = Path(workspace)
        self.plugins = []
        self.payloads = []
        self.complete = True
        self.serial = 0

    def new_path(self, suffix):
        self.serial += 1
        return self.workspace / f"member-{self.serial}{suffix}"

    def inspect_layer(self, path, location="layer0", depth=0):
        report = self.report
        try:
            pe = read_pe(path)
            pe_ok = pe["machine"] == "0x8664" and pe["optional_magic"] == "0x020b" and not pe["is_dll"]
            add_check(report, "P02." + location, "installer PE architecture: " + location,
                      "AMD64 PE32+ executable", pe, PASS if pe_ok else FAIL)
        except (OSError, ValueError) as exc:
            add_check(report, "P02." + location, "installer PE architecture: " + location,
                      "AMD64 PE32+ executable", str(exc), FAIL)
            self.complete = False
            return
        try:
            marker = nsis_header(path, pe["overlay_offset"])
        except (OSError, ValueError) as exc:
            add_check(report, "P03." + location, "NSIS amd64-unicode evidence: " + location,
                      "NSIS firstheader + Unicode subtype + AMD64 PE32+", str(exc), FAIL)
            self.complete = False
            return
        if self.backend is None:
            add_check(report, "P03." + location, "NSIS amd64-unicode evidence: " + location,
                      "NSIS firstheader + Unicode subtype + AMD64 PE32+", {"pe": pe, "nsis": marker},
                      NOT_VERIFIED, "trusted 7-Zip unavailable; Unicode subtype and members not verified")
            self.complete = False
            return
        try:
            listing = self.backend.listing(path)
            header = listing["archive"]
            archive_type = header.get("Type", "")
            subtype = header.get("SubType", "")
            # 7-Zip 23.01 reports amd64-unicode as "NSIS-3 Unicode 64-bit";
            # accept the explicit 64-bit suffix (AMD64 PE is checked separately).
            unicode_ok = bool(re.fullmatch(r"NSIS(?:-[0-9.]+)? Unicode(?: 64-bit)?", subtype, re.I))
            if archive_type.casefold() != "nsis":
                nsis_status = FAIL
            elif not pe_ok:
                nsis_status = FAIL
            elif unicode_ok:
                nsis_status = PASS
            elif re.search(r"ANSI|ASCII|non.?unicode", subtype, re.I):
                nsis_status = FAIL
            else:
                nsis_status = NOT_VERIFIED
            add_check(report, "P03." + location, "NSIS amd64-unicode evidence: " + location,
                      "NSIS firstheader + Unicode subtype + AMD64 PE32+",
                      {"pe": pe, "nsis": marker, "Type": archive_type, "SubType": subtype}, nsis_status,
                      "product features only; makensis build-machine version is not a substitute")
            if archive_type.casefold() != "nsis":
                self.complete = False
                return
            paths = set()
            files = []
            for entry in listing["entries"]:
                normalized = member_path(entry["Path"])
                if normalized.casefold() in paths:
                    raise ValueError("duplicate Windows member path: " + normalized)
                paths.add(normalized.casefold())
                if entry.get("Symbolic Link") or entry.get("Hard Link"):
                    raise ValueError("archive link members are not supported")
                if not is_directory(entry):
                    files.append((entry, normalized))
            dlls = [(entry, name) for entry, name in files if name.casefold().endswith(".dll")]
            add_check(report, "P04.inventory." + location, "embedded DLL/plugin inventory: " + location,
                      "complete unambiguous NSIS DLL inventory",
                      {"all_members": len(files), "dll_members": [name for _, name in dlls]}, PASS,
                      "all exposed DLLs are checked, including DLLs outside $PLUGINSDIR")
            for index, (entry, name) in enumerate(dlls):
                item = {"layer": location, "path": name, "status": NOT_VERIFIED}
                self.plugins.append(item)
                try:
                    local = self.backend.extract(path, entry, self.new_path(".dll"))
                    item.update(bytes=local.stat().st_size, sha256=file_digest(local))
                    dll_pe = read_pe(local)
                    item["pe"] = dll_pe
                    good = (dll_pe["machine"] == "0x8664" and dll_pe["optional_magic"] == "0x020b"
                            and dll_pe["is_dll"])
                    item["status"] = PASS if good else FAIL
                    add_check(report, f"P04.{location}.dll{index}", "plugin architecture: " + name,
                              "AMD64 PE32+ DLL", item.copy(), item["status"],
                              "read PE headers of streamed DLL; never load or execute plugin")
                    if name.rsplit("/", 1)[-1].casefold() == "nsis7z.dll":
                        size_ok = item["bytes"] == EXPECTED_NSIS7Z_BYTES
                        add_check(report, f"P04.{location}.nsis7z{index}", "nsis7z.dll exact byte count",
                                  EXPECTED_NSIS7Z_BYTES, item["bytes"], PASS if size_ok else FAIL,
                                  "actual streamed bytes; SHA-256=" + item["sha256"])
                except (OSError, ValueError) as exc:
                    item["status"] = FAIL
                    add_check(report, f"P04.{location}.dll{index}", "plugin architecture: " + name,
                              "valid AMD64 PE32+ DLL", str(exc), FAIL)
                except InspectionError as exc:
                    self.complete = False
                    add_check(report, f"P04.{location}.dll{index}", "plugin extraction: " + name,
                              "complete read-only member stream", str(exc), NOT_VERIFIED)
            for index, (entry, name) in enumerate(files):
                basename = name.rsplit("/", 1)[-1].casefold()
                if basename == "app.7z":
                    self.payloads.append({"layer": location, "path": name, "status": NOT_VERIFIED})
                    item = self.payloads[-1]
                    try:
                        local = self.backend.extract(path, entry, self.new_path(".7z"))
                        item.update(bytes=local.stat().st_size, sha256=file_digest(local))
                        before = len(report["checks"])
                        inspect_archive_profile(report, self.backend, local, location + f".payload{index}")
                        item["status"] = overall(report["checks"][before:])
                    except (InspectionError, OSError) as exc:
                        self.complete = False
                        add_check(report, "P05." + location + ".extract", "app.7z member stream",
                                  "complete read-only temporary stream", str(exc), NOT_VERIFIED)
                elif basename == "qfrsetupadmin.exe":
                    if depth >= 2:
                        self.complete = False
                        add_check(report, "P03." + location + ".depth", "nested NSIS depth",
                                  "at most 3 inspected NSIS layers", name, NOT_VERIFIED,
                                  "nesting limit reached; do not silently ignore an inner installer")
                    else:
                        try:
                            local = self.backend.extract(path, entry, self.new_path(".exe"))
                            self.inspect_layer(local, location + ".inner", depth + 1)
                        except (InspectionError, OSError) as exc:
                            self.complete = False
                            add_check(report, "P03." + location + ".inner", "inner installer member stream",
                                      "complete temporary stream and recursive inspection", str(exc), NOT_VERIFIED)
        except ValueError as exc:
            self.complete = False
            add_check(report, "P04.inventory." + location, "installer member inventory",
                      "unambiguous safe member names", str(exc), FAIL)
        except (InspectionError, OSError) as exc:
            self.complete = False
            add_check(report, "P04.inventory." + location, "installer member inventory",
                      "complete read-only NSIS listing", str(exc), NOT_VERIFIED)

    def finish(self):
        nsis7z = [item for item in self.plugins
                  if item["path"].rsplit("/", 1)[-1].casefold() == "nsis7z.dll"]
        add_check(self.report, "P04.nsis7z_present", "nsis7z.dll present in inspected layers",
                  "at least one; each instance AMD64 and exactly 543232 bytes",
                  {"instances": len(nsis7z), "inventory_complete": self.complete},
                  PASS if nsis7z else FAIL if self.complete else NOT_VERIFIED)
        add_check(self.report, "P05.app_present", "app.7z present in inspected layers",
                  "exactly one unambiguous app.7z", {"instances": len(self.payloads), "inventory_complete": self.complete},
                  FAIL if len(self.payloads) > 1 else NOT_VERIFIED if not self.complete
                  else PASS if len(self.payloads) == 1 else FAIL)
        self.report["plugins"] = self.plugins
        self.report["payloads"] = self.payloads


def inspect_package(candidate, *, seven_zip=None, timeout=120.0,
                    max_extracted_bytes=1 << 30, backend_factory=SevenZip):
    """Return structured evidence. backend_factory is an internal unit-test seam."""
    candidate = Path(candidate).absolute()
    report = {"schema_version": 1, "registration": REGISTRATION,
              "checked_at_bjt": datetime.now(timezone(timedelta(hours=8))).isoformat(),
              "candidate": str(candidate), "profile": PROFILE.copy(),
              "checks": [], "plugins": [], "payloads": [],
              "scope": "static artifact profile only; real-machine installation/UAC/rollback remain manual"}
    try:
        initial = candidate.stat()
        if not stat.S_ISREG(initial.st_mode):
            raise ValueError("candidate must be a regular file")
        before_hash = file_digest(candidate)
        add_check(report, "P01.input", "candidate file identity", "readable regular file; bytes and SHA-256",
                  {"bytes": initial.st_size, "sha256": before_hash}, PASS,
                  "candidate opened read-only; no installer/DLL execution")
    except (OSError, ValueError) as exc:
        add_check(report, "P01.input", "candidate file identity", "readable regular file", str(exc), FAIL)
        for ident, name in [("P02", "PE architecture"), ("P03", "NSIS Unicode target"),
                            ("P04", "embedded plugins"), ("P05", "app.7z compression")]:
            add_check(report, ident, name, "required evidence", "input unavailable", NOT_VERIFIED)
        return finalize(report)
    executable = seven_zip
    if executable is None:
        executable = shutil.which("7zz") or shutil.which("7z")
    elif backend_factory is SevenZip:
        executable = shutil.which(str(executable))
    report["seven_zip"] = str(executable) if executable else None
    try:
        with tempfile.TemporaryDirectory(prefix="qfr-win-package-check-") as directory:
            workspace = Path(directory)
            # One stable copy for all external reads; never extract into the source folder.
            snapshot = workspace / "candidate.exe"
            if initial.st_size > max_extracted_bytes:
                raise InspectionError("candidate exceeds temporary snapshot byte limit; increase --max-extracted-bytes explicitly")
            with open(candidate, "rb") as source, open(snapshot, "xb") as target:
                shutil.copyfileobj(source, target, 1 << 20)
            if file_digest(snapshot) != before_hash:
                raise InspectionError("candidate changed while taking read-only snapshot")
            backend = backend_factory(executable, workspace, timeout, max_extracted_bytes) if executable else None
            inspector = PackageInspector(report, backend, workspace)
            inspector.inspect_layer(snapshot)
            inspector.finish()
    except (InspectionError, OSError) as exc:
        add_check(report, "P03.acquisition", "complete artifact evidence", "all required evidence acquired",
                  str(exc), NOT_VERIFIED)
        for ident, name in [("P02", "PE architecture"), ("P03", "NSIS Unicode target"),
                            ("P04", "embedded plugins"), ("P05", "app.7z compression")]:
            if not any(row["id"].startswith(ident + ".") for row in report["checks"]):
                add_check(report, ident, name, "required evidence", "acquisition interrupted", NOT_VERIFIED)
    for ident, name in [("P02", "PE architecture"), ("P03", "NSIS Unicode target"),
                        ("P04", "embedded plugins"), ("P05", "app.7z compression")]:
        if not any(row["id"] == ident or row["id"].startswith(ident + ".") for row in report["checks"]):
            add_check(report, ident, name, "required evidence", "prerequisite unavailable", NOT_VERIFIED)
    try:
        final_stat = candidate.stat()
        unchanged = (initial.st_dev, initial.st_ino, initial.st_size, initial.st_mtime_ns) == (
            final_stat.st_dev, final_stat.st_ino, final_stat.st_size, final_stat.st_mtime_ns)
        unchanged = unchanged and file_digest(candidate) == before_hash
        add_check(report, "P01.unchanged", "source unchanged during inspection",
                  "same identity, size, mtime and SHA-256", unchanged, PASS if unchanged else FAIL)
    except OSError as exc:
        add_check(report, "P01.unchanged", "source unchanged during inspection", "readable original source",
                  str(exc), NOT_VERIFIED)
    return finalize(report)


def finalize(report):
    report["overall"] = overall(report["checks"])
    report["exit_code"] = EXIT_CODES[report["overall"]]
    report["counts"] = {status: sum(row["status"] == status for row in report["checks"])
                        for status in (PASS, FAIL, NOT_VERIFIED)}
    report["summary"] = {
        "id": "P06", "name": "overall profile conclusion",
        "expected": "every required check PASS",
        "observed": report["counts"].copy(), "status": report["overall"],
        "evidence": ["FAIL takes precedence; unknown without FAIL is NOT_VERIFIED; PASS requires all PASS"],
    }
    return report


def render_text(report):
    lines = ["QFRemote Windows package profile inspection", "Registration: " + REGISTRATION,
             "Candidate: " + json.dumps(report["candidate"], ensure_ascii=False),
             "P06 Overall: " + report["overall"] + f" (exit {report['exit_code']})",
             "  Expected: every required check PASS",
             "  Observed: " + json.dumps(report["counts"]),
             "  Evidence: FAIL precedes NOT_VERIFIED; no unknown check may become PASS", ""]
    for row in report["checks"]:
        lines.extend([f"[{row['status']}] {row['id']}: {row['name']}",
                      "  Expected: " + json.dumps(row["expected"], ensure_ascii=False),
                      "  Observed: " + json.dumps(row["observed"], ensure_ascii=False)])
        lines.extend("  Evidence: " + json.dumps(item, ensure_ascii=False) for item in row["evidence"])
    lines.extend(["", "Embedded plugins:", json.dumps(report["plugins"], ensure_ascii=False, indent=2),
                  "", "Payloads:", json.dumps(report["payloads"], ensure_ascii=False, indent=2),
                  "", "Manual gates: real-machine install, cross-account UAC and rollback.",
                  "A profile mismatch must not be released. Script PASS does not replace manual gates."])
    return "\n".join(lines) + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path, help="candidate NSIS installer; never executed")
    parser.add_argument("--json", action="store_true", help="machine-readable evidence instead of text")
    parser.add_argument("--out", type=Path, help="write the same report to a NEW file (no overwrite)")
    parser.add_argument("--seven-zip", help="trusted 7zz/7z executable; otherwise discover on PATH")
    parser.add_argument("--timeout", type=float, default=120.0, help="seconds per 7-Zip call (default 120)")
    parser.add_argument("--max-extracted-bytes", type=int, default=1 << 30,
                        help="snapshot limit and aggregate streamed-member limit (default 1073741824)")
    args = parser.parse_args(argv)
    if not 0 < args.timeout <= 3600 or args.max_extracted_bytes <= 0:
        parser.error("timeout must be 0 < seconds <= 3600 and byte limit must be positive")
    if args.out and (args.out.exists() or args.out.is_symlink()):
        parser.error("--out must name a new file; existing paths/symlinks are never overwritten")
    report = inspect_package(args.candidate, seven_zip=args.seven_zip, timeout=args.timeout,
                             max_extracted_bytes=args.max_extracted_bytes)
    render = (lambda value: json.dumps(value, ensure_ascii=False, indent=2) + "\n") if args.json else render_text
    if args.out:
        try:
            # Exclusive create prevents a race from turning the report into a candidate overwrite.
            with open(args.out, "x", encoding="utf-8", newline="\n") as target:
                target.write(render(report))
        except OSError as exc:
            add_check(report, "OUTPUT", "report output", "new writable report path", str(exc), NOT_VERIFIED)
            finalize(report)
    print(render(report), end="")
    return report["exit_code"]


if __name__ == "__main__":
    raise SystemExit(main())
