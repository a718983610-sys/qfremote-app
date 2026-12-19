"""Check customer-facing candidate packages without printing private values."""
from argparse import ArgumentParser
from html import unescape
import os
from pathlib import PurePosixPath
import re
from urllib.parse import unquote
from zipfile import ZipFile

TEXT = {'.html','.htm','.css','.js','.json','.xml','.svg','.txt','.md','.webmanifest','.map'}
MAIL = re.compile(r'mailto\s*:', re.IGNORECASE)

def findings(members, blocked=()):
    blocked = tuple(value.strip().casefold() for value in blocked if value.strip())
    hits = []
    for number, (path, raw) in enumerate(members.items(), 1):
        # Inspect binary metadata too, but not raster text or archive members inside members.
        lower = raw.lower()
        name = unquote(unescape(path)).casefold()
        if any(value in name or any(value.encode(codec) in lower for codec in ('utf-8','utf-16le','utf-16be'))
               for value in blocked):
            hits.append((number, 'private-contact'))
            continue
        if PurePosixPath(path).suffix.lower() in TEXT:
            material = raw.decode('utf-8', errors='replace')
            for _ in range(2):
                material = unquote(unescape(material))
            if any(value in material.casefold() for value in blocked):
                hits.append((number, 'private-contact'))
            elif MAIL.search(material):
                hits.append((number, 'mail-link'))
    return hits

def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('candidate_zip')
    parser.add_argument('--require-private-markers', action='store_true')
    args = parser.parse_args()
    blocked = tuple(s for s in os.environ.get('QFR_PRIVATE_CONTACT_MARKERS','').splitlines() if s.strip())
    if args.require_private_markers and not blocked:
        parser.exit(2, 'Private contact markers are not configured; full gate did not run.\n')
    with ZipFile(args.candidate_zip) as z:
        items = [i for i in z.infolist() if not i.is_dir()]
        if len({i.filename for i in items}) != len(items):
            parser.exit(2, 'Candidate ZIP has duplicate member names.\n')
        errors = findings({i.filename:z.read(i) for i in items},blocked)
    print(f'Checked {len(items)} files; mail-link/private-contact hits: {len(errors)}; private markers configured: {bool(blocked)}')
    for number, reason in errors:
        print(f'Member #{number}: {reason}')
    return int(bool(errors))

if __name__ == '__main__':
    raise SystemExit(main())
