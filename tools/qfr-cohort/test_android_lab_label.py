"""Exercise the lab artifact label using non-installable fixture bytes."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[2]
SCRIPT=ROOT/'tools/qfr-cohort/write-android-lab-label.py'

class LabLabel(unittest.TestCase):
    def test_inventory_matches_bytes_and_does_not_claim_acceptance(self):
        with tempfile.TemporaryDirectory() as temp:
            base=Path(temp)
            apk=base/'QFRemote-3.0.0-QFCore-LAB-debug.apk'
            apk.write_bytes(b'not an APK, evidence fixture')
            badging=base/'badging.txt'
            badging.write_text("package: name='com.qfremote.android.qfcorelab' versionCode='30000' versionName='3.0.0'\napplication-debuggable\n")
            command=[sys.executable,str(SCRIPT),str(apk),str(badging),'a'*40]
            ok=subprocess.run(command,capture_output=True,text=True)
            self.assertEqual(ok.returncode,0,ok.stderr)
            report=json.loads(ok.stdout)
            self.assertEqual(report['scope'],'debug-lab-only')
            self.assertEqual(report['revision'],'a'*40)
            self.assertEqual(report['package_id'],'com.qfremote.android.qfcorelab')
            self.assertEqual(report['apk_sha256'],hashlib.sha256(apk.read_bytes()).hexdigest())
            self.assertEqual(report['apk_bytes'],apk.stat().st_size)
            for flag in ('ordinary_candidate_ready','device_verified','release_ready'):
                self.assertIs(report[flag],False)
            original=badging.read_text()
            for mutated in [
                original.replace('.qfcorelab',''),
                original.replace('application-debuggable',''),
                original*2,
            ]:
                with self.subTest(badging=mutated):
                    badging.write_text(mutated)
                    bad=subprocess.run(command,capture_output=True,text=True)
                    self.assertEqual(bad.returncode,2,bad.stderr)
                    self.assertEqual(bad.stdout,'')

    def test_refuses_a_lab_package_named_like_an_ordinary_download(self):
        with tempfile.TemporaryDirectory() as temp:
            base=Path(temp)
            badging=base/'badging.txt'
            badging.write_text("package: name='com.qfremote.android.qfcorelab' versionCode='30000' versionName='3.0.0'\napplication-debuggable\n")
            for name in ('QFRemote-v3.0.0.apk','QFRemote-2.4.4-QFCore-LAB-debug.apk',
                         'QFRemote-3.0.0-QFCore-LAB-debug.apk.zip'):
                with self.subTest(name=name):
                    apk=base/name
                    apk.write_bytes(b'inert fixture')
                    r=subprocess.run([sys.executable,str(SCRIPT),str(apk),str(badging),'a'*40],
                                     capture_output=True,text=True)
                    self.assertEqual(r.returncode,2)
                    self.assertEqual(r.stdout,'')
                    self.assertIn('lab filename must match',r.stderr)

    def test_workflow_packs_label_with_its_apk_but_not_with_ordinary_evidence(self):
        lab, ordinary=(ROOT/'.github/workflows/android-qfcore-lab-debug.yml').read_text().split('  identity_candidate:\n',1)
        self.assertIn('write-android-lab-label.py',lab)
        self.assertIn('> LAB-ONLY.json',lab)
        self.assertIn('readonly-restore-status.json LAB-ONLY.json > MANIFEST.sha256',lab)
        self.assertLess(lab.index('> LAB-ONLY.json'),lab.index('actions/upload-artifact@'))
        self.assertNotIn('LAB-ONLY.json',ordinary)
