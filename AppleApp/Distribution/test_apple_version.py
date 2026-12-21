"""Run with python3 test_apple_version.py; fixtures are metadata, not real IPAs."""
import json
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

from check_apple_version import ROOT, verify, version_pair


class VersionContract(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = Path(t.name)
        self.project = Path('AppleApp/QFRemoteApple.xcodeproj/project.pbxproj')
        self.info = Path('AppleApp/Resources/Info.plist')
        for name in (self.project, self.info, Path('version.json')):
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, self.root / name)

    def test_canonical_source(self):
        self.assertEqual(verify(self.root), version_pair(self.root))

    def test_mapping_and_limits(self):
        for build, expected in [(30001,'3.0.1'),(30099,'3.0.99'),(30100,'3.1.0'),(39999,'3.99.99'),(40000,'4.0.0'),(99999999,'9999.99.99')]:
            (self.root/'version.json').write_text(json.dumps({'version':'4.2.7','build':build}))
            self.assertEqual(version_pair(self.root), ('4.2.7',expected))
        for bad in (9999,100000000,True,30000.0,'30000'):
            (self.root/'version.json').write_text(json.dumps({'version':'3.0.0','build':bad}))
            with self.assertRaises(ValueError):
                version_pair(self.root)

    def test_split_target_mismatch(self):
        p = self.root / self.project
        p.write_text(p.read_text().replace('CURRENT_PROJECT_VERSION = ' + version_pair(self.root)[1] + ';', 'CURRENT_PROJECT_VERSION = 1;', 1))
        with self.assertRaises(ValueError):
            verify(self.root)

    def test_plist_literal_fails(self):
        p = self.root / self.info
        p.write_text(p.read_text().replace('$(CURRENT_PROJECT_VERSION)','1'))
        with self.assertRaises(ValueError):
            verify(self.root)

    def measure_fixture(self, ver, build, expect, *, product_required=False, product_marker=None,
                        checkout_required=False, source_sha="synthetic-test-only", embedded_sha=None,
                        platforms=None, executable=b"INERT-FIXTURE-NOT-EXECUTABLE", extra_members=()):
        package = self.root / 'metadata-fixture.ipa'
        out = self.root / 'result'
        p = dict(CFBundleSupportedPlatforms=['iPhoneOS'] if platforms is None else platforms, CFBundleExecutable='FixtureMarker', UIDeviceFamily=[1,2],
                 CFBundleShortVersionString=ver, CFBundleVersion=build, MinimumOSVersion='16.0')
        if product_marker is not None:
            p['QFRProductSessionContract'] = product_marker
        if embedded_sha is not None:
            p['QFRSourceRevision'] = embedded_sha
        with zipfile.ZipFile(package,'w') as z:
            z.writestr('Payload/F.app/Info.plist',plistlib.dumps(p,fmt=plistlib.FMT_BINARY))
            z.writestr('Payload/F.app/FixtureMarker', executable)
            for name, contents in extra_members:
                z.writestr(name, contents)
        args = [sys.executable, str(ROOT/'AppleApp/Distribution/measure_unsigned_ipa.py'), str(package), str(out), source_sha]
        if product_required:
            args.append('--require-product-session-v1')
        if checkout_required:
            args.append('--verify-checkout')
        result = subprocess.run(args, cwd=self.root, capture_output=True)
        self.assertEqual(result.returncode == 0, expect, result.stderr.decode())
        self.assertEqual(out.exists(),expect)
        if expect:
            data = json.loads((out/'ipa-metadata.json').read_text())
            self.assertEqual((data['version'],data['buildNumber']), (ver,build))
            self.assertFalse(data['published'])
            if checkout_required:
                self.assertEqual(data['sourceRevisionEvidence'], 'CHECKOUT_AND_EMBEDDED_MARKER_MATCH')
                self.assertEqual(data['gitCommit'], source_sha)
                self.assertEqual(data['embeddedSourceRevision'], source_sha)
            self.assertEqual(data['altStoreDeviceRecognition'],'NOT_RUN')
            if product_required:
                self.assertEqual(data['sessionContract'], 'qfr.product-session.v1')
                self.assertEqual(data['legacyArchiveEvidence'], 'NO_KNOWN_MARKERS_IN_MEASURED_IPA')
                self.assertEqual(data['productGateway'], 'NOT_IMPLEMENTED')
                self.assertEqual(data['productGatewayEvidence'], 'NOT_MEASURED_BY_ARCHIVE_CHECK')
                self.assertEqual(data['nativeAuthorityEvidence'], 'NOT_MEASURED_BY_ARCHIVE_CHECK')
            else:
                self.assertEqual(data['classification'], 'UNSIGNED_VALIDATION_CANDIDATE')

    def test_actual_measurement_entry_correct(self):
        self.measure_fixture(*version_pair(ROOT), True)

    def test_product_ipa_requires_actual_embedded_marker(self):
        for invalid in (None, 'qfr.legacy.mesh.v1', 'qfr.product-session.v2', '$(QFR_PRODUCT_SESSION_CONTRACT)'):
            with self.subTest(marker=invalid):
                self.measure_fixture(*version_pair(ROOT), False, product_required=True, product_marker=invalid)
        self.measure_fixture(*version_pair(ROOT), True, product_required=True, product_marker='qfr.product-session.v1')

    def test_product_receipt_requires_the_same_archive_to_pass_native_payload_scan(self):
        for inputs in (
            {"platforms": ["iPhoneOS", "iPhoneSimulator"]},
            {"executable": b""},
            {"extra_members": [("Payload/F.app/PlugIns/F.appex/Info.plist", b"fixture")]},
            {"extra_members": [("Payload/F.app/help.svg", "<svg>MeshCentral</svg>".encode("utf-16be"))]},
        ):
            with self.subTest(inputs=inputs):
                self.measure_fixture(*version_pair(ROOT), False, product_required=True,
                                     product_marker='qfr.product-session.v1', **inputs)

    def test_checkout_receipt_requires_matching_head_and_archived_marker(self):
        head = subprocess.check_output(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], text=True).strip()
        version = version_pair(ROOT)
        for claimed, embedded in [(head, None), (head, '1'*40), ('1'*40, '1'*40)]:
            with self.subTest(claim=claimed, marker=embedded):
                self.measure_fixture(*version, False, checkout_required=True,
                                     source_sha=claimed, embedded_sha=embedded)
        self.measure_fixture(*version, True, checkout_required=True,
                             source_sha=head, embedded_sha=head)

    def test_actual_measurement_entry_old_preview(self):
        self.measure_fixture(version_pair(ROOT)[0], '1', False)

    def test_actual_measurement_entry_wrong_marketing(self):
        self.measure_fixture('0.0.0', version_pair(ROOT)[1], False)


if __name__ == '__main__':
    unittest.main(verbosity=2)
