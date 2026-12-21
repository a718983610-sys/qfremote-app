"""Offline stop for an ordinary Android package without a verified entry.

This job still records native authority as not injected. A different entry
needs a separately reviewed composition and package checks; source syntax
does not verify identity, build artifacts, installation, or device access.
"""
import argparse
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[2]
ENTRYPATH = "android-app/lib/main_qfcore.dart"
MAX_ENTRY_BYTES = 1024 * 1024

CLOSED_MAIN = re.compile(r"(?m)^\s*void\s+main\s*\(\s*\)\s*=>\s*runQfrProduct\s*\(\s*\)\s*;")
CONFIGURATION_GATE = re.compile(r'binding\s*!=\s*null\s*&&\s*binding\.configured')
UNAVAILABLE_WIDGET = re.compile(r'const\s+ProductSessionUnavailable\(\s*product:\s*true\s*\)')
COMPOSITION_FACTORY = re.compile(r'QfrNativeComposition\.fromEnvironment\s*\(\s*\)')


def report(status, code, detail, revision=None):
    print(json.dumps({
        'code': code,
        'detail': detail,
        'scope': 'staged-source-only',
        'revision': revision,
        'ordinary_candidate_ready': False,
        'device_verified': False,
        'release_ready': False,
    }, ensure_ascii=False, sort_keys=True))
    return status


def matches_frozen_entry(path, data, revision):
    marker = path.parent.parent / "SOURCE-REVISION.txt"
    if path.name != "main_qfcore.dart" or path.parent.name != "lib" or path.is_symlink() or marker.is_symlink():
        return False
    try:
        expected = (revision + "\n").encode("ascii")
        with marker.open("rb") as stream:
            if stream.read(len(expected) + 1) != expected:
                return False
        head = subprocess.check_output(
            ["git", "rev-parse", "--verify", "HEAD^{commit}"], cwd=ROOT,
            stderr=subprocess.PIPE, timeout=12,
        ).decode("ascii").strip()
        if head != revision:
            return False
        actual = subprocess.check_output(
            ["git", "show", f"{revision}:{ENTRYPATH}"], cwd=ROOT,
            stderr=subprocess.PIPE, timeout=12,
        )
    except (OSError, ValueError, subprocess.SubprocessError):
        return False
    return actual == data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('staged_main', type=Path)
    parser.add_argument('--expected-revision', help='Require the exact checkout and matching staged entry.')
    args = parser.parse_args()
    revision = args.expected_revision
    if revision is not None and not re.fullmatch(r'[0-9a-f]{40}', revision):
        parser.error('--expected-revision must be a full commit identifier')
    try:
        with args.staged_main.open("rb") as stream:
            data = stream.read(MAX_ENTRY_BYTES + 1)
        if len(data) > MAX_ENTRY_BYTES:
            return report(4, 'ANDROID_STAGED_ENTRY_UNREADABLE',
                          'The staged ordinary Android entry exceeds the 1 MiB preflight limit.')
        source = data.decode('utf-8')
    except (OSError, UnicodeError):
        return report(4, 'ANDROID_STAGED_ENTRY_UNREADABLE',
                      'Cannot read the staged ordinary Android entry.')
    if revision is not None and not matches_frozen_entry(args.staged_main, data, revision):
        return report(5, 'ANDROID_STAGED_REVISION_UNVERIFIED',
                      'The stage marker, checked-out revision or staged entry bytes do not match.')
    if all(pattern.search(source) for pattern in (CLOSED_MAIN, CONFIGURATION_GATE, UNAVAILABLE_WIDGET)):
        if COMPOSITION_FACTORY.search(source):
            return report(6, 'ANDROID_NATIVE_COMPOSITION_PRESENT',
                          'The entry composes the native session from build-time '
                          'provisioned defines and falls back to unavailable '
                          'without them. Packaging still requires the '
                          'provisioned defines, a built APK check and device '
                          'evidence; none is proven by source alone.', revision)
        return report(2, 'ANDROID_NATIVE_AUTHORITY_NOT_COMPOSED',
                      'The compiled entry would show the unavailable/help screen only. '
                      'Ordinary-identity packaging was not started.', revision)
    return report(3, 'ANDROID_NATIVE_ENTRY_REVIEW_REQUIRED',
                  'The entry does not match the known unavailable stub. This does not prove '
                  'trusted composition; review it before starting ordinary-identity packaging.', revision)


if __name__ == '__main__':
    raise SystemExit(main())
