import subprocess,json,pathlib,hashlib,zipfile,re
R=pathlib.Path('/workspace/work/qfremote-app');E=pathlib.Path('/workspace/work/audit-evidence');base='d0a08ed3a70fccd26eb278b50bace4c266a77e1f'
def git(*a):return subprocess.check_output(['git',*a],cwd=R,text=True).strip()
refs=git('for-each-ref','--format=%(refname:short) %(objectname)','refs/remotes/origin/').splitlines()
rows=[]
for row in refs:
 n,s=row.split()
 if n.startswith('origin/ci/') or n in ['origin/3.0','origin/main']:
  files=git('diff','--name-only',base,s).splitlines()
  merged=subprocess.run(['git','merge-base','--is-ancestor',s,base],cwd=R).returncode==0
  rows.append({'branch':n[7:],'head':s,'changed_files':len(files),'merged_into_3.0':merged,'files':files})
(E/'branch-inventory.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2))
(E/'ls-remote.txt').write_text(git('ls-remote','origin'))
paths=['server/ext/ai-config.json','server/ext/license-pages.js','server/ext/orders-core.js','server/ext/page.js','server/ext/server.js','server/friends/server.js','server/nginx/qfremote-proxy','server/webapp/app.js']
drift=[]
for p in paths:
 f=R/p
 drift.append({'path':p,'exists':f.exists(),'sha256':hashlib.sha256(f.read_bytes()).hexdigest() if f.exists() else None,'renamed_candidates':git('ls-tree','-r','--name-only',base,'server/webapp').splitlines() if p.endswith('/app.js') else []})
(E/'drift.json').write_text(json.dumps(drift,indent=2))
vr=[]
for p in pathlib.Path('/workspace/work/retrieved').glob('*/MANIFEST.sha256'):
 good=bad=missing=0;details=[]
 for l in p.read_text().splitlines():
  m=re.match(r'^([0-9a-f]{64})\s+\*?(.+)$',l)
  if not m:continue
  sha,n=m.groups();f=p.parent/n
  if not f.exists():missing+=1;details.append(n)
  elif hashlib.sha256(f.read_bytes()).hexdigest()!=sha:bad+=1;details.append(n)
  else:good+=1
 vr.append({'package':p.parent.name,'good':good,'bad':bad,'missing':missing,'details':details})
(E/'nested-manifest-verification.json').write_text(json.dumps(vr,indent=2))
print(json.dumps({'branches':[{k:v for k,v in x.items() if k!='files'} for x in rows],'drift':drift,'nested':vr},ensure_ascii=False,indent=2))
print('android tracked files',len(git('ls-tree','-r','--name-only',base,'android-app').splitlines()))
