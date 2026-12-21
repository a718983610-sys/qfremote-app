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
    def run_sheet(self, edit):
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
            return subprocess.run([sys.executable, SCRIPT, path], capture_output=True, text=True)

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
