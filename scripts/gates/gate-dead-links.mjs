import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, walkFiles } from './_common.mjs';

/**
 * 门禁 5：官网静态入口相对死链扫描
 */
const SITE_ROOT = path.join(REPO_ROOT, 'website', 'official');
const htmlFiles = walkFiles(SITE_ROOT).filter(f => /\.html?$/i.test(f.rel));
const LINK_RE = /(?:href|src)=["']([^"'#?]+)["']/gi;

const broken = [];
let checkedLinks = 0;

for (const { full, rel } of htmlFiles) {
  const dir = path.dirname(full);
  const text = fs.readFileSync(full, 'utf8');
  let m;
  LINK_RE.lastIndex = 0;
  while ((m = LINK_RE.exec(text)) !== null) {
    const raw = m[1].trim();
    if (!raw || /^(?:https?:|mailto:|tel:|data:|javascript:|\/\/)/i.test(raw)) continue;
    // Skip root-absolute server API/app routes that live outside static website/official
    if (raw.startsWith('/')) continue;
    checkedLinks++;
    const resolved = path.resolve(dir, raw);
    const exists = fs.existsSync(resolved) || fs.existsSync(path.join(resolved, 'index.html'));
    if (!exists) {
      broken.push({ rel, link: raw });
    }
  }
}

console.log('[gate-dead-links] scanned html:', htmlFiles.length, 'checked relative links:', checkedLinks, 'broken:', broken.length);
if (broken.length > 0) {
  for (const b of broken) console.error('  [FAIL]', b.rel, '->', b.link);
  process.exit(1);
}
console.log('[gate-dead-links] PASS');
