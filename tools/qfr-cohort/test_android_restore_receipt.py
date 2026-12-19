import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

tool=Path(__file__).with_name('verify_android_restore_receipt.py')
revision='a'*40
artifact='QFRemote-v3.0.0-QFCore-Identity-UNSIGNED-aaaaaaa.apk'
receipt_name='readonly-restore-status.json'
missing=['lib/app/session/qf_readonly_foreground.dart','lib/app/session/qf_readonly_lifecycle.dart']
digest=lambda b: hashlib.sha256(b).hexdigest()
def encode(value):
    return (json.dumps(value)+'\n').encode()

class RestoreReceiptTests(unittest.TestCase):
    def check(self, change=None):
        payload=b'synthetic fixture bytes; no runnable APK'
        receipt=dict(schema='qfr.android.readonly-restore-stage.v1',scope='standalone-foreground-helper-pair',
             revision=revision,sources='incomplete',missing=missing.copy(),product_restore_verified=False,
             reason='RESTORE_SOURCE_MISSING')
        if change=='source_only':
            receipt.update(sources='present',missing=[],reason='PRODUCT_WIRING_UNVERIFIED')
        if change=='wrong_revision':
            receipt.update(revision='b'*40)
        if change=='false_positive':
            receipt.update(product_restore_verified=True)
        if change=='bad_scope':
            receipt.update(scope='actual-app')
        note=encode(receipt)
        channel=dict(commit=revision,version='3.0.0',build=30000,artifact=artifact,
                    channel='qfcore-identity-candidate-unsigned-not-for-release',
                    engine='qfr.product-session.v1',native_authority='not_injected',
                    readonly_restore_verified=False,readonly_restore_receipt_sha256=digest(note))
        ident=dict(artifact=artifact,bytes=len(payload),sha256=digest(payload))
        if change=='modified_receipt':
            note+=b'\n'
        if change=='modified_payload':
            payload=payload[:-1]+b'!'
        with tempfile.TemporaryDirectory() as folder:
            archive=Path(folder)/'candidate.zip'
            with ZipFile(archive,'w') as z:
                z.writestr('build-channel.json',encode(channel))
                z.writestr('apk-identity.json',encode(ident))
                z.writestr(artifact,payload)
                if change!='missing':
                    z.writestr(receipt_name,note)
            return subprocess.run([sys.executable,str(tool),str(archive),'--commit',revision,
                 '--sha256','0'*64 if change=='wrong_outer_sha' else digest(archive.read_bytes())],
                 capture_output=True,text=True)

    def test_present_and_incomplete_never_claim_restore_or_release(self):
        for mode in (None,'source_only'):
            with self.subTest(mode=mode):
                r=self.check(mode)
                self.assertEqual(r.returncode,0,r.stderr)
                data=json.loads(r.stdout)
                self.assertIs(data['product_restore_verified'],False)
                self.assertIs(data['release_ready'],False)

    def test_inconsistent_or_absent_artifact_evidence_rejected(self):
        for mode in ('missing','wrong_revision','false_positive','bad_scope','modified_receipt','modified_payload','wrong_outer_sha'):
            with self.subTest(mode=mode):
                r=self.check(mode)
                self.assertNotEqual(r.returncode,0)
                self.assertIn('REJECT:',r.stderr)

if __name__=='__main__':
    unittest.main(verbosity=2)
