"""Keep unsigned QFCore delivery tied to the same-run companion checks."""
from pathlib import Path
import re
import unittest

WORKFLOW = Path(__file__).resolve().parents[2]/'.github/workflows/windows-winpkg-build.yml'
CANDIDATE = "github.ref == 'refs/heads/ci/laojiang-win-qfcore-unsigned-20261219'"

def step(name):
    return WORKFLOW.read_text().split(f'      - name: {name}\n',1)[1].split('\n      - ',1)[0]

class WindowsUnsignedCandidateWorkflow(unittest.TestCase):
    def test_retention_requires_candidate_branch_and_both_named_check_steps(self):
        retain = step('Retain verified unsigned Windows candidate')
        condition = next(line.strip() for line in retain.splitlines() if line.strip().startswith('if:'))
        # Absolute prerequisites must be outside the event selection parentheses.
        self.assertEqual(condition, "if: ${{ success() && " + CANDIDATE
                         + " && steps.qfcore_inputs.outcome == 'success'"
                         + " && steps.qfcore_package.outcome == 'success'"
                         + " && (github.event_name == 'push' || (github.event_name == 'workflow_dispatch'"
                           " && inputs.upload_unsigned_candidate)) }}")
        self.assertIn('/tmp/out/QFRemote-Setup-v3.0.0.exe', retain)

    def test_both_gates_are_same_branch_and_bind_the_same_commit_receipt(self):
        source = step('Preflight Windows companion inputs for QFCore candidate')
        package = step('Reject retired transport in QFCore installer companions')
        for body, expected in ((source, 'qfcore_inputs'), (package, 'qfcore_package')):
            with self.subTest(step=expected):
                self.assertRegex(body, re.compile(r'^\s+id: '+expected+'$',re.M))
                self.assertIn(CANDIDATE,body)
                self.assertNotIn('continue-on-error:',body)
                self.assertIn('--revision "$GITHUB_SHA"',body)
                self.assertIn('/tmp/qfcore-source-inputs.json',body)
        self.assertIn('set -euo pipefail', source)
        self.assertIn('check_qfcore_source_inputs.py',source)
        evidence = step('Evidence summary (text only, no exe upload)')
        self.assertIn('if: always()', evidence)
        self.assertLess(WORKFLOW.read_text().index('id: qfcore_inputs'),
                        WORKFLOW.read_text().index('id: qfcore_package'))
        self.assertIn('check_qfcore_companions.py',package)

    def test_job_summary_distinguishes_input_blocker_from_missing_installer(self):
        import os
        import subprocess
        import tempfile
        import textwrap

        body = textwrap.dedent(step('Evidence summary (text only, no exe upload)').split('        run: |\n', 1)[1])
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            (folder/'source.json').write_text('{"status":"BLOCKED_PREBUILD"}')
            summary = folder/'summary.md'
            env = {**os.environ, 'GITHUB_SHA':'1'*40, 'GITHUB_STEP_SUMMARY':str(summary),
                   'QFR_INPUT_OUTCOME':'failure','QFR_INPUT_RECEIPT':str(folder/'source.json')}
            r = subprocess.run(['bash','-c',body],env=env,capture_output=True,text=True,timeout=5)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertIn('Windows companion inputs blocked before packaging', summary.read_text())
            (folder/'source.json').unlink()
            summary.unlink()
            r = subprocess.run(['bash','-c',body],env=env,capture_output=True,text=True,timeout=5)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertIn('did not finish with a readable verdict', summary.read_text())
