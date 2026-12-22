import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, walkFiles } from './_common.mjs';

/**
 * 门禁 4：占位下载链接 / 假下载地址扫描
 */
const BAD_URL_RE = /https?:\/\/(?:example\.com|placeholder\.invalid|todo\.invalid|localhost:\d+)\/[^"'\s<>]*(?:\.exe|\.apk|\.ipa|\.zip|download)/gi;
const TARGETS = ['website/official', 'windows/product-desktop.html'];
const TEXT_EXT = /\.(?:html?|js|css)$/i;

const hits = [];
let scanned = 0;
for (const t of TARGETS) {
  const full = path.join(REPO_ROOT, t);
  if (!fs.existsSync(full)) continue;
  const list = fs.statSync(full).isFile() ? [{ full, rel: t }] : walkFiles(full);
  for (const { full: f, rel } of list) {
    if (!TEXT_EXT.test(rel)) continue;
    scanned++;
    const text = fs.readFileSync(f, 'utf8');
    const m = text.match(BAD_URL_RE);
    if (m) hits.push({ rel, matches: m });
  }
}

console.log('[gate-placeholders-links] scanned files:', scanned, 'violations:', hits.length);
if (hits.length > 0) {
  for (const h of hits) console.error('  [FAIL]', h.rel, h.matches);
  process.exit(1);
}
console.log('[gate-placeholders-links] PASS');
