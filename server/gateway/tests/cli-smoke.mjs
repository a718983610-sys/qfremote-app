import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';

import { fileURLToPath } from 'node:url';
const component = fileURLToPath(new URL('../', import.meta.url));
const healthOnly = process.argv.includes('--health-only');
let checks = 0;
const eq = (a,b) => { checks++; assert.deepEqual(a,b); };
const child = spawn(process.execPath, ['src/cli.mjs', 'demo', '0'], { cwd: component, stdio: ['ignore', 'pipe', 'pipe'] });
let fixture, stderr = '', text = '', result;
child.stderr.on('data', b => { stderr += b; });
try {
  fixture = await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error('CLI_START_TIMEOUT')), 3000);
    child.once('exit', (code, signal) => { clearTimeout(timer); reject(new Error('CLI_EXIT_BEFORE_READY: ' + (code ?? signal))); });
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.stdout.on('data', b => { text += b; try { const v = JSON.parse(text); clearTimeout(timer); resolve(v); } catch {} });
  });
  eq(fixture.mode, 'ISOLATED_SYNTHETIC_ONLY');
  eq(new URL(fixture.url).hostname, '127.0.0.1');
  const call = async (route, data) => {
    const r = await fetch(fixture.url + route, { method: data === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${fixture.syntheticDemoBearer}`, 'content-type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
    return { status: r.status, body: await r.json() };
  };
  const health = await call('/health'); eq(health.status, 200); eq(health.body.mode, 'ISOLATED_SYNTHETIC_ONLY');
  let detail = {};
  if (!healthOnly) {
    const session = await call('/v1/sessions', { deviceId: fixture.deviceId }); eq(session.status, 201); eq(session.body.confirmationRequired, false);
    const click = await call(`/v1/sessions/${session.body.sessionId}/actions`, { requestId: 'cli-smoke', action: 'click', arguments: { x: 1, y: 2 } });
    eq(click.status, 200); eq(click.body.state, 'EFFECT_VERIFIED'); eq(click.body.synthetic, true);
    detail = { session: { state: session.body.state, confirmationRequired: session.body.confirmationRequired }, click: click.body };
  }
  const exited = once(child, 'exit'); child.kill('SIGTERM'); const [code,signal] = await exited; eq(code, 0); eq(signal, null); eq(stderr, '');
  let stopped = false; try { await fetch(fixture.url + '/health', { signal: AbortSignal.timeout(500) }); } catch { stopped = true; } eq(stopped, true);
  result = { status: 'PASS', assertions: checks, health, ...detail, exitCode: code, listenerStopped: stopped, bearer: 'REDACTED_NOT_RECORDED' };
} finally {
  if (child.exitCode === null && child.signalCode === null) { const done = once(child, 'exit'); child.kill('SIGTERM'); await done; }
  if (fixture) {
    const parent = path.dirname(fixture.data);
    if (path.dirname(parent) === os.tmpdir() && path.basename(parent).startsWith('qfr-p29-demo-')) fs.rmSync(parent, { recursive:true, force:true });
  }
}
console.log(JSON.stringify(result, null, 2));
