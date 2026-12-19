import importlib.util, io, sys, unittest
from pathlib import Path
from zipfile import ZipFile
path = Path(__file__).with_name('verify-ordinary-android-apk.py')
spec = importlib.util.spec_from_file_location('ordinary_apk', path)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
def fixture(mode):
    mem = io.BytesIO()
    with ZipFile(mem, 'w') as z:
        for i, (abi, (cls, machine)) in enumerate(m.ABIS.items()):
            if mode == 'missing-abi' and i == 1: continue
            data = bytearray(64)
            data[:7] = bytes((0x7f, 69, 76, 70, cls, 1, 1))
            data[18:20] = (999 if mode == 'wrong-machine' and i == 0 else machine).to_bytes(2, 'little')
            rows = m.MARKERS if (mode not in ('resource-only','one-old-abi') or i != 1 and mode == 'one-old-abi') else m.MARKERS[:2]
            key = 'utf-16le' if i != 0 else 'utf-8'
            z.writestr(f'lib/{abi}/libapp.so', bytes(data) + '\0'.join(rows).encode(key))
        z.writestr('assets/fixture-only.txt', '\n'.join(m.MARKERS).encode())
    return mem.getvalue()
class Verify(unittest.TestCase):
    def test_utf8_and_utf16_per_abi(self): self.assertEqual(set(m.inspect(fixture('ok'))), set(m.ABIS))
    def test_resource_does_not_count(self):
        with self.assertRaisesRegex(ValueError, 'missing markers'): m.inspect(fixture('resource-only'))
    def test_one_old_abi_blocks_entire_candidate(self):
        with self.assertRaisesRegex(ValueError, 'armeabi-v7a/libapp.so missing markers'): m.inspect(fixture('one-old-abi'))
    def test_missing_or_wrong_abi_fails(self):
        for mode in ('missing-abi','wrong-machine'):
            with self.subTest(mode=mode), self.assertRaises(ValueError): m.inspect(fixture(mode))
if __name__ == '__main__': unittest.main(verbosity=2)
