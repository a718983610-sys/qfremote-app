"""Offline fail-closed artifact check; not a deployment command or release approval."""
import argparse,hashlib,json,re
from pathlib import Path
SHA=re.compile('[0-9a-f]{64}')
DOWNLOAD='https://app.qfremote.top/dl/'
SEGMENT=re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]*')
MAX_MANIFEST_BYTES=2*1024*1024
ARTIFACT_SUFFIX={'windows':'.exe','android':'.apk'}

def unique_fields(pairs):
 obj={}
 for key,value in pairs:
  if key in obj:raise ValueError('duplicate manifest field')
  obj[key]=value
 return obj

def read_manifest(path):
 with path.open('rb') as source:
  data=source.read(MAX_MANIFEST_BYTES+1)
 if len(data)>MAX_MANIFEST_BYTES:raise ValueError('manifest exceeds size limit')
 return snapshot_fields(json.loads(data,object_pairs_hook=unique_fields))


def canonical_download(url):
 # Reject parser normalization, encoded paths, explicit ports and empty names.
 return (isinstance(url,str) and url.startswith(DOWNLOAD) and
         all(SEGMENT.fullmatch(part) for part in url[len(DOWNLOAD):].split('/')))

def snapshot_fields(doc):
 if not isinstance(doc,dict): return {}
 if 'read' not in doc: return doc
 raw=doc['read']
 inner=raw.get('selected_release_fields') if isinstance(raw,dict) else None
 if not isinstance(inner,dict): return {}
 # Covered snapshots have exactly one representation of platform fields.
 release_keys={'version','url','size','sha256','minUsable','android','apple'}
 if release_keys.intersection(doc) or release_keys.intersection(raw):
  raise ValueError('ambiguous wrapped release fields')
 if '_pending' in doc or '_pending' in raw or '_pending' in inner:
  return {**inner,'_pending':True}
 return inner

def hashfile(p):
 h=hashlib.sha256()
 with p.open('rb') as f:
  for s in iter(lambda:f.read(1024*1024),b''): h.update(s)
 return h.hexdigest()
def verify(m, files, goal):
 out={}
 for name in ('windows','android'):
  r=(m if name=='windows' else m.get('android')) if isinstance(m,dict) else None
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
  elif not canonical_download(url):errors.append('download is not a canonical path on the approved HTTPS origin')
  elif not url.lower().endswith(ARTIFACT_SUFFIX[name]):errors.append('download file type does not match platform')
  has_file=bool(p and p.is_file())
  if has_file:
   if p.stat().st_size!=n:errors.append('downloaded byte count mismatch')
   if hashfile(p)!=h:errors.append('downloaded SHA-256 mismatch')
  out[name]={'status':'FAIL' if errors else 'PASS_ARTIFACT_IDENTITY_ONLY' if has_file else 'NOT_RUN_ARTIFACT_ABSENT','reasons':errors}
 return out
def main():
 k=argparse.ArgumentParser();k.add_argument('manifest',type=Path);k.add_argument('--goal',required=True);k.add_argument('--windows',type=Path);k.add_argument('--android',type=Path)
 a=k.parse_args()
 try:
  j=read_manifest(a.manifest)
 except (OSError, ValueError, RecursionError):
  o={name:{'status':'FAIL','reasons':['manifest unavailable or malformed']} for name in ('windows','android')}
 else:
  o=verify(j,{'windows':a.windows,'android':a.android},a.goal)
 print(json.dumps(o,indent=2,ensure_ascii=False));return 0 if all(x['status']=='PASS_ARTIFACT_IDENTITY_ONLY' for x in o.values()) else 2
if __name__=='__main__':raise SystemExit(main())
