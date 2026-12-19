"""Read only the PE header needed by the Windows x64 candidate lane."""
import struct

def read_x64_executable(reader, file_size):
    reader.seek(0)
    dos = reader.read(64)
    if len(dos) != 64 or dos[:2] != b'MZ':
        raise ValueError('missing or truncated DOS header')
    pe_at = struct.unpack_from('<I', dos, 0x3c)[0]
    if not 64 <= pe_at <= file_size - 26:
        raise ValueError('PE header lies outside the file')
    reader.seek(pe_at)
    head = reader.read(26)
    if len(head) != 26 or head[:4] != b'PE\0\0':
        raise ValueError('missing or truncated PE signature')
    machine, sections = struct.unpack_from('<HH', head, 4)
    optional_size, flags, magic = struct.unpack_from('<HHH', head, 20)
    if machine != 0x8664 or magic != 0x20b:
        raise ValueError('candidate companion must be AMD64/PE32+')
    if not flags & 0x0002 or flags & 0x2000:
        raise ValueError('candidate companion must be an executable image, not a DLL')
    if sections == 0 or optional_size < 112 or pe_at + 24 + optional_size + sections * 40 > file_size:
        raise ValueError('invalid or truncated optional/section headers')
    return 'AMD64/PE32+'
