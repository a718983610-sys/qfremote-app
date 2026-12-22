import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GATES = [
  'gate-meshcentral.mjs',
  'gate-secrets-email.mjs',
  'gate-blue-aesthetic.mjs',
  'gate-placeholders-links.mjs',
  'gate-dead-links.mjs',
];

let failed = 0;
for (const g of GATES) {
  const script = path.join(__dirname, g);
  console.log('=== RUN GATE:', g, '===');
  const r = spawnSync(process.execPath, [script], { stdio: 'inherit' });
  if (r.status !== 0) {
    console.error('!!! GATE FAILED:', g, 'exit=' + r.status);
    failed++;
  }
}
if (failed > 0) {
  console.error('[run-all-gates] FAILED gates:', failed + '/' + GATES.length);
  process.exit(1);
}
console.log('[run-all-gates] ALL', GATES.length, 'GATES PASSED');
