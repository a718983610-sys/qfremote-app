import json, os, subprocess, sys, tempfile, unittest
from pathlib import Path
import candidate_gate
ROOT=Path(__file__).resolve().parents[2]
HERE=Path(__file__).resolve().parent
SHA=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
def invoke(data,sha=SHA):
 return invoke_raw(json.dumps(data),sha)

def invoke_raw(raw,sha=SHA):
 return subprocess.run([sys.executable,HERE/'candidate_gate.py'],env={**os.environ,'GITHUB_SHA':sha,'CANDIDATE_NEEDS':raw},capture_output=True)
class Gate(unittest.TestCase):
 def test_required(self):
  good={k:{'result':'success'} for k in candidate_gate.REQUIRED}
  self.assertEqual(invoke(good).returncode,0)
  for k in good:
   for v in ('missing','skipped','cancelled','failure','neutral','timed_out'):
    with self.subTest(k=k,v=v):
     m=dict(good)
     if v=='missing': del m[k]
     else: m[k]={'result':v}
     self.assertNotEqual(invoke(m).returncode,0)
  self.assertNotEqual(invoke(good,'not-a-sha').returncode,0)
 def test_checkout_binding(self):
  good={k:{'result':'success','outputs':{}} for k in candidate_gate.REQUIRED}
  self.assertEqual(invoke(good).returncode,0)
  for sha in ('0'*40, ('b' if SHA[0]=='a' else 'a')+SHA[1:]):
   with self.subTest(sha=sha):
    result=invoke(good,sha)
    self.assertNotEqual(result.returncode,0)
    self.assertIn(b'CANDIDATE BLOCKED:',result.stderr)
    self.assertNotIn(b'success',result.stdout)
 def test_ambiguous_matrix_is_blocked(self):
  good={k:{'result':'success'} for k in sorted(candidate_gate.REQUIRED)}
  raw=json.dumps(good)
  cases=['{"windows": {"result": "failure"}, '+raw[1:],
         raw.replace('"result": "success"','"result": "cancelled", "result": "success"',1),
         raw.replace('"result": "success"','"result": "success", "outputs": {"a": NaN}',1)]
  for i,bad in enumerate(cases):
   with self.subTest(case=i):
    result=invoke_raw(bad)
    self.assertNotEqual(result.returncode,0)
    self.assertIn(b'CANDIDATE BLOCKED:',result.stderr)
    self.assertNotIn(b'success',result.stdout)
 def test_bad_job_does_not_print_raw_payload(self):
  good={k:{'result':'success'} for k in candidate_gate.REQUIRED}
  good['windows']={'result':{'reason':'fixture-payload'}}
  result=invoke(good)
  self.assertNotEqual(result.returncode,0)
  self.assertNotIn(b'fixture-payload',result.stdout+result.stderr)
 def test_windows_receipt(self):
  # Negative control on the real checkout only; all synthetic successes live in a disposable tree.
  env={k:v for k,v in os.environ.items() if not k.startswith('QFR_WINDOWS_')}
  env['GITHUB_SHA']=SHA
  result=subprocess.run([sys.executable,HERE/'windows_receipt_gate.py'],env=env,capture_output=True,text=True)
  self.assertEqual(result.returncode,1)
  self.assertEqual(result.stderr.strip(),'WINDOWS EVIDENCE BLOCKED: no matching independently pinned acceptance record')
 def test_release_missing_and_signature(self):
  import hashlib
  with tempfile.TemporaryDirectory() as d:
   p=Path(d); exe=p/'QFRemote-Setup-v3.0.0.exe'; apk=p/'QFRemote-v3.0.0.apk'
   # Inert text fixtures; no signing key or executable content.
   exe.write_bytes(b'fixture-win');apk.write_bytes(b'fixture-android')
   def rec(f): return dict(version='3.0.0',minUsable='3.0.0',size=f.stat().st_size,sha256=hashlib.sha256(f.read_bytes()).hexdigest(),url='https://app.qfremote.top/dl/'+f.name)
   doc={**rec(exe),'android':rec(apk),'candidate_sha':SHA,'interop':{'minVersion':'3.0.0'}}
   m=p/'release.json';m.write_text(json.dumps(doc));cmd=[sys.executable,HERE/'verify_frozen_release.py','--sha',SHA,'--manifest',m,'--windows',exe,'--android',apk]
   a=subprocess.run(cmd,capture_output=True,text=True);self.assertNotEqual(a.returncode,0);self.assertIn('签名',a.stderr+a.stdout)
   doc['candidate_sha']='0'*40;m.write_text(json.dumps(doc));self.assertIn('frozen SHA',subprocess.run(cmd,capture_output=True,text=True).stderr)
   apk.unlink();doc['candidate_sha']=SHA;m.write_text(json.dumps(doc));self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
if __name__=='__main__': unittest.main()
