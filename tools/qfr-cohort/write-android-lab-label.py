"""Inventory an already checked debug-lab build; never grant release approval."""
import argparse
from hashlib import file_digest
import json
from pathlib import Path
import re

PACKAGE = 'com.qfremote.android.qfcorelab'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('apk', type=Path)
    parser.add_argument('aapt_badging', type=Path)
    parser.add_argument('revision')
    args = parser.parse_args()
    try:
        if not re.fullmatch('[a-f0-9]{40}', args.revision):
            raise ValueError('expected the exact build revision')
        with args.aapt_badging.open('rb') as source:
            badging = source.read(256 * 1024 + 1)
        if len(badging) > 256 * 1024:
            raise ValueError('Android package metadata is too large')
        lines = badging.decode('utf-8').splitlines()
        package_rows = [line for line in lines if line.startswith('package:')]
        match = (re.fullmatch(r"package: name='([^']+)' versionCode='([0-9]{1,10})' versionName='([a-zA-Z0-9.+-]{1,80})'(?: .*|)",
                              package_rows[0]) if len(package_rows) == 1 else None)
        if not match or match[1] != PACKAGE or lines.count('application-debuggable') != 1:
            raise ValueError('expected the isolated debuggable lab package')
        if args.apk.name != f'QFRemote-{match[3]}-QFCore-LAB-debug.apk':
            raise ValueError('lab filename must match the package version and include QFCore-LAB-debug')
        with args.apk.open('rb') as source:
            size = source.seek(0, 2)
            if not size:
                raise ValueError('lab APK is empty')
            source.seek(0)
            sha = file_digest(source, 'sha256').hexdigest()
    except (OSError, ValueError) as exc:
        parser.exit(2, f'Android lab label refused: {exc}\n')
    print(json.dumps({
        'scope': 'debug-lab-only',
        'notice': '仅供隔离调试；不是普通用户候选、真机验收或正式发布。',
        'revision': args.revision,
        'package_id': match[1],
        'version_code': int(match[2]),
        'version_name': match[3],
        'apk': args.apk.name,
        'apk_bytes': size,
        'apk_sha256': sha,
        'ordinary_candidate_ready': False,
        'device_verified': False,
        'release_ready': False,
    }, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
