#!/usr/bin/env python3
"""Capture exact argv, cwd, stdout, stderr and return code without shell expansion."""
import datetime, json, os, pathlib, shlex, subprocess, sys

root=pathlib.Path('/workspace/work/evidence/LOGS')
root.mkdir(parents=True, exist_ok=True)
name=sys.argv[1]
cwd=sys.argv[2]
argv=sys.argv[3:]
stem=root/name
if stem.with_suffix('.json').exists():
    raise SystemExit('Refusing to overwrite a previous log')
started=datetime.datetime.now(datetime.timezone.utc).isoformat()
with open(str(stem)+'.stdout','wb') as out, open(str(stem)+'.stderr','wb') as err:
    p=subprocess.run(argv,cwd=cwd,stdout=out,stderr=err)
record=dict(start_utc=started,end_utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),cwd=cwd,argv=argv,command=shlex.join(argv),exit_code=p.returncode)
pathlib.Path(str(stem)+'.json').write_text(json.dumps(record,ensure_ascii=False,indent=2)+'\n')
print(json.dumps(record,ensure_ascii=False))
for suffix in ['stdout','stderr']:
    data=pathlib.Path(str(stem)+'.'+suffix).read_text(errors='replace')
    print(suffix+':\n'+data)
sys.exit(p.returncode)
