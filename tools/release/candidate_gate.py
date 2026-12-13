"""Check the exact checkout and all seven needs from one candidate Actions run."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
REQUIRED = frozenset(('windows', 'android', 'apple', 'web_server', 'contract', 'website', 'version'))


def unique_fields(pairs):
    data = {}
    for key, value in pairs:
        if key in data:
            raise ValueError('duplicate field in candidate matrix')
        data[key] = value
    return data


def reject_nonfinite(_value):
    raise ValueError('invalid numeric constant in candidate matrix')


def main():
    sha = os.environ['GITHUB_SHA']
    if not re.fullmatch('[0-9a-f]{40}', sha) or sha == '0' * 40:
        raise ValueError('invalid SHA')
    # For pull requests this is the synthetic merge commit, not the topic head.
    actual = subprocess.check_output(
        ['git', 'rev-parse', '--verify', 'HEAD^{commit}'], cwd=ROOT, text=True
    ).strip()
    if sha != actual:
        raise ValueError('GITHUB_SHA does not match the checked-out commit')
    results = json.loads(os.environ['CANDIDATE_NEEDS'],
                         object_pairs_hook=unique_fields, parse_constant=reject_nonfinite)
    if not isinstance(results, dict) or results.keys() != REQUIRED:
        raise ValueError('matrix mismatch')

    failed = []
    for name in sorted(REQUIRED):
        job = results[name]
        outcome = job.get('result') if isinstance(job, dict) else None
        if outcome not in ('success', 'failure', 'cancelled', 'skipped'):
            raise ValueError('missing or invalid result for ' + name)
        if outcome != 'success':
            failed.append(name)
        print(name, outcome, sha)
    if failed:
        raise ValueError('unsuccessful required jobs: ' + ', '.join(failed))


if __name__ == '__main__':
    try:
        main()
    except (KeyError, ValueError, TypeError, RecursionError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit('CANDIDATE BLOCKED: ' + str(exc))
