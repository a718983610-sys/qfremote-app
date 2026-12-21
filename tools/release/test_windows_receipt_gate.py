"""Synthetic only. No product binaries, production receipts, keys or UAC interactions."""
import copy
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import windows_receipt_gate as gate


def digest(data):
    return hashlib.sha256(data.encode('utf-8')).hexdigest()


INSTALLER = digest('SYNTHETIC inert installer name')
BOM = 'SYNTHETIC BOM text'
RECEIPTS = {k: 'SYNTHETIC inert text: ' + k for k in ('install', 'upgrade', 'uninstall', 'cross_account_uac', 'rollback')}
SHA = '1234567890' * 4


def fixture(sha=SHA):
    return {
        'candidate_sha': sha, 'installer_sha256': INSTALLER, 'bom_sha256': digest(BOM),
        'cases': {k: {'result': 'PASS', 'raw_receipt_sha256': digest(v)} for k, v in RECEIPTS.items()},
    }


def validate(doc, *, installer=INSTALLER):
    raw = json.dumps(doc)
    return gate.check(raw, digest(raw), SHA, installer_sha256=installer)


class SyntheticEvidence(unittest.TestCase):
    def test_valid_shape_and_independent_pins(self):
        doc = fixture()
        self.assertEqual(validate(doc), doc)
        raw = json.dumps(doc)
        for pin in (None, '0' * 64, digest(raw + ' ')):
            with self.subTest(pin=pin), self.assertRaisesRegex(ValueError, 'PIN|record pin'):
                gate.check(raw, pin, SHA, installer_sha256=INSTALLER)
        for expected in (None, '', digest('different synthetic installer')):
            with self.subTest(expected=expected), self.assertRaisesRegex(ValueError, 'installer'):
                validate(doc, installer=expected)

    def test_commit_and_install_identity(self):
        for sha in (None, SHA[:7], '0' * 40, 'f' * 40):
            with self.subTest(sha=sha), self.assertRaisesRegex(ValueError, 'candidate'):
                validate(fixture(sha))
        with self.assertRaisesRegex(ValueError, 'installer_sha256'):
            validate({**fixture(), 'installer_sha256': digest('another synthetic EXE')})

    def test_strict_document(self):
        raw = json.dumps(fixture())
        for invalid in ('[', 'null', '{}', '[]', ' ' * 8193, raw.replace('"result":', '"result":"PASS","result":', 1)):
            with self.subTest(length=len(invalid)), self.assertRaises(ValueError):
                gate.check(invalid, digest(invalid), SHA, installer_sha256=INSTALLER)
        for change in ({'cases': []}, {'_pending': False}, {'cases': {**fixture()['cases'], 'unknown': {}}}):
            with self.assertRaises(ValueError):
                validate({**fixture(), **change})
        for key in fixture():
            doc = fixture()
            del doc[key]
            with self.assertRaisesRegex(ValueError, key):
                validate(doc)

    def test_wire_limit_counts_utf8_bytes_before_processing_evidence(self):
        raw = json.dumps({**fixture(), "note": "测" * 3000}, ensure_ascii=False)
        self.assertLess(len(raw), 8192)
        self.assertGreater(len(raw.encode("utf-8")), 8192)
        with self.assertRaisesRegex(ValueError, "8192 UTF-8 bytes"):
            gate.check(raw, digest(raw), SHA, installer_sha256=INSTALLER)

    @unittest.skipUnless(os.name == "posix", "surrogateescape environment test uses POSIX")
    def test_invalid_utf8_has_a_clean_evidence_error(self):
        with self.assertRaisesRegex(ValueError, "Windows acceptance JSON must be valid UTF-8") as err:
            gate.check("invalid:" + chr(0xdcff), "a" * 64, SHA, installer_sha256=INSTALLER)
        self.assertNotIsInstance(err.exception, UnicodeError)

    def test_each_case_must_pass_and_supply_a_receipt(self):
        for case in RECEIPTS:
            doc = fixture()
            del doc['cases'][case]
            with self.assertRaisesRegex(ValueError, case):
                validate(doc)
            for result in ('SKIPPED', 'NOT_RUN', 'FAIL', 'pass', True, None):
                doc = fixture()
                doc['cases'][case]['result'] = result
                with self.subTest(case=case, result=result), self.assertRaisesRegex(ValueError, case):
                    validate(doc)
            for record in (None, [], {'result': 'PASS'}, {'result': 'PASS', 'raw_receipt_sha256': INSTALLER}):
                doc = fixture()
                doc['cases'][case] = record
                with self.assertRaisesRegex(ValueError, case):
                    validate(doc)

    def test_old_three_case_receipt_cannot_clear_windows_lifecycle(self):
        doc = fixture()
        doc['cases'] = {k: doc['cases'][k] for k in ('install', 'cross_account_uac', 'rollback')}
        with self.assertRaisesRegex(ValueError, 'missing uninstall, upgrade'):
            validate(doc)

    def test_digest_constraints_and_reused_identities(self):
        for invalid in (True, 1, [], None, 'ab', '0' * 64, 'A' * 64, digest(''), digest('a') + '\n'):
            for key in ('installer_sha256', 'bom_sha256', 'raw_receipt_sha256'):
                doc = fixture()
                target = doc['cases']['install'] if key == 'raw_receipt_sha256' else doc
                target[key] = invalid
                with self.subTest(key=key, invalid=invalid), self.assertRaisesRegex(ValueError, key):
                    validate(doc)
        doc = fixture()
        doc['cases']['install'] = copy.copy(doc['cases']['rollback'])
        with self.assertRaisesRegex(ValueError, 'distinct'):
            validate(doc)
        with self.assertRaisesRegex(ValueError, 'distinct'):
            validate({**fixture(), 'bom_sha256': INSTALLER})

    def test_original_files_required_and_matched_byte_for_byte(self):
        with tempfile.TemporaryDirectory() as temp:
            paths = {k: Path(temp) / k for k in ('bom', *RECEIPTS)}
            content = {'bom': BOM, **RECEIPTS}
            for k, path in paths.items():
                path.write_bytes(content[k].encode())
            doc = validate(fixture())
            gate.check_source_files(doc, paths['bom'], paths)
            for k, path in paths.items():
                path.unlink()
                with self.subTest(k=k), self.assertRaisesRegex(ValueError, 'missing sealed evidence'):
                    gate.check_source_files(doc, paths['bom'], paths)
                path.write_bytes(b'changed synthetic data')
                with self.subTest(k=k), self.assertRaisesRegex(ValueError, 'differs'):
                    gate.check_source_files(doc, paths['bom'], paths)
                path.write_bytes(content[k].encode())
            with self.assertRaisesRegex(ValueError, '--windows-bom'):
                gate.check_source_files(doc, None, paths)

    def test_cli_on_disposable_synthetic_checkout(self):
        # Keep even the in-memory synthetic successful report unrelated to any product commit.
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            script = root / 'tools/release/windows_receipt_gate.py'
            script.parent.mkdir(parents=True)
            for name in (script.name, 'verify_candidate_artifacts.py'):
                shutil.copyfile(Path(__file__).with_name(name), script.parent / name)
            env = {k: v for k, v in os.environ.items() if k in ('PATH', 'SystemRoot', 'SYSTEMROOT', 'TMP', 'TEMP')}

            def git(*args):
                return subprocess.check_output(['git', *args], cwd=root, env=env, text=True).strip()

            git('init', '-q')
            git('-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid',
                'commit', '--allow-empty', '-qm', 'Synthetic only; not a product checkout')
            env['GITHUB_SHA'] = git('rev-parse', 'HEAD')

            def invoke():
                return subprocess.run([sys.executable, '-B', script], cwd=root, env=env,
                                      text=True, capture_output=True)

            missing = invoke()
            self.assertEqual(missing.returncode, 1)
            self.assertEqual(missing.stderr.strip(),
                             'WINDOWS EVIDENCE BLOCKED: no matching independently pinned acceptance record')
            raw = json.dumps(fixture(env['GITHUB_SHA']))
            env.update(QFR_WINDOWS_ACCEPTANCE_JSON=raw, QFR_WINDOWS_ACCEPTANCE_PIN=digest(raw))
            self.assertIn('independent Windows installer', invoke().stderr)
            env['QFR_WINDOWS_INSTALLER_SHA256'] = INSTALLER
            valid = invoke()
            self.assertEqual(valid.returncode, 0, valid.stderr)
            self.assertIn('not a runtime retest', valid.stdout)
            env['GITHUB_SHA'] = SHA
            self.assertIn('checked-out commit', invoke().stderr)


if __name__ == '__main__':
    unittest.main()
