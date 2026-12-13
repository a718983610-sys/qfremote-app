#!/usr/bin/env python3
"""Check the Apple source mirror against version.json, independent of cwd."""
import json
import plistlib
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def version_pair(root):
    source = json.loads((root / 'version.json').read_text(encoding='utf-8'))
    version, n = source['version'], source['build']
    if not isinstance(version, str) or not re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}', version):
        raise ValueError('invalid canonical marketing version')
    if type(n) is not int or not 10000 <= n <= 99999999:
        raise ValueError('canonical build outside supported Apple mapping')
    return version, f'{n // 10000}.{n // 100 % 100}.{n % 100}'


def verify(root):
    expected = version_pair(root)
    src = root / 'AppleApp'
    p = plistlib.loads((src / 'Resources/Info.plist').read_bytes())
    if (p.get('CFBundleShortVersionString'), p.get('CFBundleVersion')) != ('$(MARKETING_VERSION)', '$(CURRENT_PROJECT_VERSION)'):
        raise ValueError('Info.plist is not bound to the Xcode settings')
    pbx = (src / 'QFRemoteApple.xcodeproj/project.pbxproj').read_text(encoding='utf-8')
    # The app target is the only target specifying this bundle identifier.
    rows = re.findall(r'isa\s*=\s*XCBuildConfiguration;\s*name\s*=\s*(\w+);\s*buildSettings\s*=\s*\{([^{}]+)\}', pbx)
    seen = []
    for name, settings in rows:
        if not re.search(r'\bPRODUCT_BUNDLE_IDENTIFIER\s*=\s*top\.qfremote\.apple\.p0\s*;', settings):
            continue
        for key, value in zip(('MARKETING_VERSION', 'CURRENT_PROJECT_VERSION'), expected):
            if re.findall(r'\b' + key + r'\s*=\s*([^;\s]+)\s*;', settings) != [value]:
                raise ValueError(f'{name}: {key} must be {value}')
        seen.append(name)
    if sorted(seen) != ['Debug', 'Release']:
        raise ValueError('expected exactly one Debug and one Release app configuration')
    return expected


if __name__ == '__main__':
    print('Apple source version/build:', *verify(ROOT))
