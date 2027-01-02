#!/usr/bin/env python3
"""Generate exact-file NSIS removal commands from the installer payload."""
import argparse
import subprocess
from pathlib import Path, PureWindowsPath

COMPONENTS = [
    'Uninstall QFRemote.exe',
    *('Lock/' + p for p in ['install.ps1', 'uninstall.ps1', 'install-upgrade.ps1',
       'install-manifest.template.json', 'README.md', 'app/QFLockService.exe',
       'app/QFLockUI.exe', 'app/qf-lockctl.exe', 'app/qf-lockupdater.exe']),
    *('LEA/' + p for p in ['install-lea.ps1', 'QFRLEA.exe', 'qf-lea-client.exe',
       'version.txt', 'QFUserHelper.exe']),
]

def validate_path(value):
    path = PureWindowsPath(value)
    if (not value or path.is_absolute() or path.drive or path.root
            or any(p in ('.', '..') or p.rstrip(' .') != p for p in value.replace('\\', '/').split('/'))
            or any(c in value for c in '*?"<>|:\r\n\x00') or any(ord(c) < 32 for c in value)):
        raise ValueError('Unsafe archive entry')
    return path

def generate(files):
    paths = {validate_path(p) for p in [*files, *COMPONENTS]}
    def escaped(p):
        return str(p).replace('$', '$$')
    lines = ['; Generated from this build payload. Unknown files are preserved.']
    for path in sorted(paths, key=str):
        lines.append('Delete /REBOOTOK "$INSTDIR\\' + escaped(path) + '"')
    parents = {p for path in paths for p in path.parents if str(p) != '.'}
    for path in sorted(parents, key=lambda p: (-len(p.parts), str(p))):
        lines.append('RMDir "$INSTDIR\\' + escaped(path) + '"')
    lines.append('RMDir "$INSTDIR"')
    return '\n'.join(lines) + '\n'

def archive_files(listing):
    # 7z -slt has an archive header followed by a dashed record separator.
    records = listing.split('----------', 1)
    if len(records) != 2:
        raise ValueError('Missing archive listing records')
    files = []
    for block in records[1].strip().split('\n\n'):
        fields = dict(line.split(' = ', 1) for line in block.splitlines() if ' = ' in line)
        if fields.get('Folder') == '-' or ('D' not in fields.get('Attributes', '') and 'Size' in fields):
            if 'Symbolic Link' in fields or 'Hard Link' in fields:
                raise ValueError('Links are not supported in installer payload')
            files.append(fields['Path'])
    if not files:
        raise ValueError('Empty installer payload')
    return files

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--archive', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    listing = subprocess.run(['7z', 'l', '-slt', args.archive], check=True,
                             capture_output=True, text=True, encoding='utf-8').stdout
    Path(args.output).write_text(generate(archive_files(listing)), encoding='utf-8')
