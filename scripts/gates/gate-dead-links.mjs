import fs from 'node:fs';
import path from 'node:path';
import { requireTargetExists, walkFiles } from './_common.mjs';

/**
 * 门禁 5：官网相对路径死链检查（目标不存在直接红）
 */
const SITE_ROOT = requireTargetExists('website/official', 'gate-dead-links');
const IGNORE_DIRS = new Set(['.git', 'node_modules', 'test', 'tests', 'dist', 'build']);
const ATTR_RE = /(?:href|src)\s*=\s*["']([^"']+)["']/gi;

const broken = [];
let scannedHtml = 0;
let checkedLinks = 0;

for (const { full, rel } of walkFiles(SITE_ROOT, { ignoreDirs: IGNORE_DIRS })) {
  if (!/\.html?$/i.test(rel)) continue;
  scannedHtml++;
  const text = fs.readFileSync(full, 'utf8');
  ATTR_RE.lastIndex = 0;
  let m;
  while ((m = ATTR_RE.exec(text)) !== null) {
    const raw = m[1].trim();
    if (!raw || raw.startsWith('#') || /^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(raw)) continue;
    const clean = raw.split('#')[0].split('?')[0];
    if (!clean) continue;
    checkedLinks++;
    const targetPath = clean.startsWith('/')
      ? path.join(SITE_ROOT, clean)
      : path.resolve(path.dirname(full), clean);
    const exists =
      fs.existsSync(targetPath) ||
      fs.existsSync(path.join(targetPath, 'index.html')) ||
      fs.existsSync(targetPath + '.html');
    if (!exists) broken.push({ from: rel, ref: raw });
  }
}

if (scannedHtml === 0) {
  console.error('[gate-dead-links] [FAIL] website/official yielded 0 HTML files');
  process.exit(1);
}

const scope = { targets: ['website/official'], extensions: '\\.html?$', excludedDirs: [...IGNORE_DIRS], scannedFiles: scannedHtml, checkedLinks };
console.log('[gate-dead-links] scope:', JSON.stringify(scope));
console.log('[gate-dead-links] broken links:', broken.length);
if (broken.length > 0) {
  for (const b of broken) console.error('  [FAIL]', b.from, '->', b.ref);
  process.exit(1);
}
console.log('[gate-dead-links] PASS');
