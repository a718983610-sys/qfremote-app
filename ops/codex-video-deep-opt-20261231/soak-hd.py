"""Detached wall-clock HD transport exercise; simulated host, no native UI.

Needs NODE_PATH containing ws, FFmpeg and Node. This runs the repository HD
fixture unchanged (valid preencoded 1080p JPEGs, byte-checked rect references),
including its default natural 30-minute lifetime and one simulated stream drop.
Usage: python3 soak-hd.py --out /absolute/evidence/directory [--duration-ms ...]
The parent returns immediately. Inspect result.json and transport.tap; a PID or
progress line is not a successful test. Resource samples describe the Node test
visible process tree, not a real host's capture/encoder, browser, or physical device.
Node --test has a runner and a separate test worker: sample both. Tree RSS is
the sum of process RSS (shared pages can be counted more than once), not PSS.
Some executor namespaces do not expose the child through /proc: authoritative
Bridge/SDK memory samples are the in-process resources in transport.tap.
"""
import argparse, datetime, hashlib, json, os, pathlib, resource, subprocess, sys, time

p = argparse.ArgumentParser()
p.add_argument('--out', required=True)
p.add_argument('--duration-ms', type=int, default=2160000)
p.add_argument('--worker', action='store_true', help=argparse.SUPPRESS)
a = p.parse_args()
root = pathlib.Path(a.out).resolve()
work = pathlib.Path(__file__).resolve().parents[2]
root.mkdir(parents=True, exist_ok=True)
if not a.worker:
    if (root / 'provenance.json').exists():
        raise SystemExit('Refusing to overwrite an existing run')
    with (root / 'transport.tap').open('wb') as log:
        child = subprocess.Popen([sys.executable, __file__, '--out', str(root),
            '--duration-ms', str(a.duration_ms), '--worker'], stdin=subprocess.DEVNULL,
            stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    print(json.dumps({'workerPid': child.pid, 'evidence': str(root)}))
    raise SystemExit

files = sorted((work / 'server/assistbridge/src').glob('*.js'))
files += [work / 'integrations/qfremote-ai/sdk.js',
          work / 'integrations/qfremote-ai/bench/hd-transport.cjs',
          work / 'server/product-session/fast-lane-gate.js',
          work / 'server/ext/lea/lea-channel.js']
env = os.environ.copy()
env.update(QFR_HD_MS=str(a.duration_ms), QFR_MOVE_MS='5000', QFR_TILE_REFS='1', QFR_HD_HOST_RESTART='1')
# Do not accelerate session rollover or inject signed-authority expiry gates.
for name in ('QFR_REOPEN_MS', 'QFR_PUBLISHER_STALL', 'QFR_SCENE', 'QFR_MCU_PAD'):
    env.pop(name, None)
provenance = {
    'startedUtc': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    'head': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=work, text=True).strip(),
    'files': {str(f.relative_to(work)): hashlib.sha256(f.read_bytes()).hexdigest() for f in files},
    'actualHost': False, 'nativeClient': False, 'sourceEncoder': 'offline FFmpeg JPEG fixture',
    'durationMs': a.duration_ms, 'inputIntervalMs': 5000, 'sessionLifetimeMs': 1800000,
    'simulatedHostRestartAtMs': 1920000 if a.duration_ms>=2160000 else None,
}
(root / 'provenance.json').write_text(json.dumps(provenance, indent=2))
start = time.monotonic()
run = subprocess.Popen(['node', '--test', '--test-reporter=tap',
    'integrations/qfremote-ai/bench/hd-transport.cjs'], cwd=work, env=env)
samples = []
clock = os.sysconf('SC_CLK_TCK')
def process_tree(pid):
    pending = [pid]
    seen = set()
    rows = []
    while pending:
        current = pending.pop()
        if current in seen:
            continue
        seen.add(current)
        proc = pathlib.Path(f'/proc/{current}')
        try:
            stat = (proc / 'stat').read_text().rsplit(')', 1)[1].split()
            status = dict(line.split(':', 1) for line in (proc / 'status').read_text().splitlines() if ':' in line)
            kb = lambda key: int(status.get(key, '0 kB').strip().split()[0])
            rows.append({'pid': current, 'name': status.get('Name', '').strip(),
                'rssKiB': kb('VmRSS'), 'hwmKiB': kb('VmHWM'),
                'cpuUserSeconds': int(stat[11]) / clock, 'cpuSystemSeconds': int(stat[12]) / clock,
                'fds': len(list((proc / 'fd').iterdir()))})
            for task in (proc / 'task').iterdir():
                try: pending.extend(int(child) for child in (task / 'children').read_text().split())
                except OSError: pass
        except (OSError, ValueError, IndexError):
            continue
    return rows

while run.poll() is None:
    try:
        members = process_tree(run.pid)
        runner = next((row for row in members if row['pid'] == run.pid), {})
        sample = {**runner, 'elapsedMs': round((time.monotonic() - start) * 1000),
            'resourceSampling': 'process-tree-v2', 'processes': members,
            'rssTreeKiB': sum(row['rssKiB'] for row in members),
            'cpuUserTreeSeconds': sum(row['cpuUserSeconds'] for row in members),
            'cpuSystemTreeSeconds': sum(row['cpuSystemSeconds'] for row in members)}
        samples.append(sample)
        with (root / 'resources.jsonl').open('a') as f:
            f.write(json.dumps(sample) + '\n')
    except (OSError, ValueError, IndexError):
        pass
    try:
        run.wait(timeout=10)
    except subprocess.TimeoutExpired:
        pass
usage = resource.getrusage(resource.RUSAGE_CHILDREN)
result = {**provenance, 'exitCode': run.returncode, 'elapsedSeconds': time.monotonic() - start,
    'finishedUtc': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    'resourceScope': 'externally visible process tree only; use transport.tap in-process resources for actual Bridge/SDK memory; child totals include offline FFmpeg initialization',
    'childUserSeconds': usage.ru_utime, 'childSystemSeconds': usage.ru_stime,
    'maxRssKiB': usage.ru_maxrss, 'samples': len(samples),
    'maxSampledTreeRssKiB': max((sample['rssTreeKiB'] for sample in samples), default=0)}
tmp = root / 'result.tmp'
tmp.write_text(json.dumps(result, indent=2))
tmp.replace(root / 'result.json')
raise SystemExit(run.returncode)
