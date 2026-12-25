"""Negative checks for a separately identified, ephemeral Android APK."""
import unittest
from android_field_candidate import (
    check_manifest, check_provenance, check_verification, inspect_identity)

COMMIT = "e" * 40
APK = "a" * 64
CERT = "f" * 64
PROVENANCE = f"""commit={COMMIT}
sha256_compare=full
variables_provisioned=yes
apk_extracted_all_verified=yes
artifact_sha256={APK}
"""
MANIFEST = """package: name='com.qfremote.android.candidate' versionCode='30000' versionName='3.0.0-candidate'
launchable-activity: name='com.qfremote.android.MainActivityStandard'
"""
VERIFY = f"""Verified using v2 scheme (APK Signature Scheme v2): true
Number of signers: 1
Signer #1 certificate SHA-256 digest: {CERT}
"""


class Candidate(unittest.TestCase):
    def test_no_signing_when_unprovisioned_wrong_revision_or_wrong_apk(self):
        check_provenance(PROVENANCE, COMMIT, APK)
        for bad in (PROVENANCE.replace('full', 'prefix'), PROVENANCE.replace('yes', 'no'),
                    PROVENANCE.replace(COMMIT, 'c' * 40), PROVENANCE.replace(APK, 'b' * 64),
                    PROVENANCE + 'commit=' + 'c' * 40 + '\n'):
            with self.assertRaises(ValueError):
                check_provenance(bad, COMMIT, APK)

    def test_only_distinct_installable_identity(self):
        check_manifest(MANIFEST)
        for bad in (MANIFEST.replace('.candidate', ''), MANIFEST.replace('30000', '24400'),
                    MANIFEST.replace('MainActivityStandard', 'Other'),
                    MANIFEST + 'application-debuggable\n'):
            with self.assertRaises(ValueError):
                check_manifest(bad)

    def test_identity_mismatch_names_each_field_and_keeps_gate_closed(self):
        cases = [
            (MANIFEST.replace('.candidate', ''), 'packageName',
             'com.qfremote.android.candidate', 'com.qfremote.android'),
            (MANIFEST.replace('30000', '24400'), 'versionCode', '30000', '24400'),
            (MANIFEST.replace('3.0.0-candidate', '3.0.0'), 'versionName',
             '3.0.0-candidate', '3.0.0'),
            (MANIFEST.replace('MainActivityStandard', 'Other'), 'launchableActivities',
             ['com.qfremote.android.MainActivityStandard'],
             ['com.qfremote.android.Other']),
            (MANIFEST + 'application-debuggable\n', 'debuggable', False, True),
        ]
        for badging, field, expected, actual in cases:
            with self.subTest(field=field):
                with self.assertRaises(ValueError) as caught:
                    check_manifest(badging)
                error = caught.exception
                self.assertEqual(error.code, 'FIELD_CANDIDATE_IDENTITY_MISMATCH')
                self.assertIn(field, [item['field'] for item in error.fields])
                issue = next(item for item in error.fields if item['field'] == field)
                self.assertEqual(issue['expected'], expected)
                self.assertEqual(issue['actual'], actual)
                self.assertIn(field, str(error))
                self.assertNotIn('application-debuggable', error.diagnostic['actual']['launchableActivities'])

    def test_identity_diagnostic_reports_missing_or_displaced_package_fields(self):
        expected, actual, issues = inspect_identity(
            "launchable-activity: name='com.qfremote.android.MainActivityStandard'\n")
        self.assertEqual(expected['versionCode'], '30000')
        self.assertIsNone(actual['packageName'])
        self.assertIsNone(actual['versionCode'])
        self.assertIsNone(actual['versionName'])
        self.assertIn('badgingPrefix', [item['field'] for item in issues])
        self.assertIn('packageName', [item['field'] for item in issues])
        displaced = 'warning: ignored\n' + MANIFEST
        expected, actual, issues = inspect_identity(displaced)
        self.assertEqual(actual['versionName'], '3.0.0-candidate')
        self.assertEqual([item['field'] for item in issues], ['badgingPrefix'])
        with self.assertRaises(ValueError) as caught:
            check_manifest(displaced)
        self.assertEqual(caught.exception.code, 'FIELD_CANDIDATE_IDENTITY_MISMATCH')

    def test_missing_signature_and_swapped_certs_block_output(self):
        check_verification(VERIFY, CERT)
        for bad in (VERIFY.replace('true', 'false'), VERIFY.replace(CERT, 'b' * 64),
                    VERIFY.replace('signers: 1', 'signers: 2'), ''):
            with self.assertRaises(ValueError):
                check_verification(bad, CERT)


if __name__ == '__main__':
    unittest.main(verbosity=2)
