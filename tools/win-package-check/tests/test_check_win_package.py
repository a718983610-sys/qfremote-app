"""Synthetic decision tests; no historical or executable installer is committed.

SyntheticBackend models the external NSIS reader contract. Its fixture body is
deliberately NOT a runnable/valid NSIS archive. Real 7-Zip codec tests are separate.
"""

import base64
import importlib.util
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

TOOL = Path(__file__).resolve().parents[1] / "check_win_package.py"
SPEC = importlib.util.spec_from_file_location("check_win_package", TOOL)
CHECK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECK)


def pe_bytes(machine=0x8664, *, dll=False, size=1024):
    """Minimal bounded PE headers, not a runnable implementation."""
    data = bytearray(max(size, 1024))
    data[:2] = b"MZ"
    struct.pack_into("<I", data, 60, 128)
    data[128:132] = b"PE\0\0"
    optional_size = 240 if machine == 0x8664 else 224
    flags = 0x0002 | (0x2000 if dll else 0)
    struct.pack_into("<HHIIIHH", data, 132, machine, 1, 0, 0, 0, optional_size, flags)
    struct.pack_into("<H", data, 152, 0x20B if machine == 0x8664 else 0x10B)
    struct.pack_into("<I", data, 152 + 60, 512)
    section = 152 + optional_size
    data[section:section + 8] = b".fixture"
    struct.pack_into("<II", data, section + 16, 512, 512)
    return bytes(data)


def archive_bytes(*, solid="-", method="BCJ LZMA2:20", file_method=None,
                  block="0", encrypted=False, extra_file=None):
    entries = [{"Path": "QFRemote.exe", "Size": "512", "Attributes": "A",
                "Method": method if file_method is None else file_method,
                "Block": block, "Encrypted": "+" if encrypted else "-"}]
    if extra_file:
        entries.append(extra_file)
    doc = {"archive": {"Type": "7z", "Solid": solid, "Method": method}, "entries": entries}
    return b"SYNTHETIC-CODEC-METADATA\n" + json.dumps(doc).encode()


def package_bytes(*, machine=0x8664, subtype="NSIS-3 Unicode", plugin_machine=0x8664,
                  plugin_size=543232, payload=None, extra=None, no_plugin=False):
    members = []
    if not no_plugin:
        members.append(("$PLUGINSDIR/nsis7z.dll", pe_bytes(plugin_machine, dll=True, size=plugin_size)))
    if payload is None:
        payload = archive_bytes()
    if payload is not False:
        members.append(("$PLUGINSDIR/app.7z", payload))
    members.extend(extra or [])
    document = {"test_fixture": True, "subtype": subtype,
                "members": [{"Path": name, "data": base64.b64encode(data).decode()}
                            for name, data in members]}
    body = json.dumps(document).encode()
    header = struct.pack("<I", 0) + CHECK.NSIS_MAGIC + struct.pack("<II", 16, 28 + len(body))
    return pe_bytes(machine) + header + body


class SyntheticBackend:
    """In-process test double, never available through the production CLI."""

    workspaces = []

    def __init__(self, executable, workspace, timeout, max_extracted_bytes):
        self.workspace = Path(workspace)
        self.remaining = max_extracted_bytes
        self.workspaces.append(self.workspace)

    def document(self, path):
        data = Path(path).read_bytes()
        if data.startswith(b"MZ"):
            return json.loads(data[1024 + 28:])
        return json.loads(data.split(b"\n", 1)[1])

    def listing(self, path):
        doc = self.document(path)
        if not doc.get("test_fixture"):
            return doc
        return {"archive": {"Type": "Nsis", "SubType": doc["subtype"]},
                "entries": [{"Path": row["Path"], "Size": str(len(base64.b64decode(row["data"]))),
                             "Attributes": "A"} for row in doc["members"]]}

    def extract(self, archive, entry, destination):
        doc = self.document(archive)
        data = next(base64.b64decode(row["data"]) for row in doc["members"] if row["Path"] == entry["Path"])
        if len(data) > self.remaining:
            raise CHECK.InspectionError("synthetic extraction budget exceeded")
        self.remaining -= len(data)
        Path(destination).write_bytes(data)
        return Path(destination)

    def test(self, archive):
        return 0


class SyntheticPackageTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="qfr-unit-fixtures-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.candidate = self.root / "candidate.exe"

    def inspect(self, data=None, **kwargs):
        self.candidate.write_bytes(package_bytes() if data is None else data)
        initial = self.candidate.read_bytes()
        result = CHECK.inspect_package(self.candidate, seven_zip="synthetic-backend",
                                       backend_factory=SyntheticBackend, **kwargs)
        self.assertEqual(self.candidate.read_bytes(), initial)
        self.assertEqual(result["exit_code"], CHECK.EXIT_CODES[result["overall"]])
        self.assertTrue(all(not path.exists() for path in SyntheticBackend.workspaces))
        return result

    def test_profile_correct_synthetic_contract_is_pass(self):
        result = self.inspect()
        self.assertEqual(result["overall"], CHECK.PASS)
        self.assertEqual(result["plugins"][0]["bytes"], 543232)
        self.assertTrue(all(row["status"] == CHECK.PASS for row in result["checks"]))

    def test_x86_installer_is_fail(self):
        self.assertEqual(self.inspect(package_bytes(machine=0x14C))["overall"], CHECK.FAIL)

    def test_x86_plugin_is_fail_even_with_correct_byte_count(self):
        self.assertEqual(self.inspect(package_bytes(plugin_machine=0x14C))["overall"], CHECK.FAIL)

    def test_any_extra_x86_plugin_is_fail(self):
        data = package_bytes(extra=[("$PLUGINSDIR/UserInfo.dll", pe_bytes(0x14C, dll=True))])
        self.assertEqual(self.inspect(data)["overall"], CHECK.FAIL)

    def test_incorrect_nsis7z_byte_count_is_fail(self):
        self.assertEqual(self.inspect(package_bytes(plugin_size=543231))["overall"], CHECK.FAIL)

    def test_solid_archive_is_fail(self):
        self.assertEqual(self.inspect(package_bytes(payload=archive_bytes(solid="+")))["overall"], CHECK.FAIL)

    def test_bcj2_is_fail_not_a_substring_pass(self):
        result = self.inspect(package_bytes(payload=archive_bytes(method="BCJ2 LZMA2:20")))
        self.assertEqual(result["overall"], CHECK.FAIL)
        self.assertTrue(any(row["id"].endswith(".filter") and row["status"] == CHECK.FAIL
                            for row in result["checks"]))

    def test_256_mib_dictionary_is_fail(self):
        self.assertEqual(self.inspect(package_bytes(payload=archive_bytes(method="BCJ LZMA2:28")))["overall"], CHECK.FAIL)

    def test_smaller_dictionary_also_fails_exact_profile(self):
        self.assertEqual(self.inspect(package_bytes(payload=archive_bytes(method="BCJ LZMA2:19")))["overall"], CHECK.FAIL)

    def test_missing_filter_is_fail(self):
        self.assertEqual(self.inspect(package_bytes(payload=archive_bytes(method="LZMA2:20")))["overall"], CHECK.FAIL)

    def test_lzma_instead_of_lzma2_is_fail(self):
        self.assertEqual(self.inspect(package_bytes(payload=archive_bytes(method="BCJ LZMA:20")))["overall"], CHECK.FAIL)

    def test_member_codec_mismatch_cannot_hide_in_archive_header(self):
        payload = archive_bytes(file_method="BCJ2 LZMA2:28")
        self.assertEqual(self.inspect(package_bytes(payload=payload))["overall"], CHECK.FAIL)

    def test_shared_solid_block_is_fail_even_if_header_says_non_solid(self):
        payload = archive_bytes(extra_file={"Path": "app.asar", "Size": "512", "Method": "BCJ LZMA2:20", "Block": "0"})
        self.assertEqual(self.inspect(package_bytes(payload=payload))["overall"], CHECK.FAIL)

    def test_unknown_dictionary_is_not_verified(self):
        payload = archive_bytes(method="BCJ LZMA2:unknown")
        self.assertEqual(self.inspect(package_bytes(payload=payload))["overall"], CHECK.NOT_VERIFIED)

    def test_missing_block_metadata_is_not_verified(self):
        self.assertEqual(self.inspect(package_bytes(payload=archive_bytes(block="")))["overall"], CHECK.NOT_VERIFIED)

    def test_missing_unicode_evidence_is_not_verified(self):
        self.assertEqual(self.inspect(package_bytes(subtype="NSIS-3"))["overall"], CHECK.NOT_VERIFIED)

    def test_ansi_installer_is_fail(self):
        self.assertEqual(self.inspect(package_bytes(subtype="NSIS-3 ANSI"))["overall"], CHECK.FAIL)

    def test_outer_inner_both_inspected(self):
        inner = package_bytes()
        outer = package_bytes(payload=False, no_plugin=True,
                              extra=[("$PLUGINSDIR/QFRSetupAdmin.exe", inner),
                                     ("$PLUGINSDIR/UserInfo.dll", pe_bytes(dll=True))])
        result = self.inspect(outer)
        self.assertEqual(result["overall"], CHECK.PASS)
        self.assertEqual(len([row for row in result["checks"] if row["id"].startswith("P02.")]), 2)

    def test_correct_outer_cannot_hide_x86_inner(self):
        outer = package_bytes(payload=False, no_plugin=True,
                              extra=[("$PLUGINSDIR/QFRSetupAdmin.exe", package_bytes(machine=0x14C))])
        self.assertEqual(self.inspect(outer)["overall"], CHECK.FAIL)

    def test_decoy_app_does_not_skip_inner_inspection(self):
        outer = package_bytes(extra=[("$PLUGINSDIR/QFRSetupAdmin.exe", package_bytes(plugin_machine=0x14C))])
        self.assertEqual(self.inspect(outer)["overall"], CHECK.FAIL)

    def test_missing_nsis7z_is_fail(self):
        self.assertEqual(self.inspect(package_bytes(no_plugin=True))["overall"], CHECK.FAIL)

    def test_missing_app_is_fail(self):
        self.assertEqual(self.inspect(package_bytes(payload=False))["overall"], CHECK.FAIL)

    def test_unsafe_or_ambiguous_paths_fail(self):
        for name in ["../escape.dll", "C:/escape.dll", "$PLUGINSDIR/../escape.dll", "\\\\host\\share.dll"]:
            with self.subTest(name=name):
                self.assertEqual(self.inspect(package_bytes(extra=[(name, pe_bytes(dll=True))]))["overall"], CHECK.FAIL)

    def test_duplicate_case_insensitive_member_path_fails(self):
        data = package_bytes(extra=[("$PLUGINSDIR/NSIS7Z.DLL", pe_bytes(dll=True))])
        self.assertEqual(self.inspect(data)["overall"], CHECK.FAIL)

    def test_extraction_failure_is_not_verified(self):
        with mock.patch.object(SyntheticBackend, "extract", side_effect=CHECK.InspectionError("synthetic stream failure")):
            self.assertEqual(self.inspect()["overall"], CHECK.NOT_VERIFIED)

    def test_integrity_failure_is_fail(self):
        with mock.patch.object(SyntheticBackend, "test", return_value=2):
            self.assertEqual(self.inspect()["overall"], CHECK.FAIL)

    def test_timeout_is_not_verified(self):
        with mock.patch.object(SyntheticBackend, "listing", side_effect=CHECK.InspectionError("7-Zip timeout")):
            self.assertEqual(self.inspect()["overall"], CHECK.NOT_VERIFIED)

    def test_snapshot_size_limit_is_not_verified(self):
        self.assertEqual(self.inspect(max_extracted_bytes=128)["overall"], CHECK.NOT_VERIFIED)

    def test_non_installer_file_fails_with_all_groups_reported(self):
        result = self.inspect(b"this is not an installer")
        self.assertEqual(result["overall"], CHECK.FAIL)
        for group in ("P01", "P02", "P03", "P04", "P05"):
            self.assertTrue(any(row["id"].startswith(group) for row in result["checks"]))


class CliAndParserTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="qfr-cli-fixtures-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)

    def cli(self, *args):
        return subprocess.run([sys.executable, str(TOOL), *map(str, args)], capture_output=True, text=True)

    def test_missing_file_json_is_fail_exit_1(self):
        result = self.cli(self.root / "missing.exe", "--json")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stdout)["overall"], CHECK.FAIL)

    def test_non_installer_cli_is_fail(self):
        source = self.root / "plain.txt"
        source.write_text("not an installer")
        result = self.cli(source, "--json")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stdout)["overall"], CHECK.FAIL)

    def test_missing_7zip_json_and_out_are_identical_not_verified(self):
        source, target = self.root / "candidate.exe", self.root / "report.json"
        source.write_bytes(package_bytes())
        initial = source.read_bytes()
        result = self.cli(source, "--json", "--seven-zip", "qfr-definitely-missing-7zip", "--out", target)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, target.read_text())
        self.assertEqual(json.loads(result.stdout)["overall"], CHECK.NOT_VERIFIED)
        self.assertEqual(source.read_bytes(), initial)

    def test_existing_candidate_cannot_be_report_output(self):
        source = self.root / "candidate.exe"
        source.write_bytes(package_bytes())
        before = source.read_bytes()
        self.assertEqual(self.cli(source, "--out", source).returncode, 2)
        self.assertEqual(source.read_bytes(), before)

    def test_hardlink_and_symlink_output_are_rejected(self):
        source = self.root / "candidate.exe"
        source.write_bytes(package_bytes())
        for kind in ("hard", "symbolic"):
            output = self.root / (kind + ".out")
            try:
                os.link(source, output) if kind == "hard" else output.symlink_to(source)
            except (OSError, NotImplementedError):
                continue
            self.assertEqual(self.cli(source, "--out", output).returncode, 2)

    def test_incomplete_technical_listing_rejected(self):
        for value in ["Type = Nsis\n", "Type = Nsis\nType = Nsis\n----------\n",
                      "Type = Nsis\n----------\nSize = 20\n"]:
            with self.subTest(value=value), self.assertRaises(CHECK.InspectionError):
                CHECK.parse_slt(value)

    def test_summary_precedence(self):
        for statuses, expected in [([CHECK.PASS], CHECK.PASS),
                                   ([CHECK.PASS, CHECK.NOT_VERIFIED], CHECK.NOT_VERIFIED),
                                   ([CHECK.FAIL, CHECK.NOT_VERIFIED], CHECK.FAIL),
                                   ([], CHECK.NOT_VERIFIED)]:
            self.assertEqual(CHECK.overall([{"status": value} for value in statuses]), expected)

    def test_human_and_json_share_evidence(self):
        source = self.root / "plain.txt"
        source.write_text("plain data")
        report = CHECK.inspect_package(source)
        human = CHECK.render_text(report)
        for row in report["checks"]:
            self.assertIn(row["id"], human)
            self.assertIn(row["status"], human)


REAL_7ZIP = os.environ.get("QFR_TEST_7Z") or shutil.which("7zz") or shutil.which("7z")


@unittest.skipUnless(REAL_7ZIP, "NOT_VERIFIED: real 7-Zip unavailable; use QFR_TEST_7Z for codec integration tests")
class RealCodecTests(unittest.TestCase):
    """Real, temporary 7z archives; no installer is built or executed."""

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="qfr-real-codec-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        # Real 7-Zip shrinks the encoded dictionary when all inputs are tiny.
        # Use >2 MiB temporary inputs so 1 MiB/2 MiB are actual encoded properties.
        (self.root / "one.exe").write_bytes((b"\xe8\x01\x00\x00\x00\x90" * 400000))
        (self.root / "two.bin").write_bytes(b"test-payload" * 200000)

    def check(self, *, solid=False, method="BCJ", dictionary="1m"):
        archive = self.root / "app.7z"
        command = [REAL_7ZIP, "a", "-t7z", "-bd", f"-ms={'on' if solid else 'off'}",
                   "-m0=" + method, "-m1=LZMA2:d=" + dictionary, str(archive), "one.exe", "two.bin"]
        created = subprocess.run(command, cwd=self.root, capture_output=True, text=True)
        self.assertEqual(created.returncode, 0, created.stdout + created.stderr)
        report = {"checks": []}
        backend = CHECK.SevenZip(REAL_7ZIP, self.root, 30, 4 << 20)
        CHECK.inspect_archive_profile(report, backend, archive, "real-codec")
        return CHECK.overall(report["checks"]), report

    def test_real_non_solid_bcj_lzma2_1m_pass(self):
        result, _ = self.check()
        self.assertEqual(result, CHECK.PASS)

    def test_real_solid_archive_fail(self):
        result, _ = self.check(solid=True)
        self.assertEqual(result, CHECK.FAIL)

    def test_real_2m_dictionary_fail(self):
        result, _ = self.check(dictionary="2m")
        self.assertEqual(result, CHECK.FAIL)

    def test_real_bcj2_archive_fail(self):
        result, _ = self.check(method="BCJ2")
        self.assertEqual(result, CHECK.FAIL)

    def test_real_stream_extract_is_literal_and_temporary(self):
        result, _ = self.check()
        self.assertEqual(result, CHECK.PASS)
        backend = CHECK.SevenZip(REAL_7ZIP, self.root, 30, 4 << 20)
        archive = self.root / "app.7z"
        listing = backend.listing(archive)
        entry = next(row for row in listing["entries"] if row["Path"] == "one.exe")
        destination = self.root / "streamed.data"
        backend.extract(archive, entry, destination)
        self.assertEqual(destination.read_bytes(), (self.root / "one.exe").read_bytes())


if __name__ == "__main__":
    unittest.main(verbosity=2)
