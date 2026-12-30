#!/usr/bin/env python3
"""Verify recorded candidates in an owned temporary worktree; never deploy or push."""
from pathlib import Path
import argparse, json, os, re, subprocess, tempfile
parser=argparse.ArgumentParser()
parser.add_argument('--deps',type=Path,help='Existing node_modules with ws and libsodium-wrappers-sumo')
parser.add_argument('--output',type=Path,required=True)
args=parser.parse_args()
root=Path(__file__).resolve().parents[2]
manifest=json.loads((Path(__file__).parent/'evidence/checks.json').read_text())
out=args.output.resolve();out.mkdir(parents=True,exist_ok=True)
env=os.environ.copy()
if args.deps:env['NODE_PATH']=str(args.deps.resolve())+os.pathsep+env.get('NODE_PATH','')
deps=(args.deps or root/'server/friends/chat/node_modules').resolve()
if not deps.is_dir():raise SystemExit('Provide --deps or install server/friends/chat dependencies first')
location=Path(tempfile.mkdtemp(prefix='growth-commit-check-'))
work=location/'worktree'
def run(*command,cwd=work,check=True):
    p=subprocess.run(command,cwd=cwd,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,env=env)
    if check and p.returncode:raise RuntimeError(p.stdout)
    return p
def git(*command):return run('git',*command,cwd=root).stdout.strip()
run('git','worktree','add','--detach',str(work),manifest['base'],cwd=root)
(work/'server/friends/chat/node_modules').symlink_to(deps,target_is_directory=True)
results=[];failures=[]
try:
    for recorded in manifest['fixes']:
        revision=recorded['rev'];files=recorded['tests'];key=recorded['name']
        changed=git('diff','--name-only',revision+'^',revision).splitlines()
        transplanted=files+[f for f in changed if re.match(r'android-app/test/growth_.*\.dart$',f)]
        row={'rev':revision,'name':key,'tests':files}
        def check(mode,tests,expected_pass):
            result=run('node','--test','--test-reporter=tap','--test-timeout=30000',*tests,check=False)
            (out/(key+'-'+mode+'.tap')).write_text(result.stdout)
            counts={name:int(value) for name,value in re.findall(r'^# (tests|pass|fail|cancelled|skipped|todo) (\d+)',result.stdout,re.M)}
            counts['exit']=result.returncode;row[mode]=counts
            good=(result.returncode==0) if expected_pass else result.returncode!=0 and counts.get('fail',0)>0
            if not good or counts.get('cancelled',0) or counts.get('skipped',0):failures.append((key,mode,counts))
        for mode,target in [('red-parent',revision+'^'),('pick',manifest['foundation']),('revert',manifest['head'])]:
            run('git','switch','--detach',target)
            if mode=='red-parent':
                run('git','restore','--source='+revision,'--staged','--worktree','--',*transplanted)
                check(mode,files,False)
            else:
                operation='cherry-pick' if mode=='pick' else 'revert'
                p=run('git',operation,*(['--no-edit'] if mode=='revert' else []),revision,check=False)
                (out/(key+'-'+mode+'.out')).write_text(p.stdout);row[mode]=p.returncode==0
                if p.returncode:
                    failures.append((key,mode,p.stdout));run('git',operation,'--abort')
                elif mode=='pick':check('green-pick',files,True)
                else:check('green-revert',run('git','ls-files','server/ext/test-growth-*.cjs').stdout.splitlines(),True)
            run('git','reset','--hard')
            run('git','clean','-fd','--',*transplanted)
        results.append(row);print(key,json.dumps(row),flush=True)
finally:
    run('git','worktree','remove','--force',str(work),cwd=root)
    location.rmdir()
(out/'checks.json').write_text(json.dumps({**manifest,'fixes':results},indent=2)+'\n')
if failures:raise SystemExit(json.dumps(failures,indent=2))
