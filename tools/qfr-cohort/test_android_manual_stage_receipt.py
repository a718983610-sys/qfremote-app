"""Verify the manual source workflow reports a staging failure without building."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[2]


class ManualStageReceipt(unittest.TestCase):
    def test_failed_stage_leaves_a_distinct_nonapproval_receipt(self):
        workflow = (ROOT/'.github/workflows/android-ordinary-preflight.yml').read_text()
        step, rest = workflow.split('      - name: Stage sources for the selected revision\n', 1)[1].split('      - name:', 1)
        command = textwrap.dedent(step.split('        run: |\n', 1)[1])
        for exit_code in (0, 7):
            with self.subTest(exit_code=exit_code), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                shim = root/'tools/qfr-cohort/stage-android-product.sh'
                shim.parent.mkdir(parents=True)
                shim.write_text(f'#!/bin/bash\nexit {exit_code}\n')
                result = subprocess.run(['bash','-c',command], cwd=root, capture_output=True,
                                        text=True, env={**os.environ,'RUNNER_TEMP':tmp}, timeout=5)
                self.assertEqual(result.returncode, exit_code)
                path = root/'android-ordinary-evidence/android-ordinary-stage-status.json'
                if not exit_code:
                    self.assertFalse(path.exists())
                    continue
                self.assertTrue(path.is_file(), 'missing structured staging blocker')
                receipt = json.loads(path.read_text())
                self.assertEqual(receipt['code'], 'ANDROID_SOURCE_STAGE_FAILED')
                self.assertFalse(receipt['ordinary_candidate_ready'])
                self.assertFalse(receipt['device_verified'])
                self.assertFalse(receipt['release_ready'])
                self.assertIn("steps.stage.outcome == 'failure'", rest)
                self.assertIn('path: android-ordinary-evidence/android-ordinary-stage-status.json', rest)
