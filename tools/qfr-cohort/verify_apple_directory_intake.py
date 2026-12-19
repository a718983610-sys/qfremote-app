"""Offline check for the Apple candidate directory/restore test evidence."""
import argparse
import hashlib
from pathlib import Path
import re
from zipfile import BadZipFile, ZipFile

from verify_android_restore_receipt import COMMIT, HEX, require, small_json

IPA = 'QFRemoteApple-product-session-v1-unsigned.ipa'
LOG = 'device-directory-feedback-tests.log'
TESTS = {
    'ProductDirectoryFeedbackTests': 'testNativeTransportTimeoutGetsDistinctRetryState',
    'ProductNativeGatewayTests': 'testLaterPageTimeoutRequiresACompleteFreshDirectoryRetry',
    'ProductViewForegroundTests': 'testSecondBackgroundBeforeOpenPreservesOnlyUnspentProof',
}

def check_log(log):
    summaries = re.findall(r'^\s*Executed (\d+) tests?, with (\d+) failures?\b', log, re.M)
    require(summaries and max(int(count) for count, _ in summaries) >= len(TESTS) and
            all(int(failures) == 0 for _, failures in summaries), 'XCTest summary is absent, incomplete or failed')
    for suite, test in TESTS.items():
        linux = re.escape(suite + '.' + test)
        apple = re.escape('-[AppleClientServicesTests.' + suite + ' ' + test + ']')
        results = re.findall(r"^Test Case '(?:" + linux + '|' + apple +
                             r")' (passed|failed|skipped)\b", log, re.M)
        require(results == ['passed'], f'required XCTest did not pass exactly once: {test}')
    return list(TESTS.values())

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
            require([name for name in names if name.lower().endswith('.ipa')] == [IPA],
                    'unexpected IPA member')
            size = archive.getinfo(IPA).file_size
            require(type(meta.get('sizeBytes')) is int and meta['sizeBytes'] == size and 0 < size <= 96*1024**2,
                    'IPA size mismatch')
            with archive.open(IPA) as ipa:
                require(meta.get('sha256') == hashlib.file_digest(ipa, 'sha256').hexdigest(), 'IPA SHA-256 mismatch')
    return {'classification':'candidate-test-evidence-only','revision':revision,'tests':passed,
            'log_sha256':hashlib.sha256(test_log).hexdigest(),'device_verified':False,'release_ready':False}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('archive',type=Path)
    p.add_argument('--commit',required=True)
    p.add_argument('--sha256',required=True)
    a=p.parse_args()
    try:
        import json
        print(json.dumps(verify(a.archive,a.commit,a.sha256),sort_keys=True))
    except (OSError, ValueError, RuntimeError, NotImplementedError, BadZipFile) as exc:
        p.exit(1,f'REJECT: {exc}\n')

if __name__ == '__main__':
    main()
