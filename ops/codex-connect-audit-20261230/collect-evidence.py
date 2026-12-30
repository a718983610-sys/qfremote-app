#!/usr/bin/env python3
"""Collect completed local test evidence without rerunning or inflating counts."""
import argparse,hashlib,json,re,shutil,subprocess
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--logs',type=Path,required=True);p.add_argument('--verification',type=Path,required=True);args=p.parse_args()
here=Path(__file__).resolve().parent;root=here.parents[1];out=here/'evidence';out.mkdir(exist_ok=True)
manifest=json.loads((out/'checks.json').read_text());rows=json.loads((args.verification/'checks-result.json').read_text())
expected={v['id']:v for v in manifest['fixes']};assert len(rows)==len(expected)==26
rows=sorted(rows,key=lambda r:r['id'])
head=subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip()
for r in rows:
 assert r['commit']==expected[r['id']]['commit']
 assert r['red']['exit']!=0 and r['red']['fail']>0 and r['red']['cancelled']==0
 assert r['green']['exit']==r['pick_exit']==r['picked_green']['exit']==r['revert_exit']==r['remaining_green']['exit']==0
 for phase in ['green','picked_green','remaining_green']:
  assert r[phase]['tests']==r[phase]['pass'] and r[phase]['skipped']==r[phase]['cancelled']==0
 assert r['reverted_red']['exit']!=0 and r['reverted_red']['fail']>0 and r['reverted_red']['cancelled']==0
 assert r['revert_head']==head,(r['id'],r.get('revert_head'),head)
focused=sum(r['green']['pass'] for r in rows);assert focused==85
for r in rows:assert r['remaining_green']['pass']==focused-r['green']['pass']
groups={}
files=['final-node.tap','baseline-server.tap','baseline-web-unit.tap','web-browser-final.out','web-browser-loaded-before.out','web-browser-focus.out','matrix-browser-final.out','audit-contracts.tap','audit-http.tap','audit-regressions.tap','final-server.tap','measurements.out','fixture-clock-before.tap']
for name in files:shutil.copyfile(args.logs/name,out/name)
target=out/'verification';target.mkdir(exist_ok=True)
for f in args.verification.iterdir():
 if f.is_file():shutil.copyfile(f,target/f.name)
(target/'checks-result.json').write_text(json.dumps(rows,indent=2)+'\n')
def tap(name):
 s=(out/name).read_text()
 def n(k):
  m=re.search(r'^# '+k+r' (\d+)$',s,re.M);assert m,(name,k);return int(m[1])
 return {k:n(k) for k in ['tests','pass','fail','cancelled','skipped','todo']}
for f in ['final-node.tap','audit-contracts.tap','audit-http.tap','audit-regressions.tap','final-server.tap','baseline-server.tap']:
 groups[f]=tap(f)
for name,count in [('web-browser-final.out',37),('matrix-browser-final.out',9)]:
 s=(out/name).read_text();assert re.search(r'\b'+str(count)+r' passed\b',s);assert not re.search(r'^\s*\d+ failed\s*$',s,re.M);groups[name]={'pass':count}
assert groups['final-node.tap']['pass']==136
assert groups['audit-contracts.tap']['pass']==13 and groups['audit-contracts.tap']['todo']==2
assert groups['audit-http.tap']['pass']==7 and groups['audit-regressions.tap']['pass']==11 and groups['final-server.tap']['pass']==4
assert groups['baseline-server.tap']['pass']==4 and groups['baseline-server.tap']['fail']==2
for name in ['final-node.tap','audit-contracts.tap','audit-http.tap','audit-regressions.tap','final-server.tap']:
 assert groups[name]['fail']==groups[name]['cancelled']==groups[name]['skipped']==0
passed=sum(v['pass'] for k,v in groups.items() if k!='baseline-server.tap');assert passed==217
summary={'implementationHead':head,'fixes':26,'focusedPass':focused,'totalPass':passed,'knownTodo':2,'designIntegrationGaps':6,'baselineOnlyFail':2,'groups':groups,'counting':'Node/Playwright test items; no internal assertions or repeated proof runs added'}
(out/'test-summary.json').write_text(json.dumps(summary,indent=2)+'\n')
descriptions=json.loads((out/'fixes.json').read_text());by_id={r['id']:r for r in rows}
table=['| 问题 | 复现与修复 | 父版失败／修复通过 | 独立提交 |','| --- | --- | ---: | --- |']
for d in descriptions:
 r=by_id[d['id']];testfile=Path(d['test']).name
 table.append('| '+d['id']+' '+d['problem']+' | '+d['reproduction']+' [测试](../../'+d['test']+') | '+str(r['red']['fail'])+'／'+str(r['green']['pass'])+' | '+d['commit'][:12]+' |')
report=(here/'REPORT.template.md').read_text();assert '@@FIX_ROWS@@' in report
report=report.replace('@@FIX_ROWS@@','\n'.join(table)).replace('@@PASS_COUNT@@',str(passed)).replace('@@COMMITS@@',str(len(rows)+1))
measurements=json.loads((out/'measurements.json').read_text())
for label,sample in zip(['冷开','预热后打开'],measurements['samples']):
 line='| '+label+' | '+str(sample['connectMs'])+' ms | '+str(sample['firstFrameMs'])+' ms | '+str(sample['reconnectMs'])+' ms | 未度量 | 不可用 |'
 report=re.sub(r'^\| '+re.escape(label)+r' \|.*$',line,report,flags=re.M)
(here/'REPORT.md').write_text(report)
license_file='server/ext/license-core.js';baseline=manifest['baseline'];current=hashlib.sha256((root/license_file).read_bytes()).hexdigest();old=hashlib.sha256(subprocess.check_output(['git','show',baseline+':'+license_file],cwd=root)).hexdigest()
changed=subprocess.check_output(['git','diff','--name-only',baseline+'..HEAD'],cwd=root,text=True).splitlines()
protected=[s for s in changed if s==license_file or Path(s).name in ['package.json','package-lock.json','pubspec.yaml','version.txt','build-info.json','release.json'] or 'download' in s.lower()]
assert current==old and not protected
(out/'boundaries.json').write_text(json.dumps({'baseline':baseline,'implementationHead':head,'licenseSha256':current,'baselineLicenseSha256':old,'protectedPathsChanged':protected,'changedPaths':changed},indent=2)+'\n')
hashes={str(f.relative_to(out)):hashlib.sha256(f.read_bytes()).hexdigest() for f in sorted(out.rglob('*')) if f.is_file() and f.name!='sha256.json'}
(out/'sha256.json').write_text(json.dumps(hashes,indent=2)+'\n')
print(json.dumps(summary),flush=True)
