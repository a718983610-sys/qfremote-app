#!/usr/bin/env node
// Gate 1: MeshCentral literal hit scan (separating full-repo vs distribution packages)
// Exit code: 0 = 0 distribution package hits; 1 = distribution package hits found.
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, walkFiles, relPath } from './_common.mjs';

const PATTERNS = [
  { name: 'meshcentral', re: /meshcentral/gi },
  { name: 'meshagent', re: /meshagent/gi },
  { name: 'meshcore', re: /meshcore/gi },
  { name: 'control.ashx', re: /control\.ashx/gi },
];

const DIST_PREFIXES = [
  'website/official/',
  'server/webapp/',
  'server/product-session/',
  'android-app/lib/',
  'AppleApp/Sources/',
  'AppleApp/Services/Sources/',
  'windows/main.js',
  'windows/preload.js',
  'windows/renderer.js',
  'windows/product-desktop.js',
  'windows/index.html',
  'windows/installer.nsi',
  'windows/installer-outer.nsi',
];

const DIST_BINARY_COMPANIONS = [
  'windows/lea/QFRLEA.exe',
  'windows/privacy-lock/app/QFLockService.exe',
  'windows/privacy-lock/app/qf-lockctl.exe',
];

function isDistFile(rel) {
  if (rel.includes('.test.') || rel.includes('/tests/') || rel.endsWith('.md')) return false;
  return DIST_PREFIXES.some(p => rel === p || rel.startsWith(p));
}

const fullRepoHits = [];
const distHits = [];

for (const file of walkFiles([REPO_ROOT])) {
  const rel = relPath(file);
  if (rel.startsWith('scripts/gates/')) continue;
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
  const lines = text.split(/\r?\n/);
  const dist = isDistFile(rel);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const p of PATTERNS) {
      p.re.lastIndex = 0;
      if (p.re.test(line)) {
        const hit = { file: rel, line: i + 1, term: p.name };
        fullRepoHits.push(hit);
        if (dist) distHits.push(hit);
        break;
      }
    }
  }
}

// Also scan known Windows companion PE binaries for retired ASCII markers
for (const rel of DIST_BINARY_COMPANIONS) {
  const abs = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(abs)) continue;
  const buf = fs.readFileSync(abs);
  const latin1 = buf.toString('latin1').toLowerCase();
  for (const term of ['meshcentral', 'meshagent', 'control.ashx']) {
    if (latin1.includes(term)) {
      const hit = { file: rel, line: 0, term: term + ' (PE-binary)' };
      fullRepoHits.push(hit);
      distHits.push(hit);
    }
  }
}

const fullByTop = {};
for (const h of fullRepoHits) {
  const top = h.file.split('/')[0];
  fullByTop[top] = (fullByTop[top] || 0) + 1;
}

console.log(JSON.stringify({
  gate: 'meshcentral-scan',
  fullRepoHitCount: fullRepoHits.length,
  fullRepoByTopDir: fullByTop,
  distPackageHitCount: distHits.length,
  distPackageHits: distHits.slice(0, 60),
  distPackageHitsTruncated: distHits.length > 60
}, null, 2));

process.exit(distHits.length > 0 ? 1 : 0);
