"""Offline stop for an ordinary Android package without a verified entry.

This job still records native authority as not injected. A different entry
needs a separately reviewed composition and package checks; source syntax
does not verify identity, build artifacts, installation, or device access.
"""
import argparse
import json
from pathlib import Path
import re

CLOSED_MAIN = re.compile(r"(?m)^\s*void\s+main\s*\(\s*\)\s*=>\s*runQfrProduct\s*\(\s*\)\s*;")
CONFIGURATION_GATE = re.compile(r'binding\s*!=\s*null\s*&&\s*binding\.configured')
UNAVAILABLE_WIDGET = re.compile(r'const\s+ProductSessionUnavailable\(\s*product:\s*true\s*\)')


def report(status, code, detail):
    print(json.dumps({
        'code': code,
        'detail': detail,
        'scope': 'staged-source-only',
        'ordinary_candidate_ready': False,
        'device_verified': False,
        'release_ready': False,
    }, ensure_ascii=False, sort_keys=True))
    return status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('staged_main', type=Path)
    args = parser.parse_args()
    try:
        source = args.staged_main.read_text(encoding='utf-8')
    except (OSError, UnicodeError):
        return report(4, 'ANDROID_STAGED_ENTRY_UNREADABLE',
                      'Cannot read the staged ordinary Android entry.')
    if all(pattern.search(source) for pattern in (CLOSED_MAIN, CONFIGURATION_GATE, UNAVAILABLE_WIDGET)):
        return report(2, 'ANDROID_NATIVE_AUTHORITY_NOT_COMPOSED',
                      'The compiled entry would show the unavailable/help screen only. '
                      'Ordinary-identity packaging was not started.')
    return report(3, 'ANDROID_NATIVE_ENTRY_REVIEW_REQUIRED',
                  'The entry does not match the known unavailable stub. This does not prove '
                  'trusted composition; review it before starting ordinary-identity packaging.')


if __name__ == '__main__':
    raise SystemExit(main())
