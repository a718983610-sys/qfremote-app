#!/usr/bin/env python3
"""Summarize three separate user-observed times; never certify a release."""
import argparse
import json
from math import ceil
from pathlib import Path
import re
from statistics import median

METRICS = ('first_frame', 'first_input', 'reconnect')
STATES = ('observed', 'timeout', 'blocked', 'not_run')
PLATFORMS = {'windows', 'android', 'web', 'ios', 'ipados'}
SCOPES = {'authorized-device', 'fixture'}
FIELDS = {'commit', 'scope', 'platform', 'scenario', 'attempt', 'metrics'}
MAX_BYTES = 2 * 1024 * 1024
SLUG = re.compile(r'[a-z0-9][a-z0-9_-]{0,79}')


def unique_fields(pairs):
    obj = {}
    for key, val in pairs:
        if key in obj:
            raise ValueError('duplicate timing JSON field')
        obj[key] = val
    return obj


def summarize(rows):
    if not isinstance(rows, list) or not 1 <= len(rows) <= 4000:
        raise ValueError('expected 1 to 4000 timing attempts')
    groups, attempts = {}, set()
    for row in rows:
        if not isinstance(row, dict) or set(row) != FIELDS:
            raise ValueError('invalid timing attempt fields')
        commit, scope, platform, scenario, attempt = (row[k] for k in
            ('commit', 'scope', 'platform', 'scenario', 'attempt'))
        if (not all(isinstance(v, str) for v in (commit, scope, platform, scenario, attempt))
                or not re.fullmatch(r'[a-f0-9]{40}', commit) or scope not in SCOPES
                or platform not in PLATFORMS or not SLUG.fullmatch(scenario) or not SLUG.fullmatch(attempt)):
            raise ValueError('invalid timing attempt identity')
        group_key = (commit, scope, platform, scenario)
        key = (*group_key, attempt)
        if key in attempts:
            raise ValueError('duplicate timing attempt')
        attempts.add(key)
        values = row['metrics']
        if not isinstance(values, dict) or set(values) != set(METRICS):
            raise ValueError('all three independent timing records are required')
        group = groups.setdefault(group_key, {name:{state:[] for state in STATES} for name in METRICS})
        for name, record in values.items():
            if not isinstance(record, dict) or set(record) != {'state', 'ms'}:
                raise ValueError('expected exactly state and ms for each timing')
            state, ms = record['state'], record['ms']
            if not isinstance(state, str) or state not in STATES:
                raise ValueError('invalid timing outcome')
            if state in ('observed', 'timeout'):
                if type(ms) is not int or not 1 <= ms <= 3_600_000:
                    raise ValueError('observed and timed-out attempts require positive integer milliseconds')
            elif ms is not None:
                raise ValueError('blocked and not-run timings must be null')
            group[name][state].append(ms)
    result = []
    for (commit, scope, platform, scenario), measures in sorted(groups.items()):
        report = {}
        for name, outcomes in measures.items():
            data = sorted(outcomes['observed'])
            timeouts = outcomes['timeout']
            attempted = len(data) + len(timeouts)
            report[name] = {**{state:len(outcomes[state]) for state in STATES},
                            'attempted':attempted,
                            'timeout_rate_percent':round(100 * len(timeouts) / attempted, 2) if attempted else None,
                            'timeout_min_ms':min(timeouts, default=None),
                            'timeout_max_ms':max(timeouts, default=None),
                            'p50_ms':median(data) if data else None,
                            'p95_ms':data[ceil(.95 * len(data)) - 1] if len(data) >= 20 else None}
        result.append({'commit':commit, 'scope':scope, 'platform':platform, 'scenario':scenario, 'metrics':report})
    return {'classification':'reported-measurements-only', 'release_verified':False,
            'percentile_population':'observed-only',
            'classes':sorted({item['scope'] for item in result}), 'groups':result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    args = parser.parse_args()
    try:
        with args.input.open('rb') as source:
            data = source.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise ValueError('timing input exceeds size limit')
        try:
            rows = json.loads(data, object_pairs_hook=unique_fields)
        except RecursionError as exc:
            raise ValueError('timing JSON nested too deeply') from exc
        report = summarize(rows)
    except (ValueError, OSError) as exc:
        parser.exit(1, f'timing report refused: {exc}\n')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
