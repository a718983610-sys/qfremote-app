"""Offline checks for the ordinary Android candidate preflight boundary."""
from pathlib import Path
import json
import os
import textwrap
import subprocess
import sys
import tempfile
import unittest

repo=Path(__file__).resolve().parents[2]
checker=Path(__file__).with_name('check-android-ordinary-entry.py')
workflow=repo/'.github/workflows/android-qfcore-lab-debug.yml'

class Entry(unittest.TestCase):
    def invoke(self,path,*options):
        self.assertTrue(checker.is_file(),'ordinary candidate can start without a source preflight')
        result=subprocess.run([sys.executable,str(checker),str(path),*options],capture_output=True,text=True,check=False)
        return result,json.loads(result.stdout)

    def test_actual_entry_composes_but_is_not_yet_a_candidate(self):
        result,receipt=self.invoke(repo/'android-app/lib/main_qfcore.dart')
        self.assertEqual(result.returncode,6)
        self.assertEqual(receipt['code'],'ANDROID_NATIVE_COMPOSITION_PRESENT')
        self.assertFalse(receipt['ordinary_candidate_ready'])
        self.assertFalse(receipt['device_verified'])

    def test_unknown_source_is_not_approval_or_ui_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'main.dart'
            path.write_text('void main() {}')
            result,receipt=self.invoke(path)
        self.assertEqual(result.returncode,3)
        self.assertEqual(receipt['code'],'ANDROID_NATIVE_ENTRY_REVIEW_REQUIRED')
        self.assertFalse(receipt['ordinary_candidate_ready'])

    def test_missing_source_fails_closed_with_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            result,receipt=self.invoke(Path(tmp)/'missing.dart')
        self.assertEqual(result.returncode,4)
        self.assertEqual(receipt['code'],'ANDROID_STAGED_ENTRY_UNREADABLE')
        self.assertFalse(receipt['ordinary_candidate_ready'])

    def test_large_source_is_reported_as_unreadable_without_classifying_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'main_qfcore.dart'
            path.write_bytes(b' ' * (1024 * 1024 + 1))
            result,receipt=self.invoke(path)
            self.assertEqual(result.returncode,4)
            self.assertEqual(receipt['code'],'ANDROID_STAGED_ENTRY_UNREADABLE')
            self.assertIsNone(receipt['revision'])
            self.assertFalse(receipt['ordinary_candidate_ready'])

    def test_frozen_stage_requires_the_exact_marker_and_staged_entry_bytes(self):
        revision = subprocess.check_output(['git', '-C', str(repo), 'rev-parse', 'HEAD'], text=True).strip()
        source = subprocess.check_output(['git', '-C', str(repo), 'show', revision+':android-app/lib/main_qfcore.dart'])
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp)
            path = stage / 'lib/main_qfcore.dart'
            path.parent.mkdir()
            path.write_bytes(source)
            marker = stage / 'SOURCE-REVISION.txt'
            for forged_marker, forged_source in [
                (None, False), ('1'*40, False), (revision, True),
            ]:
                with self.subTest(marker=forged_marker, modified=forged_source):
                    if forged_marker:
                        marker.write_text(forged_marker + '\n')
                    if forged_source:
                        path.write_bytes(source + b'\n// unrelated checkout\n')
                    result, receipt = self.invoke(path, '--expected-revision', revision)
                    self.assertEqual(result.returncode, 5)
                    self.assertEqual(receipt['code'], 'ANDROID_STAGED_REVISION_UNVERIFIED')
                    self.assertIsNone(receipt['revision'])
                    self.assertFalse(receipt['ordinary_candidate_ready'])
            path.write_bytes(source)
            result, receipt = self.invoke(path, '--expected-revision', revision)
            self.assertEqual(result.returncode, 6)
            self.assertEqual(receipt['revision'], revision)
            self.assertEqual(receipt['code'], 'ANDROID_NATIVE_COMPOSITION_PRESENT')
            self.assertFalse(receipt['device_verified'])

    def test_ordinary_gate_precedes_tool_setup_but_lab_is_unchanged(self):
        lab,ordinary=workflow.read_text().split('  identity_candidate:\n',1)
        self.assertIn('flutter build apk --debug',lab)
        self.assertNotIn('check-android-ordinary-entry.py',lab)
        self.assertEqual(ordinary.count('stage-android-product.sh'),1)
        guard=ordinary.index('check-android-ordinary-entry.py')
        self.assertIn('--expected-revision',ordinary)
        self.assertLess(ordinary.index('stage-android-product.sh'),guard)
        self.assertLess(guard,ordinary.index('actions/setup-java@'))
        self.assertLess(guard,ordinary.index('subosito/flutter-action@'))
        self.assertLess(guard,ordinary.index('flutter pub get'))
        self.assertLess(guard,ordinary.index('Assemble QFCore candidate'))

    def test_ci_preserves_the_negative_receipt_without_starting_a_build(self):
        lab, ordinary = workflow.read_text().split('  identity_candidate:\n', 1)
        _, _, rest = ordinary.partition('        id: ordinary_entry\n')
        self.assertTrue(rest, 'ordinary source check must have its own named CI step')
        step, after = rest.split('      - ', 1)
        command = textwrap.dedent(step.split('        run: |\n', 1)[1])
        receipt_name = 'android-ordinary-entry-status.json'
        self.assertIn("if: ${{ failure() && steps.ordinary_entry.outcome == 'failure' }}", after)
        self.assertIn('path: android-ordinary-evidence/' + receipt_name, after)
        self.assertIn('if-no-files-found: error', after)
        self.assertNotIn(receipt_name, lab)
        self.assertLess(after.index(receipt_name), after.index('actions/setup-java@'))
        rev = subprocess.check_output(['git', '-C', str(repo), 'rev-parse', 'HEAD'], text=True).strip()
        source = subprocess.check_output(['git', '-C', str(repo), 'show', rev+':android-app/lib/main_qfcore.dart'])
        with tempfile.TemporaryDirectory() as tmp:
            workspace = Path(tmp)
            (workspace/'tools').symlink_to(repo/'tools', target_is_directory=True)
            stage = workspace/'android-qfcore-stage'
            (stage/'lib').mkdir(parents=True)
            (stage/'lib/main_qfcore.dart').write_bytes(source)
            (stage/'SOURCE-REVISION.txt').write_text(rev + '\n')
            result = subprocess.run(['bash', '-c', command], cwd=workspace, capture_output=True,
                                    text=True, env={**os.environ, 'GITHUB_SHA': rev})
            self.assertEqual(result.returncode, 6, result.stderr)
            evidence = workspace/'android-ordinary-evidence'
            self.assertEqual([p.name for p in evidence.iterdir()], [receipt_name])
            note = json.loads((evidence/receipt_name).read_text())
            self.assertEqual(note, json.loads(result.stdout))
            self.assertEqual(note['revision'], rev)
            self.assertEqual(note['code'], 'ANDROID_NATIVE_COMPOSITION_PRESENT')
            for flag in ('ordinary_candidate_ready', 'device_verified', 'release_ready'):
                self.assertIs(note[flag], False)


if __name__=='__main__':
    unittest.main(verbosity=2)
