#!/usr/bin/env python3
"""Offline read-only structural gate for this project's single ARM64 app (not installability)."""
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import re
import stat
import struct
import sys
import unicodedata
import zipfile


APP = 'Payload/QFRemoteApple.app/'
ID = 'top.qfremote.apple.p0'


def verify(ipa, meta, result):
    checks = result['checks']

    def require(label, good, observed=None):
        checks.append({'check': label, 'pass': bool(good), 'observed': observed})
        if not good:
            raise ValueError(label)

    m = json.loads(meta.read_bytes())
    with ipa.open('rb') as f:
        h = hashlib.sha256()
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
        size = f.tell()
        require('sizeBytes', type(m.get('sizeBytes')) is int and m['sizeBytes'] == size, size)
        require('sha256', h.hexdigest() == m.get('sha256'), h.hexdigest())
        with zipfile.ZipFile(f) as z:
            entries = z.infolist()
            names = [e.filename for e in entries]
            paths = [n.removesuffix('/').split('/') for n in names]
            require('canonical unique regular members', all(
                e.orig_filename == e.filename and '\\' not in e.filename
                and not any(p in ('', '.', '..') for p in parts)
                and stat.S_IFMT(e.external_attr >> 16) in (0, stat.S_IFREG, stat.S_IFDIR)
                for e, parts in zip(entries, paths))
                and len(names) == len({unicodedata.normalize('NFC', '/'.join(p)).casefold() for p in paths}), len(names))
            bad = z.testzip()
            require('all member CRCs', bad is None, bad)
            roots = sorted({p[1] for p in paths if p[0] == 'Payload' and len(p) >= 2})
            require('exact Payload app', roots == ['QFRemoteApple.app'], roots)
            markers = [n for n, parts in zip(names, paths) if
                       any(p.casefold() in ('embedded.mobileprovision', '_codesignature') for p in parts)]
            require('no provisioning or bundle-signature markers', not markers, markers)
            raw = z.read(APP + 'Info.plist')
            p = plistlib.loads(raw)
            ih = hashlib.sha256(raw).hexdigest()
            require('infoPlistSHA256', ih == m.get('infoPlistSHA256'), ih)
            bid = p.get('CFBundleIdentifier')
            require('CFBundleIdentifier', bid == ID and m.get('bundleIdentifier', ID) == ID, bid)
            require('iOS app', p.get('CFBundlePackageType') == 'APPL'
                    and p.get('CFBundleSupportedPlatforms') == ['iPhoneOS'], p.get('CFBundleSupportedPlatforms'))
            for key, mk in [('CFBundleShortVersionString', 'version'), ('CFBundleVersion', 'buildNumber'),
                            ('MinimumOSVersion', 'minimumSystem')]:
                v = p.get(key)
                require(key, isinstance(v, str) and re.fullmatch(r'[0-9]+(?:\.[0-9]+)*', v)
                        and v == m.get(mk), v)
            fam = p.get('UIDeviceFamily')
            require('UIDeviceFamily', isinstance(fam, list) and all(type(i) is int for i in fam)
                    and sorted(fam) == [1, 2] and m.get('supportedDevices') == ['iPhone', 'iPad'], fam)
            exe = p.get('CFBundleExecutable')
            require('CFBundleExecutable', isinstance(exe, str) and re.fullmatch(r'[A-Za-z0-9_.-]+', exe)
                    and APP + exe in names, exe)
            binary = z.read(APP + exe)
            magic, cpu, _, kind, count, cmdbytes, _, _ = struct.unpack_from('<8I', binary)
            require('main executable ARM64 Mach-O', magic == 0xfeedfacf and cpu == 0x0100000c
                    and kind == 2, hex(magic))
            off, end, signed = 32, 32 + cmdbytes, False
            if end > len(binary):
                raise ValueError('truncated Mach-O commands')
            for _ in range(count):
                cmd, length = struct.unpack_from('<II', binary, off)
                if length < 8 or length % 8 or off + length > end:
                    raise ValueError('invalid Mach-O load command')
                signed |= cmd == 0x1d
                off += length
            require('main executable command table complete', off == end, count)
            require('main executable lacks LC_CODE_SIGNATURE (including ad hoc)', not signed, signed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ipa', type=Path)
    parser.add_argument('metadata', type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    if args.out.resolve() in (args.ipa.resolve(), args.metadata.resolve()):
        parser.error('output must not overwrite input')
    result = {'status': 'FAIL', 'altStoreDeviceRecognition': 'NOT_RUN', 'checks': []}
    try:
        verify(args.ipa, args.metadata, result)
        result['status'] = 'PASS'
    except Exception as err:
        result['error'] = f'{type(err).__name__}: {err}'
    output = json.dumps(result, indent=2, ensure_ascii=False) + '\n'
    args.out.write_text(output, encoding='utf-8')
    sys.stdout.write(output)
    return int(result['status'] != 'PASS')


if __name__ == '__main__':
    sys.exit(main())
