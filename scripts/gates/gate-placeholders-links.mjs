#!/usr/bin/env node
// Gate 4: Placeholder image, sample image, and fake download link scan
// Exit code: 0 = 0 hits; 1 = hits found.
import fs from 'node:fs';
import { walkFiles, relPath } from './_common.mjs';

const ROOTS = [
  'website/official',
  'server/webapp',
  'windows',
  'android-app/lib',
  'AppleApp/Sources',
];

const RULES = [
  { cat: 'placeholder-image-url', re: /(?:via\.placeholder\.com|placehold\.co|picsum\.photos|dummyimage\.com|loremflickr\.com)/i },
  { cat: 'placeholder-filename', re: /(?:src|href)=["'][^"']*(?:placeholder|sample-shot|mockup|dummy|todo)\.(?:png|jpg|jpeg|webp|svg)["']/i },
  { cat: 'fake-download-href', re: /<a\b[^>]*\bdownload\b[^>]*\bhref=["'](?:#|javascript:void\(0\)|)["']/i },
  { cat: 'example-download-url', re: /href=["']https?:\/\/(?:www\.)?example\.(?:com|org)\/[^"']*\.(?:exe|apk|ipa|zip|dmg)["']/i },
];

const hits = [];

for (const file of walkFiles(ROOTS, { exts: new Set(['.html', '.htm', '.js', '.mjs', '.css', '.dart', '.swift', '.json']) })) {
  const rel = relPath(file);
  if (rel.includes('/test/') || rel.includes('/tests/') || rel.includes('.test.')) continue;
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const r of RULES) {
      if (r.re.test(line)) {
        hits.push({ file: rel, line: i + 1, category: r.cat });
      }
    }
  }
}

console.log(JSON.stringify({
  gate: 'placeholders-fake-downloads-scan',
  hitCount: hits.length,
  hits: hits.slice(0, 60),
  truncated: hits.length > 60
}, null, 2));

process.exit(hits.length > 0 ? 1 : 0);
