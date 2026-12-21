"""Match reviewed Windows evidence to the exact checkout and external digest pins.

Read-only identity and attested-outcome check. No installer, remote call, signing,
receipt generation or release approval. See docs/release/candidate-policy.md.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from verify_candidate_artifacts import hashfile

ROOT = Path(__file__).resolve().parents[2]
CASES = frozenset(('install', 'upgrade', 'uninstall', 'cross_account_uac', 'rollback'))
INSTALLER_PIN = 'QFR_WINDOWS_INSTALLER_SHA256'
EMPTY_SHA256 = hashlib.sha256(b'').hexdigest()


def _object(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError('duplicate field in Windows acceptance JSON')
        obj[key] = value
    return obj


def _fields(obj, required, label):
    if not isinstance(obj, dict):
        raise ValueError(label + ' must be a JSON object')
    missing = required - obj.keys()
    if missing:
        raise ValueError(label + ' missing ' + ', '.join(sorted(missing)))
    if obj.keys() != required:
        raise ValueError(label + ' has unexpected fields')


def _candidate(value):
    if not isinstance(value, str) or not re.fullmatch('[0-9a-f]{40}', value) or value == '0' * 40:
        raise ValueError('invalid candidate SHA: expected a full nonzero commit ID')


def _digest(value, label):
    if not isinstance(value, str) or not re.fullmatch('[0-9a-f]{64}', value):
        raise ValueError(label + ': missing or malformed SHA-256')
    if value in ('0' * 64, EMPTY_SHA256):
        raise ValueError(label + ': zero or empty-file SHA-256 is not evidence')
    return value


def check(raw, pin, sha, *, installer_sha256=None):
    """Validate external pins, never deriving their expected values from the report."""
    _candidate(sha)
    if not raw:
        # Keep the existing offline source-check negative control exact.
        raise ValueError('no matching independently pinned acceptance record')
    if not isinstance(raw, str):
        raise ValueError('expected compact Windows acceptance JSON')
    if len(raw) > 8192:
        raise ValueError('expected compact Windows acceptance JSON (max 8192 UTF-8 bytes)')
    try:
        wire = raw.encode('utf-8')
    except UnicodeEncodeError as exc:
        raise ValueError('Windows acceptance JSON must be valid UTF-8') from exc
    if len(wire) > 8192:
        raise ValueError('expected compact Windows acceptance JSON (max 8192 UTF-8 bytes)')
    if _digest(pin, 'QFR_WINDOWS_ACCEPTANCE_PIN') != hashlib.sha256(wire).hexdigest():
        raise ValueError('acceptance JSON does not match independent record pin')
    try:
        doc = json.loads(raw, object_pairs_hook=_object)
    except (json.JSONDecodeError, RecursionError) as exc:
        raise ValueError('malformed Windows acceptance JSON') from exc
    _fields(doc, {'candidate_sha', 'installer_sha256', 'bom_sha256', 'cases'}, 'acceptance')
    _candidate(doc['candidate_sha'])
    if doc['candidate_sha'] != sha:
        raise ValueError('acceptance candidate_sha does not match checked-out commit')
    _fields(doc['cases'], CASES, 'cases')

    installer = _digest(doc['installer_sha256'], 'installer_sha256')
    if installer != _digest(installer_sha256, f'independent Windows installer ({INSTALLER_PIN} in CI)'):
        raise ValueError('installer_sha256 does not match independently identified installer')
    bom = _digest(doc['bom_sha256'], 'bom_sha256')
    if installer == bom:
        raise ValueError('installer and BOM must have distinct identities')
    seen = {installer, bom}
    for case in sorted(CASES):
        record = doc['cases'][case]
        _fields(record, {'result', 'raw_receipt_sha256'}, case)
        if record['result'] != 'PASS':
            raise ValueError(case + ' not passed')
        digest = _digest(record['raw_receipt_sha256'], case + '.raw_receipt_sha256')
        if digest in seen:
            raise ValueError(case + ' requires a distinct raw receipt')
        seen.add(digest)
    return doc


def check_environment(sha, *, installer_sha256):
    return check(os.environ.get('QFR_WINDOWS_ACCEPTANCE_JSON'),
                 os.environ.get('QFR_WINDOWS_ACCEPTANCE_PIN'), sha,
                 installer_sha256=installer_sha256)


def check_source_files(doc, bom_path, receipts):
    """Re-hash original sealed files offline. Never print or parse their contents."""
    def match(path, digest, flag):
        if path is None or not path.is_file():
            raise ValueError(flag + ': missing sealed evidence file')
        if hashfile(path) != digest:
            raise ValueError(flag + ': file differs from pinned Windows evidence')

    match(bom_path, doc['bom_sha256'], '--windows-bom')
    for case in sorted(CASES):
        flag = '--windows-' + case.replace('_', '-') + '-receipt'
        match(receipts.get(case), doc['cases'][case]['raw_receipt_sha256'], flag)


def main():
    sha = os.environ.get('GITHUB_SHA')
    _candidate(sha)
    head = subprocess.check_output(['git', 'rev-parse', '--verify', 'HEAD^{commit}'],
                                   cwd=ROOT, text=True).strip()
    if sha != head:
        raise ValueError('GITHUB_SHA does not match the checked-out commit')
    check_environment(head, installer_sha256=os.environ.get(INSTALLER_PIN))
    print('Pinned Windows evidence identities and reported outcomes match this checkout; '
          'not a runtime retest or release approval.')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit('WINDOWS EVIDENCE BLOCKED: ' + str(exc))
