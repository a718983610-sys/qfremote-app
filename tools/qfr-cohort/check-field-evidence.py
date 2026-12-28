#!/usr/bin/env python3
"""Validate a filled field sheet's structure, not the truth of its evidence."""
import argparse
import csv
from datetime import datetime
import io
import json
from pathlib import Path
import re

HEADER = ('platform step status commit artifact_digest_or_web_build environment '
          'test_account_alias device_alias started_at ended_at observed_result '
          'evidence_ref reviewer blocker').split()
PLATFORMS = ('windows', 'android', 'web', 'iphone', 'ipad')
EXPECTED = {(p, f'U{i:02d}') for p in PLATFORMS for i in range(1, 11)}
STATUSES = ('not_run', 'blocked', 'failed', 'verified')
LIMIT = 256 * 1024


COMMIT = re.compile(r'[a-f0-9]{40}')


def check(path, expected_revision=None):
    if expected_revision is not None and not COMMIT.fullmatch(expected_revision):
        raise ValueError('expected release commit must be a full commit ID')
    with path.open('rb') as fd:
        data = fd.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise ValueError('field sheet exceeds size limit')
    table = csv.reader(io.StringIO(data.decode('utf-8-sig'), newline=''), strict=True)
    if next(table, None) != HEADER:
        raise ValueError('unexpected column header')
    seen = set()
    counts = dict.fromkeys(STATUSES, 0)
    platform_counts = {p: dict.fromkeys(STATUSES, 0) for p in PLATFORMS}
    for line, cells in enumerate(table, 2):
        if len(cells) != len(HEADER):
            raise ValueError(f'line {line}: unexpected column count')
        row = dict(zip(HEADER, (v.strip() for v in cells)))
        key = (row['platform'], row['step'])
        if key not in EXPECTED or key in seen:
            raise ValueError(f'line {line}: invalid or duplicate platform/step coverage')
        seen.add(key)
        status = row['status']
        if status not in counts:
            raise ValueError(f'line {line}: unrecognized status')
        counts[status] += 1
        platform_counts[key[0]][status] += 1
        if status == 'blocked' and not row['blocker']:
            raise ValueError(f'line {line}: blocker required')
        if status in ('failed', 'verified'):
            if any(not row[k] for k in HEADER[3:12]):
                label = 'verification' if status == 'verified' else 'failure observation'
                raise ValueError(f'line {line}: missing {label} fields')
            if status == 'verified' and not row['reviewer']:
                raise ValueError(f'line {line}: missing verification fields')
            if status == 'verified' and row['blocker']:
                raise ValueError(f'line {line}: unresolved blocker')
            if not COMMIT.fullmatch(row['commit']):
                raise ValueError(f'line {line}: expected a full commit ID')
            if expected_revision is not None and row['commit'] != expected_revision:
                raise ValueError(f'line {line}: observation does not match the expected release commit')
            try:
                start = datetime.fromisoformat(row['started_at'])
                end = datetime.fromisoformat(row['ended_at'])
                if start.tzinfo is None or end.tzinfo is None or end < start:
                    raise ValueError
            except ValueError as exc:
                raise ValueError(f'line {line}: expected ordered timestamps with time zones') from exc
    if seen != EXPECTED:
        raise ValueError('incomplete platform/step coverage')
    return {'classification': 'sheet-structure-only',
            'release_verified': False, 'expected_revision': expected_revision,
            'reported_status_counts': counts,
            'reported_platform_status_counts': platform_counts}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sheet', type=Path)
    parser.add_argument('--expected-revision', help='approved full release commit to require in observed rows')
    args = parser.parse_args()
    try:
        report = check(args.sheet, args.expected_revision)
    except (OSError, UnicodeError, csv.Error, ValueError) as exc:
        # Do not echo cell contents or evidence references.
        message = str(exc) if type(exc) is ValueError else 'unreadable or malformed CSV'
        parser.exit(1, f'field sheet refused: {message}\n')
    print(json.dumps(report, indent=2))
