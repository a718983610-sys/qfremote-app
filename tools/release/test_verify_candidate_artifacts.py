import copy,json,subprocess,sys,tempfile,unittest
from pathlib import Path
from verify_candidate_artifacts import hashfile,verify
class IdentityTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
  p=Path(self.temp.name)/'synthetic';p.write_bytes(b'identity test');self.path=p
  x={'version':'3.0.0','size':p.stat().st_size,'sha256':hashfile(p),'url':'https://app.qfremote.top/dl/example'}
  self.j={**x,'android':dict(x)};self.files={'windows':p,'android':p}
 def test_exact(self):self.assertEqual(verify(self.j,self.files,'3.0.0')['windows']['status'],'PASS_ARTIFACT_IDENTITY_ONLY')
 def test_absent(self):self.assertEqual(verify(self.j,{},'3.0.0')['android']['status'],'NOT_RUN_ARTIFACT_ABSENT')
 def test_pending_template_with_populated_fields(self):
  self.j['_pending']=True
  for r in verify(self.j,self.files,'3.0.0').values():self.assertEqual(r['status'],'FAIL')
 def test_remove_marker_before_finalizing(self):
  for marker in (False,None,0,'false'):
   with self.subTest(marker=marker):
    self.j['_pending']=marker
    self.assertEqual(verify(self.j,self.files,'3.0.0')['windows']['status'],'FAIL')
 def test_nested_android_marker(self):
  self.j['android']['_pending']=True
  results=verify(self.j,self.files,'3.0.0')
  self.assertEqual(results['windows']['status'],'PASS_ARTIFACT_IDENTITY_ONLY')
  self.assertEqual(results['android']['status'],'FAIL')
 def test_cli_wrapper_keeps_outer_pending_marker(self):
  wrapper={'_pending':True,'read':{'selected_release_fields':self.j}}
  manifest=Path(self.temp.name)/'manifest.json';manifest.write_text(json.dumps(wrapper))
  run=subprocess.run([sys.executable,str(Path(__file__).with_name('verify_candidate_artifacts.py')),str(manifest),
                      '--goal','3.0.0','--windows',str(self.path),'--android',str(self.path)],capture_output=True,text=True)
  self.assertEqual(run.returncode,2)
  self.assertTrue(all(r['status']=='FAIL' for r in json.loads(run.stdout).values()))
 def test_legacy(self):self.j['version']='2.4.4';self.assertEqual(verify(self.j,self.files,'3.0.0')['windows']['status'],'FAIL')
 def test_bad_artifact(self):self.path.write_bytes(b'wrong');self.assertEqual(verify(self.j,self.files,'3.0.0')['windows']['status'],'FAIL')
 def test_bad_fields(self):
  for k,v in [('size',True),('size',None),('sha256','a'*63),('url','https://bad.example/dl/file')]:
   with self.subTest(k=k,v=v):
    c=copy.deepcopy(self.j);c['android'][k]=v;self.assertEqual(verify(c,self.files,'3.0.0')['android']['status'],'FAIL')
if __name__=='__main__':unittest.main()
