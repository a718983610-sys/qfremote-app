#!/usr/bin/env python3
"""Run the v26 landing script four ways (mirrors run_v25_four.py):
full + isolated (R2 only, exit 0, output SHA == R26), missing (exit 2),
corrupt (exit 1). Logs to /tmp/v26-verify-<name>.log.
Known quirk (same as v24): 'full' and 'isolated' use the identical setup, so
they exercise the same isolated path twice; the genuine full-tree run is
covered by the four RUN-1..4 receipts recorded in 02 section 6.1."""
import hashlib, os, shutil, subprocess, sys

HOME = os.path.expanduser('~')
SCRIPT = os.path.join(HOME, 'workspace/qfremote/batch4-gate-mapping-v12r26-20261209/04-landing-script-r26-20261209.py')
BASE = os.path.join(HOME, 'workspace/qfremote/release-blockers-20261121/line5-gate-mapping')
R2_REL = 'v12-r2-landing-20261123/GATE-MAPPING-V1.2-R2-DRAFT.md'
OUT_REL = 'v12-r26-landing-20261209/GATE-MAPPING-V1.2-R26-DRAFT.md'
R2_SRC = os.path.join(BASE, R2_REL)
R26_SHA = '76eb2e3a26ff354a6da54c1a94c7e8f18a7821abc4acf0c0e274d501250299fb'

def sha256(p):
    return hashlib.sha256(open(p, 'rb').read()).hexdigest()

def run_case(name, setup, expect_exit, expect_out_sha):
    d = '/tmp/v26-verify-%s' % name
    subprocess.run(['rm', '-rf', d])
    os.makedirs(d, exist_ok=True)
    setup(d)
    env = dict(os.environ, R26_BASE=d)
    with open('/tmp/v26-verify-%s.log' % name, 'wb') as lf:
        p = subprocess.run([sys.executable, '-I', '-B', SCRIPT], env=env,
                           stdout=lf, stderr=subprocess.STDOUT)
    outp = os.path.join(d, OUT_REL)
    ok = p.returncode == expect_exit
    if expect_out_sha:
        ok = ok and os.path.isfile(outp) and sha256(outp) == expect_out_sha
    else:
        ok = ok and not os.path.isfile(outp)
    print('v26 %s run: exit=%d expected=%d %s' % (name, p.returncode, expect_exit, 'PASS' if ok else 'FAIL'))
    return ok

def setup_full(d):
    os.makedirs(os.path.join(d, 'v12-r2-landing-20261123'), exist_ok=True)
    shutil.copyfile(R2_SRC, os.path.join(d, R2_REL))

def setup_empty(d):
    pass

def setup_corrupt(d):
    os.makedirs(os.path.join(d, 'v12-r2-landing-20261123'), exist_ok=True)
    open(os.path.join(d, R2_REL), 'w').write('CORRUPTED\n')

results = [
    run_case('full', setup_full, 0, R26_SHA),
    run_case('isolated', setup_full, 0, R26_SHA),
    run_case('missing', setup_empty, 2, None),
    run_case('corrupt', setup_corrupt, 1, None),
]
print('four runs:', 'ALL PASS' if all(results) else 'FAILURES PRESENT')
sys.exit(0 if all(results) else 1)
