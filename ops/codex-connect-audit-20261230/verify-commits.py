#!/usr/bin/env python3
"""Reproduce red/green and individual pick/revert in owned disposable worktrees."""
import argparse,json,os,re,subprocess,tempfile,shutil
from pathlib import Path
p=argparse.ArgumentParser()
p.add_argument('--deps',type=Path,required=True)
p.add_argument('--dart',type=Path,required=True)
p.add_argument('--output',type=Path,required=True)
p.add_argument('--only',help='Comma-separated issue IDs')
p.add_argument('--resume',action='store_true',help='Reuse completed rows with matching commit IDs')
p.add_argument('--refresh-reverts',action='store_true',help='Recheck cached fixes against the current candidate head')
args=p.parse_args()
root=Path(__file__).resolve().parents[2]
manifest=json.loads((Path(__file__).parent/'evidence/checks.json').read_text())
out=args.output.resolve();out.mkdir(parents=True,exist_ok=True)
base=manifest['baseline'];head=subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip()
location=Path(tempfile.mkdtemp(prefix='connect-verify-',dir=out.parent))
work=location/'worktree'
def cmd(*c,check=True):
 return subprocess.run(c,cwd=work if work.exists() else root,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,check=check)
subprocess.run(['git','worktree','add','--detach',str(work),base],cwd=root,check=True,stdout=subprocess.DEVNULL)
env={**os.environ,'GROWTH_DART':str(args.dart.resolve()),'TMPDIR':str(location),'NODE_PATH':str(args.deps.resolve())}
results=json.loads((out/'checks-result.json').read_text()) if args.resume and (out/'checks-result.json').exists() else []
def reset(target):
 cmd('git','cherry-pick','--abort',check=False);cmd('git','revert','--abort',check=False)
 cmd('git','reset','--hard',target)
 for f in work.glob('server/ext/test-connect-*.cjs'):
  if subprocess.run(['git','ls-files','--error-unmatch',str(f.relative_to(work))],cwd=work,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode:f.unlink()
 if not (work/'node_modules').exists():(work/'node_modules').symlink_to(args.deps.resolve(),target_is_directory=True)
def test(item,phase,files=None):
 proc=subprocess.run(['node','--test','--test-concurrency=3','--test-reporter=tap','--test-timeout=30000',*(files or [item['test']])],cwd=work,env=env,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=180)
 (out/(item['id']+'-'+phase+'.tap')).write_text(proc.stdout)
 def n(name):
  m=re.search(r'^# '+name+r' (\d+)$',proc.stdout,re.M);return int(m[1]) if m else None
 return {'exit':proc.returncode,**{k:n(k) for k in ['tests','pass','fail','cancelled','skipped']}}
try:
 for item in manifest['fixes']:
  if args.only and item['id'] not in args.only.split(','):continue
  cached=next((r for r in results if r['id']==item['id'] and r['commit']==item['commit']),None) if args.resume else None
  if cached and cached.get('revert_head')==head and not args.refresh_reverts:continue
  source=cmd('git','show',item['commit']+':'+item['test']).stdout
  if cached:row=dict(cached)
  else:
   reset(item['commit']+'^')
   (work/item['test']).write_text(source)
   row={'id':item['id'],'commit':item['commit'],'red':test(item,'parent-red')}
   reset(item['commit'])
   row['green']=test(item,'green')
   reset(base)
   pick=cmd('git','cherry-pick',item['commit'],check=False)
   (out/(item['id']+'-pick.out')).write_text(pick.stdout)
   row['pick_exit']=pick.returncode
   if pick.returncode==0:row['picked_green']=test(item,'picked-green')
  reset(head)
  revert=cmd('git','revert','--no-edit',item['commit'],check=False)
  (out/(item['id']+'-revert.out')).write_text(revert.stdout)
  row['revert_exit']=revert.returncode
  if revert.returncode==0:
   (work/item['test']).write_text(source)
   row['reverted_red']=test(item,'reverted-red')
   others=[v['test'] for v in manifest['fixes'] if v['id']!=item['id']]
   row['remaining_green']=test(item,'remaining-green',others)
  row['revert_head']=head
  results=[r for r in results if r['id']!=item['id']]+[row]
  (out/'checks-result.json').write_text(json.dumps(results,indent=2)+'\n')
  print(json.dumps(row),flush=True)
finally:
 subprocess.run(['git','worktree','remove','--force',str(work)],cwd=root,stdout=subprocess.DEVNULL)
 shutil.rmtree(location,ignore_errors=True)
failed=[r['id'] for r in results if r['red']['exit']==0 or not r['red']['fail'] or r['green']['exit']!=0 or r.get('pick_exit')!=0 or r.get('picked_green',{}).get('exit')!=0 or r.get('revert_exit')!=0 or not r.get('reverted_red',{}).get('fail') or r.get('remaining_green',{}).get('exit')!=0]
print('FAILED: '+','.join(failed),flush=True)
raise SystemExit(bool(failed))
