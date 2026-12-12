import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { provision, syntheticCredential } from './storage.mjs';
import { Gateway } from './gateway.mjs';
import { SyntheticAdapter } from './synthetic-adapter.mjs';
import { listen } from './http.mjs';

if (process.argv[2] !== 'demo') throw new Error('Usage: node src/cli.mjs demo [port]; creates fresh synthetic-only state in a temporary directory');
const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-p29-demo-'));
const root = path.join(parent, 'gateway');
const credential = syntheticCredential(); provision(root, [credential.record]);
const adapter = new SyntheticAdapter(); adapter.addDevice('synthetic-device');
const gateway = new Gateway({ root, adapter });
const server = await listen(gateway, Number(process.argv[3] || 0));
console.log(JSON.stringify({ mode: 'ISOLATED_SYNTHETIC_ONLY', url: `http://127.0.0.1:${server.address().port}`, data: root,
  deviceId: 'synthetic-device', syntheticDemoBearer: credential.token, note: '本凭证只对应本进程合成设备；不接真实Bridge；无管理接口。' }, null, 2));
let stopping = false;
async function stop() { if (stopping) return; stopping = true; server.closeAllConnections(); await new Promise(r => server.close(r)); await gateway.shutdown(); process.exitCode = 0; }
process.on('SIGINT', stop); process.on('SIGTERM', stop);
