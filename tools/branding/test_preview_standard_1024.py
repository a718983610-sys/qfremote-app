"""Run with unittest discover. Optional real-byte integration: set QF_BRAND_MASTER."""
import contextlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest

import preview_standard_1024 as tool


class ReadOnlyPreviewTest(unittest.TestCase):
    def test_wrong_master_rejected_before_decode(self):
        with tempfile.TemporaryDirectory() as temp:
            p = Path(temp) / "not-master.png"
            p.write_bytes(bytes(tool.MASTER_SIZE))
            with self.assertRaises(tool.CannotVerify):
                tool.prepare(p)
            self.assertEqual(p.stat().st_size, tool.MASTER_SIZE)

    def test_missing_target_does_not_create_directories(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.assertEqual(tool.target_status(root, tool.TARGETS[0], b"ref"), "MISSING")
            self.assertEqual(list(root.iterdir()), [])

    def test_same_size_mismatch_and_match_are_read_only(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            path = root / tool.TARGETS[0]
            path.parent.mkdir(parents=True)
            path.write_bytes(b"ref")
            before = path.stat().st_mtime_ns
            self.assertEqual(tool.target_status(root, tool.TARGETS[0], b"bad"), "WOULD_REPLACE")
            self.assertEqual(tool.target_status(root, tool.TARGETS[0], b"ref"), "MATCH")
            self.assertEqual((path.stat().st_mtime_ns, path.read_bytes()), (before, b"ref"))

    def test_target_symlink_is_not_followed(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            dst = root / "elsewhere"
            dst.mkdir()
            try:
                (root / "windows").symlink_to(dst, target_is_directory=True)
            except OSError:
                self.skipTest("directory symlinks unavailable on this host")
            with self.assertRaises(tool.CannotVerify):
                tool.target_status(root, tool.TARGETS[0], b"ref")
            self.assertEqual(list(dst.iterdir()), [])

    @unittest.skipUnless(os.environ.get("QF_BRAND_MASTER"), "supply the registered master locally")
    def test_real_conversion_and_three_cli_states(self):
        master = Path(os.environ["QF_BRAND_MASTER"])
        reference = tool.prepare(master)
        self.assertEqual(len(reference), tool.EXPECTED_SIZE)
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            def run():
                stdout = io.StringIO()
                with contextlib.redirect_stdout(stdout):
                    status = tool.main([str(master), "--root", str(root)])
                return status, json.loads(stdout.getvalue())["targets"]
            self.assertEqual(run(), (1, dict.fromkeys(tool.TARGETS, "MISSING")))
            for relative in tool.TARGETS:
                dest = root / relative
                dest.parent.mkdir(parents=True)
                dest.write_bytes(reference)
            self.assertEqual(run(), (0, dict.fromkeys(tool.TARGETS, "MATCH")))
            (root / tool.TARGETS[0]).write_bytes(b"not changed by preview")
            self.assertEqual(run(), (1, {tool.TARGETS[0]: "WOULD_REPLACE", tool.TARGETS[1]: "MATCH"}))
            self.assertEqual((root / tool.TARGETS[0]).read_bytes(), b"not changed by preview")


if __name__ == "__main__":
    unittest.main()
