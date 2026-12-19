from pathlib import Path
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

tool=Path(__file__).with_name('verify_apple_directory_intake.py')
identify='a'*40
ipa='QFRemoteApple-product-session-v1-unsigned.ipa'
cases=[
    ('ProductDirectoryFeedbackTests','testNativeTransportTimeoutGetsDistinctRetryState'),
    ('ProductNativeGatewayTests','testLaterPageTimeoutRequiresACompleteFreshDirectoryRetry'),
    ('ProductViewForegroundTests','testSecondBackgroundBeforeOpenPreservesOnlyUnspentProof'),
]
digest=lambda data: hashlib.sha256(data).hexdigest()

class Evidence(unittest.TestCase):
    def invoke(self, case=None):
        payload=b'not an installable IPA: offline fixture'
        meta={'gitCommit':identify,'fileName':ipa,'sizeBytes':len(payload),'sha256':digest(payload),
              'classification':'UNSIGNED_PRODUCT_SESSION_BOUNDARY_CANDIDATE','sessionContract':'qfr.product-session.v1',
              'version':'3.0.0','buildNumber':'3.0.0','published':False}
        if case=='wrong_revision':
            meta['gitCommit']='b'*40
        if case=='wrong_app':
            payload=b'bytes from a different candidate'
        lines=[f"Test Case '-[AppleClientServicesTests.{suite} {name}]' passed (0.001 seconds)."
               for suite,name in cases]
        lines+=['Executed 3 tests, with 0 failures (0 unexpected) in 0.003 (0.003) seconds']
        if case=='linux':
            lines=[f"Test Case '{suite}.{name}' passed (0.001 seconds)." for suite,name in cases]+lines[-1:]
        if case=='skipped':
            lines[1]=lines[1].replace('passed','skipped')
        if case=='contradictory':
            lines.append(lines[0].replace('passed','failed'))
        if case=='failed_suite':
            lines[-1]=lines[-1].replace('0 failures','1 failure')
        if case=='partial_run':
            lines=lines[:1]+lines[-1:]
        with tempfile.TemporaryDirectory() as d:
            zpath=Path(d)/'candidate.zip'
            with ZipFile(zpath,'w') as z:
                z.writestr(ipa,payload)
                z.writestr('ipa-metadata.json',json.dumps(meta))
                if case!='no_log':
                    z.writestr('device-directory-feedback-tests.log','\n'.join(lines))
            return subprocess.run([sys.executable,str(tool),str(zpath),'--commit',identify,
                '--sha256','0'*64 if case=='wrong_archive' else digest(zpath.read_bytes())],capture_output=True,text=True)

    def test_swift_result_formats_with_no_device_or_release_claim(self):
        for case in (None,'linux'):
            with self.subTest(case=case):
                r=self.invoke(case);self.assertEqual(r.returncode,0,r.stderr)
                result=json.loads(r.stdout)
                self.assertFalse(result['device_verified'])
                self.assertFalse(result['release_ready'])
                self.assertEqual(len(result['tests']),3)

    def test_missing_failed_or_wrong_evidence_rejected(self):
        for case in ('partial_run','skipped','contradictory','failed_suite','wrong_revision','no_log','wrong_app','wrong_archive'):
            with self.subTest(case=case):
                r=self.invoke(case);self.assertNotEqual(r.returncode,0)
                self.assertIn('REJECT:',r.stderr)

if __name__=='__main__':
    unittest.main(verbosity=2)
