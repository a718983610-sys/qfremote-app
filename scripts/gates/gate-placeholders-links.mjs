import fs from 'node:fs';
import { requireTargetExists, walkFiles } from './_common.mjs';

/**
 * 门禁 4：官网、Web 与 Windows 分发面占位符/假下载链接/假 URL 检查
 * 恢复 example.com / placeholder 等假 URL 与假下载链接规则，并将 windows/product-desktop.html 纳入目标；
 * 任一目标不存在直接红。
 */
const TARGETS = ['website/official', 'server/webapp', 'windows/product-desktop.html'];
const EXT = /\.(?:html?|css|js|mjs|json)$/i;
const IGNORE_DIRS = new Set(['.git', 'node_modules', 'test', 'tests', 'dist', 'build']);
const BAD_PATTERNS = [
  { id: 'todo-fixme-placeholder', re: /\b(?:TODO_RELEASE|FIXME_RELEASE|PLACEHOLDER_URL|YOUR_DOMAIN_HERE|example\.invalid)\b/g },
  { id: 'fake-url-example-or-placeholder', re: /https?:\/\/[^\s"'<>]*(?:example\.(?:com|org|net|invalid)|placeholder)/gi },
  { id: 'fake-download-href-or-src', re: /(?:href|src)\s*=\s*["'][^"']*(?:example\.(?:com|org|net|invalid)|placeholder)[^"']*["']/gi },
  { id: 'empty-href-javascript', re: /href\s*=\s*["']javascript:/gi },
];

const hits = [];
let scanned = 0;

for (const t of TARGETS) {
  const full = requireTargetExists(t, 'gate-placeholders-links');
  const list = fs.statSync(full).isFile()
    ? [{ full, rel: t }]
    : walkFiles(full, { ignoreDirs: IGNORE_DIRS });
  let targetScanned = 0;
  for (const { full: f, rel } of list) {
    if (!EXT.test(rel)) continue;
    scanned++;
    targetScanned++;
    const text = fs.readFileSync(f, 'utf8');
    for (const p of BAD_PATTERNS) {
      p.re.lastIndex = 0;
      const m = text.match(p.re);
      if (m && m.length) hits.push({ rel, rule: p.id, count: m.length });
    }
  }
  if (targetScanned === 0) {
    console.error(`[gate-placeholders-links] [FAIL] target yielded 0 scannable files: ${t}`);
    process.exit(1);
  }
}

const scope = { targets: TARGETS, extensions: EXT.source, excludedDirs: [...IGNORE_DIRS], scannedFiles: scanned };
console.log('[gate-placeholders-links] scope:', JSON.stringify(scope));
console.log('[gate-placeholders-links] violations:', hits.length);
if (hits.length > 0) {
  for (const h of hits) console.error('  [FAIL]', h.rel, h.rule, 'count=' + h.count);
  process.exit(1);
}
console.log('[gate-placeholders-links] PASS');
