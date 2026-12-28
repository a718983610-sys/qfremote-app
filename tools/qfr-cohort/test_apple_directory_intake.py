from pathlib import Path
import hashlib
import json
from io import BytesIO
import plistlib
import re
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
    ('ProductNativeGatewayTests','testLaterPageConnectionLossRequiresACompleteFreshDirectoryRetry'),
    ('ProductDirectoryFeedbackTests','testVerifiedCountAndDirectoryAnnouncements'),
    ('ProductDirectoryFeedbackTests','testSameNameDeviceRowsKeepDistinctIDsAndReadOnlyAction'),
    ('ProductViewForegroundTests','testSecondBackgroundBeforeOpenPreservesOnlyUnspentProof'),
]
digest=lambda data: hashlib.sha256(data).hexdigest()

app_root=tool.resolve().parents[2]
def current_cancel_markers():
    view=(app_root/'AppleApp/Sources/RemotePanel.swift').read_text()
    feedback=(app_root/'AppleApp/Services/Sources/AppleClientServices/ProductDirectoryFeedback.swift').read_text()
    # Scope the check to the waiting-state button. It now manages VoiceOver
    # focus before calling cancel; the action closure is not a one-line body.
    waiting=view.partition("if model.directoryFeedback == .checking {")[2]
    waiting=waiting.partition("} else if model.busy || model.picture != nil {")[0]
    action=re.search(r'Button\(role: \.cancel\)\s*\{([\s\S]*?)\}\s*label:\s*\{\s*directoryActionLabel\("([^"]+)"\)',waiting)
    if action and not re.search(r"^\s*model\.cancelDirectoryRefresh\(\)\s*$",action.group(1),re.M):
        action=None
    status=re.search(r'case \.cancelled: return "([^"]+)"',feedback)
    if not action or not status:
        raise AssertionError('ordinary directory cancellation wording was not found in app source')
    return action.group(2).encode(),status.group(1).encode()

class Evidence(unittest.TestCase):
    def invoke(self, case=None):
        stream=BytesIO()
        root='Payload/QFRemoteApple.app/'
        state='核对设备时网络不可用或连接已中断。请检查网络后，手动重新核对。'.encode()
        same_name='如果设备同名，请核对名称下方的设备编号。'.encode()
        cancel_label='停止核对设备'.encode()
        cancel_status='已取消设备核对，可重新核对设备。'.encode()
        if case=='current_source': cancel_label,cancel_status=current_cancel_markers()
        if case=='old_cancel_action': cancel_label='取消核对'.encode()
        if case=='old_cancel_status': cancel_status='已取消设备核对，可重新刷新。'.encode()
        with ZipFile(stream,'w') as app:
            app_plist={'CFBundleExecutable':'QFRemoteApple','CFBundleShortVersionString':'3.0.0','CFBundleVersion':'3.0.0','UIDeviceFamily':[1,2]}
            if case=='iphone_only': app_plist['UIDeviceFamily']=[1]
            if case=='missing_device_family': del app_plist['UIDeviceFamily']
            if case=='invalid_device_family': app_plist['UIDeviceFamily']=[True,2]
            if case=='reversed_device_family': app_plist['UIDeviceFamily']=[2,1]
            if case=='old_embedded_version': app_plist['CFBundleShortVersionString']='2.4.4'
            if case=='missing_embedded_build': del app_plist['CFBundleVersion']
            app.writestr(root+'Info.plist',plistlib.dumps(app_plist))
            app.writestr(root+'QFRemoteApple',bytes.fromhex('cffaedfe') + bytes(64) +
                        (b'old app fixture' if case=='old_binary' else state) +
                        (b'' if case=='old_label' else same_name) +
                        (b'' if case=='cancel_in_resource' else cancel_label) +
                        (b'' if case=='no_cancel_status' else cancel_status))
            app.writestr(root+'test-note.txt',state+cancel_label+cancel_status)
        payload=stream.getvalue()
        meta={'gitCommit':identify,'fileName':ipa,'sizeBytes':len(payload),'sha256':digest(payload),
              'classification':'UNSIGNED_PRODUCT_SESSION_BOUNDARY_CANDIDATE','sessionContract':'qfr.product-session.v1',
              'version':'3.0.0','buildNumber':'3.0.0','published':False}
        if case=='wrong_revision':
            meta['gitCommit']='b'*40
        if case=='wrong_app':
            payload=b'bytes from a different candidate'
        lines=[f"Test Case '-[AppleClientServicesTests.{suite} {name}]' passed (0.001 seconds)."
               for suite,name in cases]
        if case=='old_results':
            del lines[2:4]
        lines+=['Executed 6 tests, with 0 failures (0 unexpected) in 0.003 (0.003) seconds']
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
                if case!='no_cancel_log':
                    passes=['PASS: duplicate suppressed; cancel retires old '+event+
                            '; retry completes; idle cancel has no effect' for event in ('success','failure')]
                    if case=='partial_cancel_log': passes=passes[:1]
                    if case=='duplicate_cancel_log': passes.append(passes[0])
                    z.writestr('device-directory-cancel-fixture.log','\n'.join(passes))
            return subprocess.run([sys.executable,str(tool),str(zpath),'--commit',identify,
                '--sha256','0'*64 if case=='wrong_archive' else digest(zpath.read_bytes())],capture_output=True,text=True)

    def test_outer_version_does_not_substitute_for_embedded_app_version(self):
        for case in ('old_embedded_version','missing_embedded_build'):
            with self.subTest(case=case):
                result=self.invoke(case)
                self.assertEqual(result.returncode,1,result.stdout)
                self.assertIn('IPA embedded app version/build mismatch',result.stderr)

    def test_apple_candidate_declares_both_device_families_without_claiming_device_test(self):
        for case in ('iphone_only','missing_device_family','invalid_device_family'):
            with self.subTest(case=case):
                result=self.invoke(case)
                self.assertEqual(result.returncode,1,result.stdout)
                self.assertIn('IPA must declare iPhone and iPad device families',result.stderr)
        valid=self.invoke('reversed_device_family')
        self.assertEqual(valid.returncode,0,valid.stderr)
        self.assertIs(json.loads(valid.stdout)['device_verified'],False)

    def test_swift_result_formats_with_no_device_or_release_claim(self):
        for case in (None,'linux'):
            with self.subTest(case=case):
                r=self.invoke(case);self.assertEqual(r.returncode,0,r.stderr)
                result=json.loads(r.stdout)
                self.assertFalse(result['device_verified'])
                self.assertFalse(result['release_ready'])
                self.assertEqual(len(result['tests']),6)
                self.assertEqual(result['compiled_directory_feedback']['scope'], 'main-executable-text-only')

    def test_actual_ordinary_cancellation_copy_matches_the_receipt_gate(self):
        r=self.invoke('current_source')
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertFalse(json.loads(r.stdout)['device_verified'])

    def test_missing_failed_or_wrong_evidence_rejected(self):
        for case in ('partial_run','skipped','contradictory','failed_suite','wrong_revision','no_log','wrong_app','wrong_archive'):
            with self.subTest(case=case):
                r=self.invoke(case);self.assertNotEqual(r.returncode,0)
                self.assertIn('REJECT:',r.stderr)

    def test_old_compiled_payload_and_old_log_are_not_current_evidence(self):
        for case, expected in (('old_binary','missing compiled directory feedback'),
                               ('old_results','required XCTest'),('old_label','missing compiled same-name device hint')):
            with self.subTest(case=case):
                r=self.invoke(case)
                self.assertNotEqual(r.returncode,0)
                self.assertIn(expected,r.stderr)
                self.assertFalse(r.stdout)

    def test_cancellation_requires_main_binary_and_both_fixture_results(self):
        for case, expected in (('cancel_in_resource','missing compiled directory cancel action'),
                               ('no_cancel_status','missing compiled directory cancel status'),
                               ('old_cancel_action','missing compiled directory cancel action'),
                               ('old_cancel_status','missing compiled directory cancel status'),
                               ('no_cancel_log','missing directory cancel fixture log'),
                               ('partial_cancel_log','directory cancel fixture cases incomplete'),
                               ('duplicate_cancel_log','directory cancel fixture cases incomplete')):
            with self.subTest(case=case):
                r=self.invoke(case)
                self.assertNotEqual(r.returncode,0)
                self.assertIn(expected,r.stderr)
                self.assertFalse(r.stdout)

if __name__=='__main__':
    unittest.main(verbosity=2)
