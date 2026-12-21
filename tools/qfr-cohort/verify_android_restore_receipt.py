"""Offline Android artifact intake. Validates a staging receipt, not device behavior."""
import argparse
import hashlib
import json
from pathlib import Path
import re
from zipfile import BadZipFile, ZipFile

HEX = re.compile(r'[0-9a-f]{64}')
COMMIT = re.compile(r'[0-9a-f]{40}')
SIDECAR = 'readonly-restore-status.json'
LEGACY_EXPECTED = [
    'lib/app/session/qf_readonly_foreground.dart',
    'lib/app/session/qf_readonly_lifecycle.dart',
]

NATIVE_EXPECTED = [
    'lib/main_qfcore.dart',
    'lib/ui/product_native_page.dart',
    'lib/app/session/qf_native_product_contract.dart',
    'lib/app/session/qf_native_software_port.dart',
]

def require(ok, message):
    if not ok:
        raise ValueError(message)

def unique(pairs):
    obj = {}
    for key, value in pairs:
        require(key not in obj, 'duplicate JSON field')
        obj[key] = value
    return obj

def small_json(archive, member):
    require(member in archive.namelist(), f'missing {member}')
    require(0 < archive.getinfo(member).file_size <= 16384, f'invalid {member} size')
    raw = archive.read(member)
    try:
        obj = json.loads(raw.decode('utf-8'), object_pairs_hook=unique)
    except RecursionError as exc:
        raise ValueError(f'{member} JSON nested too deeply') from exc
    pending = [(obj, 0)]
    while pending:
        value, depth = pending.pop()
        require(depth <= 32, f'{member} JSON nested too deeply')
        if isinstance(value, dict):
            pending.extend((child, depth + 1) for child in value.values())
        elif isinstance(value, list):
            pending.extend((child, depth + 1) for child in value)
    require(isinstance(obj, dict), f'{member} must be an object')
    return obj, raw

def verify(path, revision, checksum):
    require(COMMIT.fullmatch(revision) and HEX.fullmatch(checksum), 'expected full commit and archive SHA-256')
    require(0 < path.stat().st_size <= 128 * 1024**2, 'archive outside size limits')
    with path.open('rb') as stream:
        require(hashlib.file_digest(stream, 'sha256').hexdigest() == checksum, 'archive SHA-256 mismatch')
        stream.seek(0)
        with ZipFile(stream) as archive:
            names = archive.namelist()
            require(len(names) == len(set(names)) <= 64, 'ambiguous archive members')
            expected = f'QFRemote-v3.0.0-QFCore-Identity-UNSIGNED-{revision[:7]}.apk'
            channel, _ = small_json(archive, 'build-channel.json')
            require(channel.get('commit') == revision, 'build channel revision mismatch')
            note, raw = small_json(archive, SIDECAR)
            require(channel.get('readonly_restore_receipt_sha256') == hashlib.sha256(raw).hexdigest(),
                    'restore receipt SHA-256 mismatch')
            schema = note.get('schema')
            common = {'schema','scope','revision','sources','missing','product_restore_verified','reason'}
            if schema == 'qfr.android.readonly-restore-stage.v1':
                fields, scope, paths = common, 'standalone-foreground-helper-pair', LEGACY_EXPECTED
                absent_reason, present_reason = 'RESTORE_SOURCE_MISSING', 'PRODUCT_WIRING_UNVERIFIED'
            elif schema == 'qfr.android.readonly-restore-stage.v2':
                fields, scope, paths = common | {'source_sha256'}, 'native-product-view-source', NATIVE_EXPECTED
                absent_reason, present_reason = 'NATIVE_SOURCE_MISSING', 'NATIVE_RUNTIME_UNVERIFIED'
            else:
                raise ValueError('unsupported restore receipt schema')
            require(set(note) == fields and note['scope'] == scope and note['revision'] == revision,
                    'restore scope or revision mismatch')
            missing = note['missing']
            require(isinstance(missing, list) and missing == [name for name in paths if name in missing],
                    'unexpected missing source list')
            if schema.endswith('.v2'):
                sources = note['source_sha256']
                require(isinstance(sources, dict) and set(sources) == set(paths).difference(missing) and
                        all(isinstance(value, str) and HEX.fullmatch(value) for value in sources.values()),
                        'source digest inventory does not match the reported native paths')
            condition = ('incomplete',absent_reason) if missing else ('present',present_reason)
            require((note['sources'],note['reason']) == condition and note['product_restore_verified'] is False and
                    channel.get('readonly_restore_verified') is False, 'restore claim is not valid staging evidence')
            require(type(channel.get('build')) is int and
                    (channel.get('artifact'),channel.get('version'),channel.get('build'),channel.get('channel'),
                    channel.get('engine'),channel.get('native_authority')) ==
                    (expected,'3.0.0',30000,'qfcore-identity-candidate-unsigned-not-for-release',
                     'qfr.product-session.v1','not_injected'), 'wrong candidate role')
            require([name for name in names if name.lower().endswith('.apk')] == [expected], 'unexpected APK member')
            ident, _ = small_json(archive, 'apk-identity.json')
            size = archive.getinfo(expected).file_size
            require(ident.get('artifact') == expected and type(ident.get('bytes')) is int and
                    0 < size <= 96*1024**2 and size == ident['bytes'], 'APK size or name mismatch')
            with archive.open(expected) as apk:
                require(ident.get('sha256') == hashlib.file_digest(apk, 'sha256').hexdigest(), 'APK SHA-256 mismatch')
    return {'source_revision':revision,'scope':scope,'source_status':note['sources'],
            'helper_source_status':note['sources'] if schema.endswith('.v1') else None,'missing':missing,
            'product_restore_verified':False,'release_ready':False,'classification':'staging-receipt-only'}

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('archive', type=Path)
    p.add_argument('--commit', required=True)
    p.add_argument('--sha256', required=True)
    a = p.parse_args()
    try:
        print(json.dumps(verify(a.archive,a.commit,a.sha256),sort_keys=True))
    except (OSError, ValueError, RuntimeError, NotImplementedError, BadZipFile) as exc:
        p.exit(1,f'REJECT: {exc}\n')

if __name__ == '__main__':
    main()
