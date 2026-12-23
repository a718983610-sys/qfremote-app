import fs from 'node:fs';
import { requireTargetExists, walkFiles } from './_common.mjs';

/**
 * 门禁 3：蓝色视觉残留扫描（黑白灰 + Pro 黑金主调，零禁用蓝）
 * 扫描真实目录（含 AppleApp）；任一目标不存在直接红。
 */
const BANNED_BLUE_RE = /(?:#(?:007aff|0a84ff|2563eb|3b82f6|1d4ed8|1e40af|0284c7|0ea5e9|0066cc|1677ff|4096ff|1890ff|2196f3|1976d2|0d6efd)\b)/gi;

const TARGETS = [
  'website/official',
  'server/webapp',
  'windows/product-desktop.css',
  'windows/product-desktop.html',
  'android-app/lib',
  'AppleApp',
];
const TEXT_EXT = /\.(?:html?|css|js|cjs|mjs|dart|swift|json|svg)$/i;
const IGNORE_DIRS = new Set(['.git', 'node_modules', 'test', 'tests', 'dist', 'build']);

const hits = [];
let scanned = 0;
let appleScanned = 0;

for (const t of TARGETS) {
  const full = requireTargetExists(t, 'gate-blue-aesthetic');
  const list = fs.statSync(full).isFile()
    ? [{ full, rel: t }]
    : walkFiles(full, { ignoreDirs: IGNORE_DIRS });
  let targetScanned = 0;
  for (const { full: f, rel } of list) {
    if (!TEXT_EXT.test(rel)) continue;
    scanned++;
    targetScanned++;
    if (rel.startsWith('AppleApp/')) appleScanned++;
    const text = fs.readFileSync(f, 'utf8');
    const matches = text.match(BANNED_BLUE_RE);
    if (matches && matches.length) {
      hits.push({ rel, count: matches.length, samples: [...new Set(matches.map((s) => s.toLowerCase()))] });
    }
  }
  if (targetScanned === 0) {
    console.error(`[gate-blue-aesthetic] [FAIL] target yielded 0 scannable files: ${t}`);
    process.exit(1);
  }
}

const scope = {
  targets: TARGETS,
  extensions: TEXT_EXT.source,
  excludedDirs: [...IGNORE_DIRS],
  scannedFiles: scanned,
  appleScannedFiles: appleScanned,
};
console.log('[gate-blue-aesthetic] scope:', JSON.stringify(scope));
console.log('[gate-blue-aesthetic] violations:', hits.length);
if (hits.length > 0) {
  for (const h of hits) console.error('  [FAIL]', h.rel, 'count=' + h.count, 'colors=' + h.samples.join(','));
  process.exit(1);
}
console.log('[gate-blue-aesthetic] PASS');
