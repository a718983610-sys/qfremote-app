"""Checkout provenance checks; no companion binary is executed or built."""
import contextlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import check_qfcore_source_inputs as preflight


class SourceInputProvenance(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.git("init", "-q")
        self.input_path = self.root / preflight.INPUTS[0]
        self.input_path.parent.mkdir(parents=True, exist_ok=True)
        self.input_path.write_bytes(b"tracked fixture")
        self.git("add", "--", preflight.INPUTS[0])
        self.git("-c", "user.name=QA", "-c", "user.email=qa@local.invalid", "commit", "-qm", "fixture")
        self.head = self.git("rev-parse", "HEAD").strip()

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True)

    def run_preflight(self, revision):
        output = io.StringIO()
        argv = ["check"] if revision is None else ["check", "--revision", revision]
        rows = [{"status": "NO_KNOWN_MARKERS"}]
        with patch.object(preflight, "ROOT", self.root), patch.object(sys, "argv", argv), \
                patch.object(preflight, "inspect", return_value=rows) as inspect, \
                contextlib.redirect_stdout(output):
            result = preflight.main()
            return result, json.loads(output.getvalue()), inspect.call_count

    def test_matching_clean_revision_allows_inventory(self):
        code, report, calls = self.run_preflight(self.head)
        self.assertEqual((code, calls, report["revision"]), (0, 1, self.head))

    def test_no_revision_remains_an_unlabeled_local_inventory(self):
        code, report, calls = self.run_preflight(None)
        self.assertEqual((code, calls, report["revision"]), (0, 1, None))

    def test_other_revision_does_not_label_current_inputs(self):
        code, report, calls = self.run_preflight("1" * 40)
        self.assertEqual((code, calls, report["status"]), (1, 0, "BLOCKED_PREBUILD"))
        self.assertIsNone(report["revision"])
        self.assertIn("checkout HEAD", report["reason"])

    def test_modified_companion_is_blocked_even_on_the_claimed_head(self):
        self.input_path.write_bytes(b"modified fixture")
        code, report, calls = self.run_preflight(self.head)
        self.assertEqual((code, calls), (1, 0))
        self.assertIsNone(report["revision"])
        self.assertIn("not clean", report["reason"])

    def test_untracked_or_ignored_companion_is_not_part_of_the_claimed_revision(self):
        other = self.root / preflight.INPUTS[1]
        other.parent.mkdir(parents=True, exist_ok=True)
        other.write_bytes(b"untracked fixture")
        for ignored in (False, True):
            with self.subTest(ignored=ignored):
                if ignored:
                    (self.root / ".git" / "info" / "exclude").write_text(preflight.INPUTS[1] + "\n")
                code, report, calls = self.run_preflight(self.head)
                self.assertEqual((code, calls), (1, 0))
                self.assertIsNone(report["revision"])
                self.assertIn("not clean", report["reason"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
