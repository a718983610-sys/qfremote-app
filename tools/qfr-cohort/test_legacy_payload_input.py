"""Damaged or missing artifacts cannot produce a successful scan report."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class ArtifactInput(unittest.TestCase):
    def test_missing_or_truncated_archive_gets_a_short_refusal(self):
        for platform in ('web', 'android'):
            script = Path(__file__).with_name(f'check-{platform}-legacy-payload.py')
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / 'fixture.zip'
                for present in (False, True):
                    if present:
                        path.write_bytes(b'PK\x03\x04')  # incomplete local header
                    with self.subTest(platform=platform, present=present):
                        result = subprocess.run([sys.executable, script, path],
                                                capture_output=True, text=True, timeout=8)
                        self.assertEqual(result.returncode, 1)
                        self.assertEqual(result.stdout, '')
                        self.assertIn('artifact archive', result.stderr)
                        self.assertNotIn('Traceback', result.stderr)
