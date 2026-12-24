"""Negative checks for a separately identified, ephemeral Android APK."""
import unittest
from android_field_candidate import check_manifest, check_provenance, check_verification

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

    def test_missing_signature_and_swapped_certs_block_output(self):
        check_verification(VERIFY, CERT)
        for bad in (VERIFY.replace('true', 'false'), VERIFY.replace(CERT, 'b' * 64),
                    VERIFY.replace('signers: 1', 'signers: 2'), ''):
            with self.assertRaises(ValueError):
                check_verification(bad, CERT)


if __name__ == '__main__':
    unittest.main(verbosity=2)
