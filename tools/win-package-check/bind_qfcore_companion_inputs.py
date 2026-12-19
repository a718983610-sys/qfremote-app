"""Same-run build input / extracted artifact continuity, not signer or owner approval."""
from hashlib import file_digest
import json
import re

MEMBERS = {
    'windows/lea/QFRLEA.exe': 'lea/qfrlea.exe',
    'windows/privacy-lock/app/QFLockService.exe': 'lock/app/qflockservice.exe',
    'windows/privacy-lock/app/qf-lockctl.exe': 'lock/app/qf-lockctl.exe',
}

def unique(pairs):
    values = {}
    for name, value in pairs:
        if name in values:
            raise ValueError('duplicate prebuild receipt field')
        values[name] = value
    return values

def load_expected(receipt, revision):
    if not isinstance(revision, str) or not re.fullmatch(r'[0-9a-f]{40}', revision):
        raise ValueError('full checkout revision required')
    with receipt.open('rb') as f:
        raw = f.read(65537)
    if len(raw) > 65536:
        raise ValueError('prebuild receipt too large')
    data = json.loads(raw, object_pairs_hook=unique)
    if not isinstance(data, dict) or data.get('status') != 'PREBUILD_OK' or data.get('revision') != revision:
        raise ValueError('prebuild receipt is blocked, missing revision, or from another checkout')
    rows = data.get('companions')
    if not isinstance(rows, list) or len(rows) != len(MEMBERS):
        raise ValueError('prebuild receipt requires exactly three companion records')
    expected = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get('path'), str):
            raise ValueError('invalid prebuild companion row')
        name = MEMBERS.get(row['path'])
        size, sha = row.get('bytes'), row.get('sha256')
        if (name is None or name in expected or type(size) is not int or not 0 < size <= 64 << 20
                or not isinstance(sha, str) or not re.fullmatch(r'[0-9a-f]{64}', sha)
                or row.get('architecture') != 'AMD64/PE32+' or row.get('status') != 'NO_KNOWN_MARKERS'
                or row.get('markers') != []):
            raise ValueError('invalid, duplicate, or unapproved-format prebuild companion row')
        expected[name] = (size, sha)
    return expected

def verify_extracted(expected, member, path):
    size, sha = expected[member]
    with path.open('rb') as f:
        if f.seek(0, 2) != size:
            raise ValueError(f'{member}: extracted size differs from the prebuild input')
        f.seek(0)
        if file_digest(f, 'sha256').hexdigest() != sha:
            raise ValueError(f'{member}: extracted SHA-256 differs from the prebuild input')
    return {'member': member, 'bytes': size, 'sha256': sha}
