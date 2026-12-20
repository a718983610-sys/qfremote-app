"""Inspect candidate APK bytecode for ordinary-device-page text; no install or execution."""
import argparse
import hashlib
import io
import json
from pathlib import Path
from zipfile import ZipFile, BadZipFile
from verify_android_restore_receipt import verify, require

ABIS = {'arm64-v8a': (2, 183), 'armeabi-v7a': (1, 40), 'x86_64': (2, 62)}
MARKERS = (
    '登录查看设备',
    '正在加载更多设备，已核对的设备仍可查看。',
    '重试加载更多设备',
    '暂无可查看设备',
    '退出并返回登录',
    '未能连接查看服务。请检查网络，再重新登录核对设备。',
    '等待首帧超时，未打开画面。请检查网络后重新选择设备。',
)

def inspect(raw):
    failed, observed = [], {}
    with ZipFile(io.BytesIO(raw)) as apk:
        names = apk.namelist()
        require(len(names) == len(set(names)) <= 12000, 'ambiguous APK members')
        aot = {f'lib/{abi}/libapp.so' for abi in ABIS}
        require({n for n in names if n.startswith('lib/') and n.endswith('/libapp.so')} == aot,
                'unexpected Flutter ABI set')
        for abi, (elf_class, machine) in ABIS.items():
            name = f'lib/{abi}/libapp.so'
            require(64 <= apk.getinfo(name).file_size <= 48 * 1024**2, f'size out of range: {name}')
            data = apk.read(name)
            require(data[:4] == b'\x7fELF' and data[4:7] == bytes((elf_class, 1, 1))
                    and int.from_bytes(data[18:20], 'little') == machine, f'ELF ABI mismatch: {name}')
            missing = [s for s in MARKERS if not any(s.encode(enc) in data for enc in ('utf-8', 'utf-16le'))]
            if missing:
                failed.append(f'{name} missing markers {", ".join(missing)}')
            observed[abi] = hashlib.sha256(data).hexdigest()
    require(not failed, '; '.join(failed))
    return observed

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('archive', type=Path)
    p.add_argument('--commit')
    p.add_argument('--sha256')
    p.add_argument('--apk-only', action='store_true', help='run compiled-text check before CI artifact upload')
    args = p.parse_args()
    try:
        if args.apk_only:
            require(args.commit is None and args.sha256 is None, 'raw APK mode takes no outer receipt')
            require(0 < args.archive.stat().st_size <= 96 * 1024**2, 'APK outside size limits')
            state = {'classification': 'candidate-bytecode-only', 'release_ready': False}
            raw = args.archive.read_bytes()
        else:
            require(args.commit is not None and args.sha256 is not None, 'expected full commit and archive SHA-256')
            state = verify(args.archive, args.commit, args.sha256)
            with ZipFile(args.archive) as outer:
                raw = outer.read(f'QFRemote-v3.0.0-QFCore-Identity-UNSIGNED-{args.commit[:7]}.apk')
            state['classification'] = 'candidate-bytecode-and-receipt-only'
        state.update(compiled_ordinary_text=inspect(raw), required_markers=len(MARKERS),
                     device_verified=False, apk_sha256=hashlib.sha256(raw).hexdigest())
        print(json.dumps(state, ensure_ascii=False, sort_keys=True))
    except (OSError, BadZipFile, ValueError, RuntimeError, KeyError) as e:
        p.exit(1, f'REJECT: {e}\n')

if __name__ == '__main__':
    main()
