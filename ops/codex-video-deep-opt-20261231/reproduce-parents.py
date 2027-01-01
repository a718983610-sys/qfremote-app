"""Copy only each new regression test onto its actual fix parent, then run it.

No production access. Needs Node, jpeg-js/ws on NODE_PATH, and a NEW worktree
path. Parent failures are expected evidence; green results must exit zero.
"""
import argparse,json,pathlib,re,subprocess,os
p=argparse.ArgumentParser();p.add_argument('--worktree',required=True);p.add_argument('--evidence',required=True);p.add_argument('--only');a=p.parse_args()
repo=pathlib.Path(__file__).resolve().parents[2];work=pathlib.Path(a.worktree);evidence=pathlib.Path(a.evidence)
if work.exists():raise SystemExit('Refusing to overwrite an existing worktree path')
evidence.mkdir(parents=True,exist_ok=True)
base='b7a1293b572952941ecb17786415091c6a7329dc'
def git(*args,cwd=repo):return subprocess.check_output(['git',*args],cwd=cwd,text=True).strip()
head=git('rev-parse','HEAD');commits=dict(line.split('\t',1)[::-1] for line in git('log','--format=%H%x09%s',base+'..'+head).splitlines())
cases=[
 ('static','fix(video): suppress unchanged picture delivery without stopping transport',['server/assistbridge/tests/video-static-content.test.cjs','integrations/qfremote-ai/tests/static-snapshot-quota.test.mjs']),
 ('picture-input','fix(input): keep JPEG lock heuristics out of authorized control',['server/assistbridge/tests/input-picture-diagnostic.test.cjs']),
 ('static-idle','fix(video): retain complete static desktops across idle intervals',['server/assistbridge/tests/static-idle-recovery.test.cjs']),
 ('frame-order','fix(stream): resubscribe instead of painting regressing frame sequences',['integrations/qfremote-ai/tests/frame-order.test.mjs']),
 ('structural','fix(snapshot): describe pixel coverage independently of quiet time',['server/assistbridge/tests/snapshot-structural-complete.test.cjs']),
 ('snapshot-compose','fix(snapshot): compose received tile coverage without forcing a host refresh',['server/assistbridge/tests/snapshot-composite-route.test.cjs','server/assistbridge/tests/snapshot-event-loop.test.cjs']),
 ('cursor','fix(cursor): forward host shape telemetry outside picture delivery',['server/assistbridge/tests/cursor-plane.test.cjs']),
 ('receipt-deadline','fix(input): keep receipt observation deadlines off the host execution path',['server/assistbridge/tests/receipt-deadline-observation.test.cjs']),
 ('snapshot-age','fix(snapshot): expose observation age without refusing complete pixels',['server/assistbridge/tests/snapshot-age-observation.test.cjs']),
 ('held-input','fix(input): keep held keys and drags independent of missing receipts',['server/assistbridge/tests/receipt-no-input-veto.test.cjs']),
 ('queue','fix(input): leave queued action expiry to explicit caller settings',['server/assistbridge/tests/input-queue-default.test.cjs']),
 ('verified-execution','fix(receipt): require bound independent verification before confirming host execution',['server/assistbridge/tests/receipt-verifier-required.test.cjs']),
 ('backpressure-pacing','fix(video): pace persistent write pressure and restore the requested rate',['server/assistbridge/tests/backpressure-rate.test.cjs']),
 ('credential-state','fix(state): retain corrupt or externally changed credential files',['server/assistbridge/tests/token-state-corruption.test.cjs']),
 ('credential-commit','fix(state): report failed credential commits and roll back memory',['server/assistbridge/tests/token-persist-failure.test.cjs']),
 ('observe-age','fix(snapshot): retain quiet desktops in the legacy observation stream',['server/assistbridge/tests/observe-age-observation.test.cjs']),
 ('legacy-health','fix(connect): keep legacy health telemetry out of dispatch and lifecycle',['server/assistbridge/tests/health-display-only.test.cjs']),
 ('authority-age','fix(video): keep signed authority age diagnostic without bypassing permissions',['server/assistbridge/tests/authority-age-observation.test.cjs']),
 ('websocket-observation','fix(transport): observe missing pongs without closing writable sockets',['server/assistbridge/tests/ws-observation-only.test.cjs','server/ext/lea/test/channel-continuity.test.cjs']),
 ('batch-unconfirmed','fix(input): keep batch execution evidence honest without delaying writes',['server/assistbridge/tests/receipt-batch-unconfirmed.test.cjs']),
]
if a.only:cases=[case for case in cases if case[0] in a.only.split(',')]
subprocess.run(['git','worktree','add','--detach',str(work),base],cwd=repo,check=True,stdout=subprocess.DEVNULL)
results=[]
for name,subject,files in cases:
 fix=commits[subject];parent=git('rev-parse',fix+'^')
 for phase,revision in [('parent',parent),('fixed',fix)]:
  subprocess.run(['git','checkout','--detach',revision],cwd=work,check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  copied=[]
  for i,file in enumerate(files):
   source=repo/file;dest=work/pathlib.Path(file).parent/('qfr-task-repro-'+str(i)+source.suffix)
   dest.write_bytes(source.read_bytes());copied.append(str(dest))
  cmd=['node','--test','--test-reporter=tap',*copied]
  run=subprocess.run(cmd,cwd=work,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,timeout=400)
  log=evidence/(phase+'-'+name+'.tap');log.write_text(run.stdout)
  number=lambda field:int(re.findall(r'^# '+field+r' (\d+)\s*$',run.stdout,re.M)[-1]) if re.search(r'^# '+field+r' (\d+)\s*$',run.stdout,re.M) else None
  row={'case':name,'phase':phase,'fix':fix,'revision':revision,'exitCode':run.returncode,'tests':number('tests'),'pass':number('pass'),'fail':number('fail'),'log':str(log)}
  row['expected']=(run.returncode!=0 and (row['fail'] or 0)>0) if phase=='parent' else (run.returncode==0 and row['fail']==0)
  results.append(row);print(json.dumps(row),flush=True)
(evidence/'results.json').write_text(json.dumps({'sourceHead':head,'cases':results},indent=2))
raise SystemExit(0 if all(r['expected'] for r in results) else 1)
