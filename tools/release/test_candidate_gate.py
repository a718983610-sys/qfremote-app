import json, os, subprocess, sys, tempfile, unittest
from pathlib import Path
import candidate_gate
ROOT=Path(__file__).resolve().parents[2]
HERE=Path(__file__).resolve().parent
SHA=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
def invoke(data,sha=SHA):
 return subprocess.run([sys.executable,HERE/'candidate_gate.py'],env={**os.environ,'GITHUB_SHA':sha,'CANDIDATE_NEEDS':json.dumps(data)},capture_output=True)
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
 def test_windows_receipt(self):
  import hashlib
  from windows_receipt_gate import check,CASES
  def run(d):
   raw=json.dumps(d);check(raw,hashlib.sha256(raw.encode()).hexdigest(),SHA)
  d={'candidate_sha':SHA,'installer_sha256':'a'*64,'bom_sha256':'b'*64,
     'cases':{k:{'result':'PASS','raw_receipt_sha256':'c'*64} for k in CASES}}
  run(d)
  with self.assertRaises(ValueError): check(json.dumps(d),'0'*64,SHA)
  for k in CASES:
   old=d['cases'][k];d['cases'][k]={'result':'SKIPPED'}
   with self.assertRaises(ValueError): run(d)
   d['cases'][k]=old
  d['candidate_sha']='0'*40
  with self.assertRaises(ValueError): run(d)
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
