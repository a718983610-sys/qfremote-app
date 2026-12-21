"""Keep manual ordinary-entry evidence separate from every APK build."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/android-ordinary-preflight.yml'


class AndroidManualPreflight(unittest.TestCase):
    def test_workflow_has_no_build_or_publishing_route(self):
        yaml = WORKFLOW.read_text()
        trigger = yaml.split('\npermissions:', 1)[0]
        self.assertIn('\n  workflow_dispatch:', trigger)
        self.assertNotRegex(trigger, r'(?m)^  (push|pull_request|schedule|workflow_call):')
        self.assertIn('contents: read', yaml)
        self.assertIn('persist-credentials: false', yaml)
        self.assertIn("github.repository == 'a718983610-sys/qfremote-app'", yaml)
        self.assertNotRegex(yaml, r'(?i)secrets\.|gradlew|flutter (build|pub)|\.apk\b|deploy|contents: write')
        self.assertIn('always() && steps.entry.outcome', yaml)
        self.assertIn('path: android-ordinary-evidence/android-ordinary-entry-status.json', yaml)
        self.assertIn('if-no-files-found: error', yaml)

    def test_exact_entry_yields_blocked_receipt_without_build(self):
        yaml = WORKFLOW.read_text()
        expression = re.search(r'(?ms)^        id: entry\n        shell: bash\n        run: \|\n(.*?)(?=^      - )', yaml)
        self.assertIsNotNone(expression)
        stage_expression = re.search(r'(?ms)^      - name: Stage sources for the selected revision\n        shell: bash\n        run: \|\n(.*?)(?=^      - )', yaml)
        self.assertIsNotNone(stage_expression)
        script = textwrap.dedent(stage_expression[1]) + textwrap.dedent(expression[1])
        rev = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
        with tempfile.TemporaryDirectory() as path:
            # An isolated worktree exercises the real stage script on the exact revision.
            base = Path(path)
            checkout = base / 'repository'
            subprocess.run(['git', 'clone', '-q', '--shared', '--no-checkout', str(ROOT), str(checkout)], check=True)
            subprocess.run(['git', 'switch', '-q', '--detach', rev], cwd=checkout, check=True)
            result = subprocess.run(['bash','-c',script], cwd=checkout, capture_output=True, text=True,
                                    env={**os.environ,'GITHUB_SHA':rev,'GITHUB_WORKSPACE':str(checkout),'RUNNER_TEMP':str(base)})
            self.assertEqual(result.returncode,2,result.stderr)
            evidence = checkout/'android-ordinary-evidence'
            self.assertEqual(sorted(p.name for p in evidence.iterdir()),['android-ordinary-entry-status.json'])
            receipt = json.loads((evidence/'android-ordinary-entry-status.json').read_text())
            self.assertEqual(receipt['revision'],rev)
            self.assertEqual(receipt['code'],'ANDROID_NATIVE_AUTHORITY_NOT_COMPOSED')
            for flag in ('ordinary_candidate_ready','device_verified','release_ready'):
                self.assertIs(receipt[flag],False)


if __name__ == '__main__':
    unittest.main(verbosity=2)
