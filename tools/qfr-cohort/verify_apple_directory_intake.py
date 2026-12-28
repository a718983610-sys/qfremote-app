"""Offline check for the Apple candidate directory/restore test evidence."""
import argparse
import hashlib
from pathlib import Path
import io
import json
import plistlib
import re
from zipfile import BadZipFile, ZipFile

from verify_android_restore_receipt import COMMIT, HEX, require, small_json

IPA = 'QFRemoteApple-product-session-v1-unsigned.ipa'
LOG = 'device-directory-feedback-tests.log'
CANCEL_LOG = 'device-directory-cancel-fixture.log'
CANCEL_CASES = tuple(
    f'PASS: duplicate suppressed; cancel retires old {event}; retry completes; idle cancel has no effect'
    for event in ('success', 'failure')
)
CANCEL_LABEL = '停止核对设备'.encode()
CANCEL_STATUS = '已取消设备核对，可重新核对设备。'.encode()
TESTS = (
    ('ProductDirectoryFeedbackTests', 'testNativeTransportTimeoutGetsDistinctRetryState'),
    ('ProductNativeGatewayTests', 'testLaterPageTimeoutRequiresACompleteFreshDirectoryRetry'),
    ('ProductNativeGatewayTests', 'testLaterPageConnectionLossRequiresACompleteFreshDirectoryRetry'),
    ('ProductDirectoryFeedbackTests', 'testVerifiedCountAndDirectoryAnnouncements'),
    ('ProductDirectoryFeedbackTests', 'testSameNameDeviceRowsKeepDistinctIDsAndReadOnlyAction'),
    ('ProductViewForegroundTests', 'testSecondBackgroundBeforeOpenPreservesOnlyUnspentProof'),
)
SAME_NAME_HINT = '如果设备同名，请核对名称下方的设备编号。'.encode()
NETWORK_TEXT = '核对设备时网络不可用或连接已中断。请检查网络后，手动重新核对。'.encode()

def compiled_directory_feedback(source, expected_version=None):
    with ZipFile(source) as archive:
        names = archive.namelist()
        require(len(names) == len(set(names)) <= 4096, 'ambiguous IPA members')
        roots = [name for name in names if re.fullmatch(r'Payload/[^/]+\.app/Info\.plist', name)]
        require(len(roots) == 1, 'expected a single top-level app plist')
        manifest = roots[0]
        require(0 < archive.getinfo(manifest).file_size <= 1024**2, 'invalid app plist size')
        plist = plistlib.loads(archive.read(manifest))
        require(isinstance(plist, dict), 'invalid app plist shape')
        if expected_version is not None:
            require((plist.get('CFBundleShortVersionString'), plist.get('CFBundleVersion')) == expected_version,
                    'IPA embedded app version/build mismatch')
            families = plist.get('UIDeviceFamily')
            require(isinstance(families, list) and len(families) == 2 and
                    all(type(value) is int for value in families) and set(families) == {1, 2},
                    'IPA must declare iPhone and iPad device families')
        executable = plist['CFBundleExecutable']
        require(isinstance(executable, str) and re.fullmatch(r'[A-Za-z0-9_.-]+', executable)
                and executable not in {'.', '..'}, 'invalid app executable name')
        member = manifest.rsplit('/', 1)[0] + '/' + executable
        require(0 < archive.getinfo(member).file_size <= 48*1024**2, 'invalid app executable size')
        data = archive.read(member)
        require(len(data) >= 64 and data[:4] in (b'\xcf\xfa\xed\xfe', b'\xca\xfe\xba\xbe', b'\xca\xfe\xba\xbf'),
                'not a supported Mach-O executable header')
        require(NETWORK_TEXT in data, 'missing compiled directory feedback in top-level app executable')
        require(SAME_NAME_HINT in data, 'missing compiled same-name device hint in top-level app executable')
        require(CANCEL_LABEL in data, 'missing compiled directory cancel action in top-level app executable')
        require(CANCEL_STATUS in data, 'missing compiled directory cancel status in top-level app executable')
    return {'scope':'main-executable-text-only','sha256':hashlib.sha256(data).hexdigest()}

def check_log(log):
    summaries = re.findall(r'^\s*Executed (\d+) tests?, with (\d+) failures?\b', log, re.M)
    require(summaries and max(int(count) for count, _ in summaries) >= len(TESTS) and
            all(int(failures) == 0 for _, failures in summaries), 'XCTest summary is absent, incomplete or failed')
    for suite, test in TESTS:
        linux = re.escape(suite + '.' + test)
        apple = re.escape('-[AppleClientServicesTests.' + suite + ' ' + test + ']')
        results = re.findall(r"^Test Case '(?:" + linux + '|' + apple +
                             r")' (passed|failed|skipped)\b", log, re.M)
        require(results == ['passed'], f'required XCTest did not pass exactly once: {test}')
    return [test for _, test in TESTS]

def verify(path, revision, checksum):
    require(COMMIT.fullmatch(revision) and HEX.fullmatch(checksum), 'expected full commit and archive SHA-256')
    require(0 < path.stat().st_size <= 128 * 1024**2, 'archive outside size limits')
    with path.open('rb') as stream:
        require(hashlib.file_digest(stream, 'sha256').hexdigest() == checksum, 'archive SHA-256 mismatch')
        stream.seek(0)
        with ZipFile(stream) as archive:
            names = archive.namelist()
            require(len(names) == len(set(names)) <= 64, 'ambiguous archive members')
            meta, _ = small_json(archive, 'ipa-metadata.json')
            require(meta.get('gitCommit') == revision, 'IPA revision mismatch')
            require((meta.get('fileName'),meta.get('classification'),meta.get('sessionContract'),
                     meta.get('version'),meta.get('buildNumber')) ==
                     (IPA,'UNSIGNED_PRODUCT_SESSION_BOUNDARY_CANDIDATE','qfr.product-session.v1','3.0.0','3.0.0')
                    and meta.get('published') is False, 'wrong IPA candidate role')
            require(LOG in names and 0 < archive.getinfo(LOG).file_size <= 2*1024**2, 'missing or oversized test log')
            test_log = archive.read(LOG)
            passed = check_log(test_log.decode('utf-8'))
            require(CANCEL_LOG in names and 0 < archive.getinfo(CANCEL_LOG).file_size <= 256*1024,
                    'missing directory cancel fixture log or invalid size')
            cancel_log = archive.read(CANCEL_LOG)
            cancel_results = tuple(line for line in cancel_log.decode('utf-8').splitlines()
                                   if line.startswith('PASS:'))
            require(cancel_results == CANCEL_CASES, 'directory cancel fixture cases incomplete or duplicated')
            require([name for name in names if name.lower().endswith('.ipa')] == [IPA],
                    'unexpected IPA member')
            size = archive.getinfo(IPA).file_size
            require(type(meta.get('sizeBytes')) is int and meta['sizeBytes'] == size and 0 < size <= 96*1024**2,
                    'IPA size mismatch')
            raw = archive.read(IPA)
            require(meta.get('sha256') == hashlib.sha256(raw).hexdigest(), 'IPA SHA-256 mismatch')
            compiled = compiled_directory_feedback(io.BytesIO(raw), (meta["version"], meta["buildNumber"]))
    return {'classification':'candidate-test-evidence-only','revision':revision,'tests':passed,
            'compiled_directory_feedback':compiled,
            'log_sha256':hashlib.sha256(test_log).hexdigest(),
            'cancel_fixture_sha256':hashlib.sha256(cancel_log).hexdigest(),'device_verified':False,'release_ready':False}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('archive',type=Path)
    p.add_argument('--commit')
    p.add_argument('--sha256')
    p.add_argument('--ipa-only', action='store_true', help='check raw IPA executable text only')
    a=p.parse_args()
    try:
        if a.ipa_only:
            require(a.commit is None and a.sha256 is None, '--ipa-only does not accept an outer receipt')
            require(0 < a.archive.stat().st_size <= 96*1024**2, 'IPA outside size limits')
            result = compiled_directory_feedback(a.archive)
        else:
            require(a.commit is not None and a.sha256 is not None, 'expected commit and archive SHA-256')
            result = verify(a.archive,a.commit,a.sha256)
        print(json.dumps(result,sort_keys=True))
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, NotImplementedError, BadZipFile, plistlib.InvalidFileException) as exc:
        p.exit(1,f'REJECT: {exc}\n')

if __name__ == '__main__':
    main()
