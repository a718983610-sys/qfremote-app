"""Read-only publication records must reject ambiguous input before artifact checks."""
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = Path(__file__).with_name('verify_frozen_release.py')


class FrozenManifestInput(unittest.TestCase):
    def test_invalid_json_is_rejected_before_artifact_reads(self):
        sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
        template = '"candidate_sha":"' + sha + '"'
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            manifest = folder / 'manifest.json'
            for raw in (
                ('{' + template + ',' + template + '}').encode(),
                ('{' + template + '}' + ' ' * (2 * 1024 * 1024)).encode(),
                b'[' * 4000 + b'0' + b']' * 4000,
            ):
                with self.subTest(length=len(raw)):
                    manifest.write_bytes(raw)
                    result = subprocess.run(
                        [sys.executable, str(SCRIPT), '--sha', sha, '--manifest', str(manifest),
                         '--windows', str(folder / 'unused.exe'), '--android', str(folder / 'unused.apk')],
                        capture_output=True, text=True, timeout=8,
                    )
                    self.assertEqual(result.returncode, 1)
                    self.assertEqual(result.stdout, '')
                    self.assertIn('RELEASE BLOCKED: malformed frozen manifest', result.stderr)
                    self.assertNotIn('Traceback', result.stderr)
                    self.assertNotIn('unused.exe', result.stderr)
