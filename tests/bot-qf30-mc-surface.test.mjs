import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runMeshCentralGate } from '../scripts/gates/gate-meshcentral.mjs';

const root = path.resolve(import.meta.dirname, '..');

test('distribution scan has zero unexpected Mesh hits and ledger hits stay separate', () => {
  const res = runMeshCentralGate();
  assert.equal(res.unexpectedHits.length, 0);
  assert.equal(res.ok, true);
  assert.ok(res.ledgerHits.length > 0);
  const versionHits = [];
  for (const dir of ['website/official', 'server/product-session', 'server/webapp']) {
    const walk = (current) => {
      for (const name of fs.readdirSync(current)) {
        const child = path.join(current, name);
        if (fs.statSync(child).isDirectory()) walk(child);
        else if (/\.(html|js|cjs|mjs|json|css|md)$/.test(name)) {
          if (fs.readFileSync(child, 'utf8').includes('2.4.4')) versionHits.push(path.relative(root, child));
        }
      }
    };
    walk(path.join(root, dir));
  }
  assert.ok(versionHits.length > 0);
  for (const hit of res.ledgerHits) assert.equal(versionHits.includes(hit.rel), false);
});
