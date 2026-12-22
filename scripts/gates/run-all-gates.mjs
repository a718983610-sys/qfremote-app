#!/usr/bin/env node
// Run all 5 static gate scripts and print a summary
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const GATES = [
  'gate-meshcentral.mjs',
  'gate-secrets-email.mjs',
  'gate-blue-aesthetic.mjs',
  'gate-placeholders-links.mjs',
  'gate-dead-links.mjs',
];

let failed = 0;
const summary = [];
for (const g of GATES) {
  const res = spawnSync(process.execPath, [path.join(import.meta.dirname, g)], { encoding: 'utf8' });
  let parsed = null;
  try { parsed = JSON.parse(res.stdout); } catch {}
  summary.push({ script: g, exitCode: res.status, result: parsed || res.stdout.trim() });
  if (res.status !== 0) failed++;
}

console.log(JSON.stringify({ totalGates: GATES.length, passed: GATES.length - failed, failed, summary }, null, 2));
process.exit(failed > 0 ? 1 : 0);
