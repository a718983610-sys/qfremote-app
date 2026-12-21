"""Offline comparison never substitutes working copy bytes or implies recovery."""
import hashlib
from pathlib import Path
import subprocess
import tempfile
import unittest

import compare_drift_offline as drift


class OfflineDrift(unittest.TestCase):
    def test_checkout_changes_do_not_change_comparison_and_symlinks_are_not_blobs(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            def git(*args):
                return subprocess.check_output(["git","-C",folder,*args], text=True).strip()
            git("init","-q")
            (root/"web").mkdir()
            file = root/"web"/"page.html"
            file.write_bytes(b"first")
            (root/"web"/"linked").symlink_to("page.html")
            git("add",".")
            def commit():
                git("-c","user.name=QA","-c","user.email=qa@local.invalid","commit","-qm","fixture")
                return git("rev-parse","HEAD")
            first = commit()
            file.write_bytes(b"second")
            git("add","web/page.html")
            second = commit()
            file.write_bytes(b"unsaved")
            rows = drift.compare(root, [first,second], [
                {"path":"web/page.html","sha256":hashlib.sha256(b"first").hexdigest()},
                {"path":"web/linked"}, {"path":"web/missing"},
            ])
            self.assertEqual([item["history_match"] for item in rows[0]["comparisons"]], ["match","different"])
            self.assertEqual([row["comparisons"][0]["state"] for row in rows], ["regular_blob","non_regular","missing"])
            self.assertTrue(all(row["action"] == "hold_no_current_provenance" for row in rows))
            self.assertEqual(file.read_bytes(), b"unsaved")

    def test_ambiguous_or_duplicate_inputs_never_expand_to_other_files(self):
        for sample in ([{"path":"web/../page"}], [{"path":"web//page"}],
                       [{"path":"web/*"}], [{"path":"web/page"},{"path":"web/page"}],
                       [{"path":"web/page","sha256":"?"}], [{"path":"web/page","unknown":"x"}]):
            with self.subTest(sample=sample), self.assertRaises(ValueError):
                drift.inventory(sample)
