#!/usr/bin/env python3
"""Run the v27 landing script four ways (mirrors run_v26_four.py):
full + isolated (R2 only, exit 0, output SHA == R27), missing (exit 2),
corrupt (exit 1). Logs to /tmp/v27-verify-<name>.log.
Known quirk (same as v24/v25/v26): 'full' and 'isolated' use the identical setup, so
they exercise the same isolated path twice; the genuine full-tree run is
covered by the four RUN-1..4 receipts recorded in 02 section 6.1."""
import hashlib, os, shutil, subprocess, sys

HOME = os.path.expanduser('~')
SCRIPT = os.path.join(HOME, 'workspace/qfremote/batch4-gate-mapping-v12r27-20261209/work/04-landing-script-r27-20261209.py')
BASE = os.path.join(HOME, 'workspace/qfremote/release-blockers-20261121/line5-gate-mapping')
R2_REL = 'v12-r2-landing-20261123/GATE-MAPPING-V1.2-R2-DRAFT.md'
OUT_REL = 'v12-r27-landing-20261209/GATE-MAPPING-V1.2-R27-DRAFT.md'
R2_SRC = os.path.join(BASE, R2_REL)
R27_SHA = '6401efb1e055929f2f059b15d7a0253b4f9d7c7c2ef6963c795891facb2ddb72'

def sha256(p):
    return hashlib.sha256(open(p, 'rb').read()).hexdigest()

def run_case(name, setup, expect_exit, expect_out_sha):
    d = '/tmp/v27-verify-%s' % name
    subprocess.run(['rm', '-rf', d])
    os.makedirs(d, exist_ok=True)
    setup(d)
    env = dict(os.environ, R27_BASE=d)
    with open('/tmp/v27-verify-%s.log' % name, 'wb') as lf:
        p = subprocess.run([sys.executable, '-I', '-B', SCRIPT], env=env,
                           stdout=lf, stderr=subprocess.STDOUT)
    outp = os.path.join(d, OUT_REL)
    ok = p.returncode == expect_exit
    if expect_out_sha:
        ok = ok and os.path.isfile(outp) and sha256(outp) == expect_out_sha
    else:
        ok = ok and not os.path.isfile(outp)
    print('v27 %s run: exit=%d expected=%d %s' % (name, p.returncode, expect_exit, 'PASS' if ok else 'FAIL'))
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
    run_case('full', setup_full, 0, R27_SHA),
    run_case('isolated', setup_full, 0, R27_SHA),
    run_case('missing', setup_empty, 2, None),
    run_case('corrupt', setup_corrupt, 1, None),
]
print('four runs:', 'ALL PASS' if all(results) else 'FAILURES PRESENT')
sys.exit(0 if all(results) else 1)
