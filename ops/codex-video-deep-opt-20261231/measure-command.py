"""Linux child CPU/RSS accounting for isolated simulated-host commands.

This is fixture process accounting, not native host capture/encoding CPU.
"""
import argparse,json,resource,subprocess,time
p=argparse.ArgumentParser();p.add_argument('--out',required=True);p.add_argument('command',nargs=argparse.REMAINDER);a=p.parse_args()
command=a.command[1:] if a.command[:1]==['--'] else a.command
start=time.monotonic();r=subprocess.run(command);usage=resource.getrusage(resource.RUSAGE_CHILDREN)
with open(a.out,'w') as f:json.dump({'command':command,'exitCode':r.returncode,'elapsedSeconds':time.monotonic()-start,
 'childUserSeconds':usage.ru_utime,'childSystemSeconds':usage.ru_stime,'maxChildRssKiB':usage.ru_maxrss,
 'simulatedHost':True,'notes':'Includes local fixture setup and offline sample generation. See the corresponding run manifest for concurrent workload; not native host CPU.'},f,indent=2)
raise SystemExit(r.returncode)
