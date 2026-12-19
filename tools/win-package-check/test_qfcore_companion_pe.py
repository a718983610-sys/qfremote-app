import io
import struct
import unittest
from read_qfcore_companion_pe import read_x64_executable

def header(machine=0x8664, magic=0x20b, flags=0x22, signature=b'PE\0\0', sections=1):
    data = bytearray(512)
    data[:2] = b'MZ'
    struct.pack_into('<I', data, 0x3c, 128)
    data[128:132] = signature
    struct.pack_into('<HH', data, 132, machine, sections)
    struct.pack_into('<HHH', data, 148, 240, flags, magic)
    return bytes(data)

class CandidatePE(unittest.TestCase):
    def result(self, sample):
        return read_x64_executable(io.BytesIO(sample), len(sample))

    def test_x64_executable(self):
        self.assertEqual(self.result(header()), 'AMD64/PE32+')

    def test_wrong_platform(self):
        for machine, magic in [(0x14c, 0x10b), (0xaa64, 0x20b)]:
            with self.subTest(machine=machine), self.assertRaisesRegex(ValueError, 'AMD64'):
                self.result(header(machine, magic))

    def test_wrong_image_kind(self):
        for args in [dict(flags=0x2022), dict(flags=0x20), dict(magic=0x10b)]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.result(header(**args))

    def test_incomplete_headers(self):
        for sample in [b'MZ', header()[:150], header(sections=0), header(signature=b'NE\0\0')]:
            with self.subTest(length=len(sample)), self.assertRaises(ValueError):
                self.result(sample)

if __name__ == '__main__':
    unittest.main(verbosity=2)
