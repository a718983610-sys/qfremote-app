#!/usr/bin/env python3
"""Count literal legacy-name hits by top-level folder at a local Git commit."""
import argparse
from collections import defaultdict
import json
import os
import re
import subprocess


def inventory(revision, scope=None):
    cmd = ['git', '--no-replace-objects', '--no-lazy-fetch', '--literal-pathspecs']
    if not re.fullmatch(r'[0-9a-f]{40}', revision):
        raise ValueError('full local commit ID required')
    try:
        kind = subprocess.check_output(cmd + ['cat-file', '-t', revision],
                                       stderr=subprocess.DEVNULL, timeout=10).strip()
    except subprocess.SubprocessError as exc:
        raise ValueError('full local commit ID required') from exc
    if kind != b'commit':
        raise ValueError('full local commit ID required')
    if scope is not None and (not re.fullmatch(r'[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*', scope)
                              or any(part in ('.', '..') for part in scope.split('/'))):
        raise ValueError('scope must be one repository-relative path')
    if scope is not None:
        listed = subprocess.check_output(cmd + ['ls-tree', '-z', revision, '--', scope],
                                         stderr=subprocess.DEVNULL, timeout=10)
        if not listed:
            raise ValueError('scope does not exist in the specified commit')
    result = subprocess.run(cmd + ['grep', '-z', '-c', '-i', '-I', '-F',
                                   '-e', 'meshcentral', revision, '--'] + ([scope] if scope else []),
                            capture_output=True, timeout=20)
    if result.returncode not in (0, 1):
        raise ValueError('could not scan committed files')
    groups = defaultdict(lambda: {'files': 0, 'lines': 0})
    pattern = re.compile(rb'([^\0]+)\0([0-9]+)\n')
    offset = 0
    for match in pattern.finditer(result.stdout):
        if match.start() != offset:
            raise ValueError('unexpected Git count output')
        offset = match.end()
        name, count = match.groups()
        prefix = revision.encode() + b':'
        if not name.startswith(prefix):
            raise ValueError('unexpected Git revision prefix')
        top = os.fsdecode(name[len(prefix):].split(b'/', 1)[0])
        groups[top]['files'] += 1
        groups[top]['lines'] += int(count)
    if offset != len(result.stdout):
        raise ValueError('unexpected Git count output')
    return {'classification':'committed-text-literal-only', 'revision':revision, 'scope':scope or 'entire-tree',
            'matched_files':sum(row['files'] for row in groups.values()),
            'matched_lines':sum(row['lines'] for row in groups.values()),
            'by_top_level':dict(groups), 'runtime_verified':False}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('revision')
    parser.add_argument('--scope', help='Limit to one literal path in the selected commit.')
    args = parser.parse_args()
    try:
        report = inventory(args.revision, args.scope)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        parser.exit(1, f'legacy inventory refused: {exc}\n')
    print(json.dumps(report, indent=2, sort_keys=True))
