#!/usr/bin/env python3
"""D112-F02 exception fixtures (D-case residue note updated) for the v26 script (controlled, in-process):
A. temp-write I/O failure -> exit 1, no output, no .tmp residue,
   receipt "temp write failed" + "target untouched", no OK.
B. read-back I/O failure -> exit 1, output EXISTS with R26 SHA
   (target already replaced), receipt "target already replaced" +
   "could not be re-verified", no OK.
C. os.replace failure (old target pre-created) -> exit 1, old target intact,
   no .tmp residue, receipt "atomic replace failed" + "target untouched", no OK.
D. (D106-F04 composite) temp write fails AFTER a partial .tmp was written,
   AND the cleanup unlink also fails -> exit 1, old target intact, .tmp
   REMAINS, BOTH receipts present ("temp write failed" + "cleanup also
   failed") + "residue at", no OK. The original receipt must not be
   overwritten by the cleanup traceback.
E. (D108-F05 NEW) parent-mkdir failure before the atomic write -> exit 1,
   no output, no .tmp, receipt "parent mkdir failed" + "target untouched"
   + "no output written", no OK, no .failed file. Forced by occupying the
   output parent path with a regular file so mkdir raises FileExistsError
   (an OSError subclass) -- the same except branch the reviewer would hit by
   patching mkdir to raise.
E2. (D108-F05 NEW) parent-mkdir failure inside an identity branch -> force a
   SHA mismatch first, then stub Path.mkdir to raise OSError -> exit 1,
   BOTH receipts present ("R26 draft SHA mismatch" + "parent mkdir failed"),
   target untouched, NO .failed file written, no OK. The original mismatch
   receipt must never be swallowed by the mkdir failure.
Each fixture drives the real main() with exactly the named I/O operation(s)
stubbed to raise OSError; all other I/O is real."""
import hashlib, importlib.util, io, os, pathlib, shutil, sys
from contextlib import redirect_stdout, redirect_stderr
from unittest import mock

HOME = os.path.expanduser('~')
SCRIPT = os.path.join(HOME, 'workspace/qfremote/batch4-gate-mapping-v12r26-20261209/04-landing-script-r26-20261209.py')
BASE_SRC = os.path.join(HOME, 'workspace/qfremote/release-blockers-20261121/line5-gate-mapping')
R2_REL = 'v12-r2-landing-20261123/GATE-MAPPING-V1.2-R2-DRAFT.md'
OUT_REL = 'v12-r26-landing-20261209/GATE-MAPPING-V1.2-R26-DRAFT.md'
R26_SHA = '76eb2e3a26ff354a6da54c1a94c7e8f18a7821abc4acf0c0e274d501250299fb'

def sha256(p):
    return hashlib.sha256(open(p, 'rb').read()).hexdigest()

def load_module(base_dir, name):
    os.environ['R26_BASE'] = base_dir
    spec = importlib.util.spec_from_file_location(name, SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

def prep_base(name, old_target=False):
    d = '/tmp/v26-f05-%s' % name
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(os.path.join(d, 'v12-r2-landing-20261123'), exist_ok=True)
    shutil.copyfile(os.path.join(BASE_SRC, R2_REL), os.path.join(d, R2_REL))
    if old_target:
        out_dir = os.path.join(d, 'v12-r26-landing-20261209')
        os.makedirs(out_dir, exist_ok=True)
        open(os.path.join(d, OUT_REL), 'wb').write(b'OLD TARGET\n')
    return d

def run_main(mod):
    buf_out, buf_err = io.StringIO(), io.StringIO()
    code = None
    with redirect_stdout(buf_out), redirect_stderr(buf_err):
        try:
            mod.main()
        except SystemExit as e:
            code = e.code
    return code, buf_out.getvalue() + buf_err.getvalue()

def residue(d):
    out_dir = os.path.join(d, 'v12-r26-landing-20261209')
    if not os.path.isdir(out_dir):
        return []
    return sorted(os.listdir(out_dir))

results = []

# --- Fixture A: temp-write failure ---
d = prep_base('tmpwrite')
mod = load_module(d, 'v26_a')
real_write_text = pathlib.Path.write_text
def failing_write(self, *a, **k):
    if str(self).endswith('.tmp'):
        raise OSError('simulated ENOSPC on temp write')
    return real_write_text(self, *a, **k)
with mock.patch.object(pathlib.Path, 'write_text', failing_write):
    code, log = run_main(mod)
outp = os.path.join(d, OUT_REL)
ok = (code == 1 and not os.path.isfile(outp) and residue(d) == []
      and 'temp write failed' in log and 'target untouched' in log
      and '\nOK\n' not in log)
print('fixture A temp-write: exit=%s residue=%s %s' % (code, residue(d), 'PASS' if ok else 'FAIL'))
results.append(ok)

# --- Fixture B: read-back failure (replace succeeds, read raises) ---
d = prep_base('readback')
mod = load_module(d, 'v26_b')
real_sha256 = mod.sha256
out_path = mod.R26
def failing_sha(p):
    if pathlib.Path(p) == out_path:
        raise OSError('simulated EIO on read-back')
    return real_sha256(p)
with mock.patch.object(mod, 'sha256', failing_sha):
    code, log = run_main(mod)
outp = os.path.join(d, OUT_REL)
ok = (code == 1 and os.path.isfile(outp) and sha256(outp) == R26_SHA
      and 'target already replaced' in log and 'could not be re-verified' in log
      and '\nOK\n' not in log)
print('fixture B read-back: exit=%s out_sha_ok=%s %s' % (code, os.path.isfile(outp) and sha256(outp) == R26_SHA, 'PASS' if ok else 'FAIL'))
results.append(ok)

# --- Fixture C: os.replace failure, old target must stay intact ---
d = prep_base('replace', old_target=True)
old_sha = sha256(os.path.join(d, OUT_REL))
mod = load_module(d, 'v26_c')
def failing_replace(src, dst):
    raise OSError('simulated EXDEV on replace')
with mock.patch.object(os, 'replace', failing_replace):
    code, log = run_main(mod)
outp = os.path.join(d, OUT_REL)
ok = (code == 1 and os.path.isfile(outp) and sha256(outp) == old_sha
      and residue(d) == ['GATE-MAPPING-V1.2-R26-DRAFT.md']
      and 'atomic replace failed' in log and 'target untouched' in log
      and '\nOK\n' not in log)
print('fixture C replace: exit=%s old_target_intact=%s residue=%s %s' % (code, os.path.isfile(outp) and sha256(outp) == old_sha, residue(d), 'PASS' if ok else 'FAIL'))
results.append(ok)

# --- Fixture D: composite (D106-F04) -- partial .tmp + cleanup unlink failure ---
d = prep_base('composite', old_target=True)
old_sha = sha256(os.path.join(d, OUT_REL))
mod = load_module(d, 'v26_d')
real_unlink = pathlib.Path.unlink
def failing_write_d(self, *a, **k):
    if str(self).endswith('.tmp'):
        # write a partial .tmp first, then fail -- residue must be real
        with open(str(self), 'wb') as f:
            f.write(b'PARTIAL\n')
        raise OSError('simulated ENOSPC on temp write')
    return real_write_text(self, *a, **k)
def failing_unlink_d(self, *a, **k):
    if str(self).endswith('.tmp'):
        raise OSError('simulated EACCES on cleanup unlink')
    return real_unlink(self, *a, **k)
with mock.patch.object(pathlib.Path, 'write_text', failing_write_d), \
     mock.patch.object(pathlib.Path, 'unlink', failing_unlink_d):
    code, log = run_main(mod)
outp = os.path.join(d, OUT_REL)
tmp_name = 'GATE-MAPPING-V1.2-R26-DRAFT.md.tmp'
ok = (code == 1 and os.path.isfile(outp) and sha256(outp) == old_sha
      and residue(d) == ['GATE-MAPPING-V1.2-R26-DRAFT.md', tmp_name]
      and os.path.isfile(os.path.join(d, 'v12-r26-landing-20261209', tmp_name))
      and open(os.path.join(d, 'v12-r26-landing-20261209', tmp_name), 'rb').read() == b'PARTIAL\n'
      and 'temp write failed' in log and 'cleanup also failed' in log
      and 'target untouched' in log and 'residue at' in log
      and '\nOK\n' not in log)
_tmp_bytes = os.path.getsize(os.path.join(d, 'v12-r26-landing-20261209', tmp_name)) if os.path.isfile(os.path.join(d, 'v12-r26-landing-20261209', tmp_name)) else -1
print('fixture D composite: exit=%s residue=%s tmp_bytes=%s %s' % (code, residue(d), _tmp_bytes, 'PASS' if ok else 'FAIL'))
print('D-case residue note: this round .tmp = %s B (fixture-written PARTIAL content, fixture-dependent); NOT 150 B (D112 reviewer own v25 measurement, no in-package log) and NOT 147 B (v24 run value in inner REPLAY.tsv)' % _tmp_bytes)
results.append(ok)

# --- Fixture E: (D108-F05 NEW) atomic-write parent mkdir failure ---
# Occupy the output parent path with a regular file: _ensure_parent(R26.parent)
# calls mkdir(parents=True, exist_ok=True) on a path that is a file, which
# raises FileExistsError (OSError). Same except branch as a patched-mkdir raise.
d = prep_base('mkdir')
out_dir = os.path.join(d, 'v12-r26-landing-20261209')
open(out_dir, 'wb').write(b'NOT A DIRECTORY\n')
mod = load_module(d, 'v26_e')
code, log = run_main(mod)
outp = os.path.join(d, OUT_REL)
ok = (code == 1 and not os.path.isfile(outp)
      and not os.path.exists(os.path.join(d, 'v12-r26-landing-20261209.failed'))
      and 'parent mkdir failed' in log and 'target untouched' in log
      and 'no output written' in log
      and '\nOK\n' not in log)
print('fixture E parent-mkdir: exit=%s %s' % (code, 'PASS' if ok else 'FAIL'))
results.append(ok)

# --- Fixture E2: (D108-F05 NEW) identity-branch parent mkdir failure ---
# Force a SHA mismatch (corrupt the expected SHA), then stub Path.mkdir to
# raise OSError: the identity branch must print BOTH the mismatch receipt and
# the mkdir receipt, write no .failed file, and exit 1.
d = prep_base('mkdirbranch', old_target=True)
old_sha = sha256(os.path.join(d, OUT_REL))
mod = load_module(d, 'v26_e2')
mod.EXPECTED_R26_SHA = '0' * 64
real_mkdir = pathlib.Path.mkdir
def failing_mkdir(self, *a, **k):
    raise OSError('simulated EACCES on parent mkdir')
with mock.patch.object(pathlib.Path, 'mkdir', failing_mkdir):
    code, log = run_main(mod)
outp = os.path.join(d, OUT_REL)
failed_path = os.path.join(d, 'v12-r26-landing-20261209.failed')
ok = (code == 1 and os.path.isfile(outp) and sha256(outp) == old_sha
      and not os.path.exists(failed_path)
      and 'R26 draft SHA mismatch' in log and 'parent mkdir failed' in log
      and 'failed candidate NOT saved' in log and 'target untouched' in log
      and '\nOK\n' not in log)
print('fixture E2 identity-branch mkdir: exit=%s %s' % (code, 'PASS' if ok else 'FAIL'))
results.append(ok)

print('F05 fixtures:', 'ALL PASS' if all(results) else 'FAILURES PRESENT')
sys.exit(0 if all(results) else 1)
