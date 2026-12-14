"""Offline launch-evidence acceptance. No simulator, no CI, no gate changes.

Fixtures record saved evidence, including a TIMEOUT status already used by the
launch gate. They do not change that gate's timeout.
"""
import json
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

from check_launch_evidence import DISCLAIMER, classify_png

ROOT = Path(__file__).resolve().parent
CHECK = ROOT / "check_launch_evidence.py"
FIXTURES = ROOT / "fixtures" / "launch-evidence"
CASE_TIMEOUT = FIXTURES / "01-launch-timeout-empty-stderr"
CASE_BLACK = FIXTURES / "02-pid-black-screenshot-no-ui-assertion"
CASE_READY = FIXTURES / "03-ui-readiness"

TIMEOUT_TEXT = """\
family: iPhone
launch: TIMEOUT
stderr: empty
missing: pid
missing: screenshot
missing: ui-readiness
family-verdict: NOT_PASS
VERDICT: NOT_PASS
"""
BLACK_TEXT = """\
family: iPad
launch: LAUNCH_COMMAND_COMPLETED
pid: 123
screenshot: black
missing: ui-readiness
family-verdict: NOT_PASS
VERDICT: NOT_PASS
"""
READY_TEXT = """\
family: iPad
launch: LAUNCH_COMMAND_COMPLETED
pid: 123
screenshot: non-black
ui-readiness: present
family-verdict: PASS
VERDICT: PASS
"""


def run_checker(directory):
    completed = subprocess.run(
        [sys.executable, str(CHECK), str(directory)],
        check=False, text=True, capture_output=True)
    return completed.returncode, completed.stdout, completed.stderr


class LaunchEvidenceTest(unittest.TestCase):
    def check(self, directory, expected, code):
        exit_code, out, err = run_checker(directory)
        sys.stdout.write(f"--- {Path(directory).name} ---\n")
        sys.stdout.write(out)
        sys.stdout.write(f"EXIT:{exit_code}\n")
        self.assertEqual(err, "")
        self.assertEqual(exit_code, code)
        self.assertEqual(out, expected)
        return out

    def copy_case(self, source):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        dest = Path(tmp.name) / source.name
        shutil.copytree(source, dest)
        return dest

    def test_case_1_launch_timeout_and_empty_stderr_is_not_pass(self):
        out = self.check(CASE_TIMEOUT, TIMEOUT_TEXT, 1)
        self.assertNotIn("VERDICT: PASS", out)
        self.assertNotIn("family-verdict: PASS", out)
        self.assertIn("stderr: empty", out)
        self.assertIn("missing: pid", out)
        self.assertIn("missing: screenshot", out)
        self.assertIn("missing: ui-readiness", out)

    def test_case_2_pid_black_screenshot_without_ui_assertion_is_not_pass(self):
        saved = json.loads((CASE_BLACK / "simulator-launch.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["iPad"]["status"], "LAUNCH_COMMAND_COMPLETED")
        self.assertEqual(saved["iPad"]["note"], DISCLAIMER)
        self.assertEqual(classify_png((CASE_BLACK / "iPad-launch.png").read_bytes()), "black")
        out = self.check(CASE_BLACK, BLACK_TEXT, 1)
        self.assertNotIn("VERDICT: PASS", out)
        self.assertNotIn(DISCLAIMER, out)

    def test_case_3_ui_readiness_evidence_can_pass(self):
        saved = json.loads((CASE_READY / "simulator-launch.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["iPad"]["note"], DISCLAIMER)
        self.assertEqual(classify_png((CASE_READY / "iPad-launch.png").read_bytes()), "non-black")
        out = self.check(CASE_READY, READY_TEXT, 0)
        self.assertIn("VERDICT: PASS", out)
        self.assertIn("ui-readiness: present", out)

    def test_pass_requires_the_readiness_evidence_item(self):
        directory = self.copy_case(CASE_READY)
        (directory / "ui-readiness.json").unlink()
        out = self.check(directory, READY_TEXT.replace(
            "ui-readiness: present\nfamily-verdict: PASS\nVERDICT: PASS\n",
            "missing: ui-readiness\nfamily-verdict: NOT_PASS\nVERDICT: NOT_PASS\n"), 1)
        self.assertIn("missing: ui-readiness", out)
        self.assertNotIn("VERDICT: PASS", out)

    def test_empty_or_disclaimer_observation_is_not_readiness(self):
        for observations in (
            [],
            [{"name": DISCLAIMER, "present": True}],
            [{"name": "root-surface", "present": False}],
        ):
            directory = self.copy_case(CASE_READY)
            payload = {"family": "iPad", "asserted": True, "observations": observations}
            (directory / "ui-readiness.json").write_text(
                json.dumps(payload, indent=2) + "\n", encoding="utf-8")
            _code, out, err = run_checker(directory)
            self.assertEqual(err, "")
            self.assertIn("missing: ui-readiness", out)
            self.assertNotIn("VERDICT: PASS", out)

    def test_black_screenshot_stays_not_pass_with_readiness_record(self):
        directory = self.copy_case(CASE_BLACK)
        shutil.copyfile(CASE_READY / "ui-readiness.json", directory / "ui-readiness.json")
        out = self.check(directory, BLACK_TEXT.replace(
            "missing: ui-readiness\n", "ui-readiness: present\n"), 1)
        self.assertIn("screenshot: black", out)
        self.assertNotIn("VERDICT: PASS", out)

    def test_absent_screenshot_names_the_missing_item(self):
        directory = self.copy_case(CASE_READY)
        (directory / "iPad-launch.png").unlink()
        out = self.check(directory, READY_TEXT.replace(
            "screenshot: non-black\n", "missing: screenshot\n").replace(
            "family-verdict: PASS\nVERDICT: PASS\n",
            "family-verdict: NOT_PASS\nVERDICT: NOT_PASS\n"), 1)
        self.assertIn("missing: screenshot", out)

    def test_timeout_without_stderr_field_names_stderr(self):
        directory = self.copy_case(CASE_TIMEOUT)
        path = directory / "simulator-launch.json"
        report = json.loads(path.read_text(encoding="utf-8"))
        for attempt in report["iPhone"]["attempts"]:
            attempt.pop("stderr", None)
            for step in attempt["steps"]:
                step.pop("stderr", None)
        report["iPhone"].pop("stderr", None)
        path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        _code, out, err = run_checker(directory)
        self.assertEqual(err, "")
        self.assertIn("launch: TIMEOUT", out)
        self.assertIn("missing: stderr", out)
        self.assertNotIn("VERDICT: PASS", out)

    def test_missing_report_names_the_evidence_item(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        out = self.check(tmp.name, "missing: simulator-launch.json\nVERDICT: NOT_PASS\n", 1)
        self.assertIn("missing: simulator-launch.json", out)

    def test_checker_does_not_launch_or_call_ci(self):
        source = CHECK.read_text(encoding="utf-8")
        for banned in ("simctl", "xcrun", "subprocess", "urlopen", "socket", "smoke_simulator"):
            self.assertNotIn(banned, source)
        self.assertNotIn("Popen", source)

    def test_png_filters_distinguish_black_from_non_black(self):
        self.assertEqual(classify_png((CASE_BLACK / "iPad-launch.png").read_bytes()), "black")
        self.assertEqual(classify_png((CASE_READY / "iPad-launch.png").read_bytes()), "non-black")
        self.assertEqual(classify_png(_rgba_paeth_png()), "non-black")
        self.assertEqual(classify_png(b"\x89PNG\r\n\x1a\ntruncated"), "incomplete")


def _chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def _rgba_paeth_png():
    # 1x1 RGBA pixel (1, 2, 3, 255) stored with the Paeth filter.
    raw = bytes([4, 1, 2, 3, 255])
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(raw)) + _chunk(b"IEND", b"")


if __name__ == "__main__":
    unittest.main(verbosity=2)
