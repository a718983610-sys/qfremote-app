import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, walkFiles } from './_common.mjs';

/**
 * 门禁 4：官网与 Web 分发面占位符/未填链接检查
 */
const TARGETS = ['website/official', 'server/webapp'];
const EXT = /\.(?:html?|css|js|mjs|json)$/i;
const IGNORE_DIRS = new Set(['.git', 'node_modules', 'test', 'tests', 'dist', 'build']);
const BAD_PATTERNS = [
  { id: 'todo-fixme-placeholder', re: /\b(?:TODO_RELEASE|FIXME_RELEASE|PLACEHOLDER_URL|YOUR_DOMAIN_HERE|example\.invalid)\b/g },
  { id: 'empty-href-javascript', re: /href\s*=\s*["']javascript:/gi },
];

const hits = [];
let scanned = 0;

for (const t of TARGETS) {
  const dir = path.join(REPO_ROOT, t);
  if (!fs.existsSync(dir)) continue;
  for (const { full, rel } of walkFiles(dir, { ignoreDirs: IGNORE_DIRS })) {
    if (!EXT.test(rel)) continue;
    scanned++;
    const text = fs.readFileSync(full, 'utf8');
    for (const p of BAD_PATTERNS) {
      p.re.lastIndex = 0;
      const m = text.match(p.re);
      if (m && m.length) hits.push({ rel, rule: p.id, count: m.length });
    }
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
