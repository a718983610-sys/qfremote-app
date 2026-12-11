import sys,subprocess,json,time,pathlib,shlex
out=pathlib.Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
args=sys.argv[2:];t=time.time()
p=subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
(out/'stdout.log').write_bytes(p.stdout);(out/'stderr.log').write_bytes(p.stderr)
r={'command':args,'cwd':str(pathlib.Path.cwd()),'exit_code':p.returncode,'start_unix':t,'end_unix':time.time()}
(out/'command.json').write_text(json.dumps(r,indent=2));print(json.dumps(r));print(p.stdout.decode(errors='replace')[-6000:]);print(p.stderr.decode(errors='replace')[-1000:]);sys.exit(p.returncode)
