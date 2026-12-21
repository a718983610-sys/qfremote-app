import copy,json,subprocess,sys,tempfile,unittest
from pathlib import Path
from verify_candidate_artifacts import hashfile,verify
class IdentityTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
  p=Path(self.temp.name)/'synthetic';p.write_bytes(b'identity test');self.path=p
  x={'version':'3.0.0','size':p.stat().st_size,'sha256':hashfile(p),'url':'https://app.qfremote.top/dl/example.exe'}
  self.j={**x,'android':{**x,'url':'https://app.qfremote.top/dl/example.apk'}};self.files={'windows':p,'android':p}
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
 def test_unambiguous_wrapper_still_matches_artifact_identity(self):
  from verify_candidate_artifacts import snapshot_fields
  snapshot=snapshot_fields({'read':{'selected_release_fields':self.j}})
  self.assertTrue(all(result['status']=='PASS_ARTIFACT_IDENTITY_ONLY'
                      for result in verify(snapshot,self.files,'3.0.0').values()))
 def test_wrapper_cannot_mask_pending_or_conflicting_direct_release_fields(self):
  wrappers=[
   {'read':{'_pending':False,'selected_release_fields':self.j}},
   {'version':'2.4.4','read':{'selected_release_fields':self.j}},
   {'android':{'_pending':True},'read':{'selected_release_fields':self.j}},
  ]
  for wrapper in wrappers:
   with self.subTest(fields=list(wrapper)):
    manifest=Path(self.temp.name)/'wrapped.json';manifest.write_text(json.dumps(wrapper))
    run=subprocess.run([sys.executable,str(Path(__file__).with_name('verify_candidate_artifacts.py')),
                        str(manifest),'--goal','3.0.0','--windows',str(self.path),'--android',str(self.path)],
                        capture_output=True,text=True,timeout=8)
    self.assertEqual(run.returncode,2)
    self.assertEqual(run.stderr,'')
    self.assertTrue(all(r['status']=='FAIL' for r in json.loads(run.stdout).values()))
 def test_legacy(self):self.j['version']='2.4.4';self.assertEqual(verify(self.j,self.files,'3.0.0')['windows']['status'],'FAIL')
 def test_bad_artifact(self):self.path.write_bytes(b'wrong');self.assertEqual(verify(self.j,self.files,'3.0.0')['windows']['status'],'FAIL')
 def test_bad_fields(self):
  for k,v in [('size',True),('size',None),('sha256','a'*63),('url','https://bad.example/dl/file')]:
   with self.subTest(k=k,v=v):
    c=copy.deepcopy(self.j);c['android'][k]=v;self.assertEqual(verify(c,self.files,'3.0.0')['android']['status'],'FAIL')
 def test_swapped_or_extensionless_release_links_are_rejected(self):
  for platform, name in (('windows','setup.apk'),('android','setup.exe'),
                         ('windows','setup'),('android','setup.apk.zip')):
   with self.subTest(platform=platform,name=name):
    c=copy.deepcopy(self.j)
    target=c if platform=='windows' else c['android']
    target['url']='https://app.qfremote.top/dl/'+name
    result=verify(c,self.files,'3.0.0')[platform]
    self.assertEqual(result['status'],'FAIL')
    self.assertIn('download file type does not match platform',result['reasons'])
 def test_noncanonical_distribution_urls_fail(self):
  for url in ('https://app.qfremote.top:8443/dl/file','https://app.qfremote.top/dl/../terms',
              'https://app.qfremote.top/dl/%2e%2e/terms','https://app.qfremote.top/dl/a%2fb',
              'https://app.qfremote.top/dl/a//b','https://app.qfremote.top/dl/',
              ' https://app.qfremote.top/dl/file','https://app.qfremote.top/dl/a?x=1'):
   with self.subTest(url=url):
    c=copy.deepcopy(self.j);c['android']['url']=url
    self.assertEqual(verify(c,self.files,'3.0.0')['android']['status'],'FAIL')
 def test_malformed_wrapper_or_invalid_bytes_never_claim_identity(self):
  for data in (b'[]',b'{"read":null}',b'{"read":{"selected_release_fields":[]}}',b'{not json'):
   with self.subTest(data=data):
    f=Path(self.temp.name)/'manifest.json';f.write_bytes(data)
    cmd=[sys.executable,str(Path(__file__).with_name('verify_candidate_artifacts.py')),str(f),'--goal','3.0.0']
    run=subprocess.run(cmd,capture_output=True,text=True)
    self.assertEqual(run.returncode,2)
    self.assertTrue(all(v['status']=='FAIL' for v in json.loads(run.stdout).values()))
 def test_cli_never_chooses_one_of_two_release_fields_or_emits_a_traceback(self):
  good=json.dumps(self.j)
  duplicates=[
   '{"version":"2.4.4",'+good[1:],
   '{"read":{"selected_release_fields":null,"selected_release_fields":'+good+'}}',
   good.replace('"android": {', '"android": {"size": -1,', 1),
  ]
  for label, raw in [*(('duplicate', x) for x in duplicates),
                     ('deep', '['*5000+'0'+']'*5000),
                     ('oversize', good+' '*(2*1024*1024))]:
   with self.subTest(label=label):
    f=Path(self.temp.name)/'manifest.json';f.write_text(raw)
    run=subprocess.run([sys.executable,str(Path(__file__).with_name('verify_candidate_artifacts.py')),
                        str(f),'--goal','3.0.0','--windows',str(self.path),'--android',str(self.path)],
                       capture_output=True,text=True,timeout=8)
    self.assertEqual(run.returncode,2,run.stdout or run.stderr)
    self.assertEqual(run.stderr,'')
    self.assertTrue(all(x['status']=='FAIL' for x in json.loads(run.stdout).values()))
if __name__=='__main__':unittest.main()
