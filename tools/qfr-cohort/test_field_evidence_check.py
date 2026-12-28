"""Offline validation of blank sheets and synthetic entries only."""
import csv
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('check-field-evidence.py')
TEMPLATE = SCRIPT.parents[2] / 'docs/qa/qfr-3-field-evidence-template.csv'

class FieldSheet(unittest.TestCase):
    def run_sheet(self, edit, *args):
        with TEMPLATE.open(newline='', encoding='utf-8') as f:
            rows = list(csv.DictReader(f))
        fields = list(rows[0])
        edit(rows)
        with tempfile.TemporaryDirectory() as t:
            path = Path(t) / 'sheet.csv'
            with path.open('w', newline='', encoding='utf-8') as f:
                writer = csv.DictWriter(f, fields)
                writer.writeheader()
                writer.writerows(rows)
            return subprocess.run([sys.executable, SCRIPT, path, *args], capture_output=True, text=True)

    def test_blank_sheet_is_valid_but_not_a_release_approval(self):
        r = self.run_sheet(lambda rows: None)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('"not_run": 50', r.stdout)
        self.assertIn('"release_verified": false', r.stdout)

    def test_verified_without_original_evidence_is_refused(self):
        r = self.run_sheet(lambda rows: rows[0].update(status='verified'))
        self.assertEqual(r.returncode, 1)
        self.assertIn('missing verification fields', r.stderr)
        self.assertEqual(r.stdout, '')

    def test_duplicated_or_missing_platform_rows_are_refused(self):
        for edit in (lambda rows: rows.pop(), lambda rows: rows.append(rows[0])):
            r = self.run_sheet(edit)
            self.assertEqual(r.returncode, 1)
            self.assertIn('platform/step coverage', r.stderr)

    def test_blocked_requires_reason(self):
        r = self.run_sheet(lambda rows: rows[0].update(status='blocked'))
        self.assertEqual(r.returncode, 1)
        self.assertIn('blocker required', r.stderr)

    def test_structurally_complete_entry_never_certifies_evidence(self):
        def edit(rows):
            rows[0].update(status='verified',commit='a'*40,artifact_digest_or_web_build='b'*64,
                           environment='fixture',test_account_alias='alias-a',device_alias='device-a',
                           started_at='2026-01-01T09:00:00+08:00',ended_at='2026-01-01T09:01:00+08:00',
                           observed_result='synthetic entry',evidence_ref='fixture-1',reviewer='fixture')
        r = self.run_sheet(edit)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('"verified": 1', r.stdout)
        self.assertIn('"release_verified": false', r.stdout)

    def test_failure_is_not_a_synonym_for_blocked_or_unrun(self):
        r = self.run_sheet(lambda rows: rows[0].update(status='failed'))
        self.assertEqual(r.returncode, 1)
        self.assertIn('missing failure observation fields', r.stderr)

    def test_failed_observation_requires_ordered_zoned_times(self):
        def edit(rows):
            rows[0].update(status='failed',commit='a'*40,artifact_digest_or_web_build='b'*64,
                           environment='fixture',test_account_alias='alias-a',device_alias='device-a',
                           started_at='2026-01-01T09:00:00+08:00',ended_at='2026-01-01T08:00:00+08:00',
                           observed_result='synthetic timeout',evidence_ref='fixture-1')
        r = self.run_sheet(edit)
        self.assertEqual(r.returncode, 1)
        self.assertIn('ordered timestamps', r.stderr)
        def valid(rows):
            edit(rows)
            rows[0]['ended_at']='2026-01-01T09:01:00+08:00'
        r = self.run_sheet(valid)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('"failed": 1', r.stdout)
        self.assertIn('"release_verified": false', r.stdout)

    def test_expected_revision_rejects_mixed_observations_on_different_platforms(self):
        def edit(rows):
            for index, commit, status in ((0, 'a'*40, 'verified'),
                                          (20, 'c'*40, 'failed')):
                rows[index].update(status=status, commit=commit,
                                   artifact_digest_or_web_build='b'*64,
                                   environment='fixture', test_account_alias='account',
                                   device_alias='device', started_at='2026-01-01T09:00:00+08:00',
                                   ended_at='2026-01-01T09:01:00+08:00',
                                   observed_result='synthetic result', evidence_ref='fixture',
                                   reviewer='reviewer')
        r = self.run_sheet(edit, '--expected-revision', 'a'*40)
        self.assertEqual(r.returncode, 1)
        self.assertIn('does not match the expected release commit', r.stderr)
        self.assertEqual(r.stdout, '')
        self.assertNotIn('c'*40, r.stderr)

    def test_pinned_blank_sheet_remains_unverified_and_lists_every_platform(self):
        import json
        r = self.run_sheet(lambda rows: None, '--expected-revision', 'a'*40)
        self.assertEqual(r.returncode, 0, r.stderr)
        report = json.loads(r.stdout)
        self.assertFalse(report['release_verified'])
        self.assertEqual(report['expected_revision'], 'a'*40)
        by_platform = report['reported_platform_status_counts']
        self.assertEqual(set(by_platform), {'android', 'windows', 'web', 'iphone', 'ipad'})
        self.assertTrue(all(v == {'not_run': 10, 'blocked': 0, 'failed': 0, 'verified': 0}
                            for v in by_platform.values()))

    def test_abbreviated_expected_revision_is_refused(self):
        r = self.run_sheet(lambda rows: None, '--expected-revision', 'a'*7)
        self.assertEqual(r.returncode, 1)
        self.assertIn('expected release commit must be a full commit ID', r.stderr)
