"""Offline fail-closed artifact check; not a deployment command or release approval."""
import argparse,hashlib,json,re
from pathlib import Path
from urllib.parse import urlsplit
SHA=re.compile('[0-9a-f]{64}')
def hashfile(p):
 h=hashlib.sha256()
 with p.open('rb') as f:
  for s in iter(lambda:f.read(1024*1024),b''): h.update(s)
 return h.hexdigest()
def verify(m, files, goal):
 out={}
 for name in ('windows','android'):
  r=m if name=='windows' else m.get('android')
  p=files.get(name)
  errors=[]
  if not isinstance(r,dict):
   out[name]={'status':'FAIL','reasons':['missing platform manifest']}; continue
  # The distribution template requires removal of this marker, not falsifying its value.
  if '_pending' in m or '_pending' in r:errors.append('pending template is not a finalized manifest')
  if r.get('version')!=goal:errors.append('version differs from pinned release target')
  n=r.get('size'); h=r.get('sha256'); url=r.get('url')
  if type(n) is not int or n<=0:errors.append('size must be a positive integer')
  if not isinstance(h,str) or not SHA.fullmatch(h):errors.append('missing or malformed SHA-256')
  if not isinstance(url,str):errors.append('missing download URL')
  else:
   try:
    u=urlsplit(url)
    if u.scheme!='https' or u.hostname!='app.qfremote.top' or u.username or u.password or not u.path.startswith('/dl/') or u.query or u.fragment:
     errors.append('download is not the approved HTTPS host/path')
   except ValueError:errors.append('invalid URL')
  has_file=bool(p and p.is_file())
  if has_file:
   if p.stat().st_size!=n:errors.append('downloaded byte count mismatch')
   if hashfile(p)!=h:errors.append('downloaded SHA-256 mismatch')
  out[name]={'status':'FAIL' if errors else 'PASS_ARTIFACT_IDENTITY_ONLY' if has_file else 'NOT_RUN_ARTIFACT_ABSENT','reasons':errors}
 return out
def main():
 k=argparse.ArgumentParser();k.add_argument('manifest',type=Path);k.add_argument('--goal',required=True);k.add_argument('--windows',type=Path);k.add_argument('--android',type=Path)
 a=k.parse_args();doc=json.loads(a.manifest.read_bytes());j=doc.get('read',{}).get('selected_release_fields',doc)
 if '_pending' in doc:j={**j,'_pending':doc['_pending']}
 o=verify(j,{'windows':a.windows,'android':a.android},a.goal)
 print(json.dumps(o,indent=2,ensure_ascii=False));return 0 if all(x['status']=='PASS_ARTIFACT_IDENTITY_ONLY' for x in o.values()) else 2
if __name__=='__main__':raise SystemExit(main())
