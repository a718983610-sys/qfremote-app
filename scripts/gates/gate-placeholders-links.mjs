import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, decodeFileVariants, walkFiles } from './_common.mjs';

/**
 * 门禁 4：官网、Web、Windows、Apple 全仓与 Android 分发面占位符/假下载链接/假 URL 检查
 * 第五批加固：
 *   - 目标扩到 AppleApp 全仓（含 Distribution）+ Android 分发面 + Windows 分发面
 *   - 模式补齐：裸文本 example.com、协议相对 //example.com、JS 字符串拼接（'example' + '.com' / join / 模板字面量）
 *   - UTF-16LE 解码支持全部文本扩展名
 */
export const DEFAULT_TARGETS = [
  'website/official',
  'server/webapp',
  'windows/product-desktop.html',
  'windows/product-desktop.js',
  'windows/product-desktop.css',
  'AppleApp',
  'android-app/lib/main_qfcore.dart',
  'android-app/lib/core',
  'android-app/lib/ui',
  'android-app/lib/app/session',
];

const EXT = /\.(?:html?|css|js|mjs|cjs|json|dart|swift|ps1|bat)$/i;
const IGNORE_DIRS = new Set(['.git', 'node_modules', 'test', 'tests', 'dist', 'build', '__tests__']);
const IGNORE_FILE_RE = /(\.test\.|\.spec\.|test[-_]|[-_]test\.)/i;

export const BAD_PATTERNS = [
  { id: 'todo-fixme-placeholder', re: /\b(?:TODO_RELEASE|FIXME_RELEASE|PLACEHOLDER_URL|YOUR_DOMAIN_HERE)\b/g },
  { id: 'bare-example-domain', re: /\bexample\.(?:com|org|net|invalid)\b/gi },
  { id: 'protocol-relative-fake-url', re: /\/\/[^\s"'<>]*(?:example\.(?:com|org|net|invalid)|placeholder)/gi },
  { id: 'fake-url-example-or-placeholder', re: /https?:\/\/[^\s"'<>]*(?:example\.(?:com|org|net|invalid)|placeholder)/gi },
  { id: 'fake-download-href-or-src', re: /(?:href|src)\s*=\s*["'][^"']*(?:example\.(?:com|org|net|invalid)|placeholder)[^"']*["']/gi },
  { id: 'js-concat-fake-domain', re: /['"`]example['"`]\s*\+\s*['"`]\.(?:com|org|net|invalid)['"`]/gi },
  { id: 'js-join-fake-domain', re: /\[\s*['"`]example['"`]\s*,\s*['"`](?:com|org|net|invalid)['"`]\s*\]\s*\.join\s*\(\s*['"`]\.['"`]\s*\)/gi },
  { id: 'js-template-fake-domain', re: /`[^`]*example\$\{[^}]*\}(?:com|org|net|invalid)[^`]*`|`[^`]*\$\{[^}]*example[^}]*\}\.(?:com|org|net|invalid)[^`]*`/gi },
  { id: 'empty-href-javascript', re: /href\s*=\s*["']javascript:/gi },
];

export function runPlaceholdersGate(options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const targets = options.targets || DEFAULT_TARGETS;
  const hits = [];
  const errors = [];
  let scanned = 0;
  let appleScanned = 0;

  for (const t of targets) {
    const full = path.join(repoRoot, t);
    if (!fs.existsSync(full)) {
      errors.push(`missing_target: ${t}`);
      continue;
    }
    const list = fs.statSync(full).isFile()
      ? [{ full, rel: t }]
      : walkFiles(full, { repoRoot, ignoreDirs: IGNORE_DIRS, ignoreFileRe: IGNORE_FILE_RE });
    let targetScanned = 0;
    for (const { full: f, rel } of list) {
      if (!EXT.test(rel)) continue;
      scanned++;
      targetScanned++;
      if (rel.startsWith('AppleApp/')) appleScanned++;
      const buf = fs.readFileSync(f);
      const { primaryText, utf16le } = decodeFileVariants(buf, rel);
      const textsToScan = utf16le && utf16le !== primaryText ? [primaryText, utf16le] : [primaryText];
      for (const p of BAD_PATTERNS) {
        let count = 0;
        for (const text of textsToScan) {
          p.re.lastIndex = 0;
          const m = text.match(p.re);
          if (m && m.length) count += m.length;
        }
        if (count > 0) hits.push({ rel, rule: p.id, count });
      }
    }
    if (targetScanned === 0) {
      errors.push(`zero_scannable_files: ${t}`);
    }
  }
  if (scanned === 0) errors.push('total_scanned_zero');

  const scope = {
    targets,
    extensions: EXT.source,
    excludedDirs: [...IGNORE_DIRS],
    scannedFiles: scanned,
    appleScannedFiles: appleScanned,
  };
  return { ok: errors.length === 0 && hits.length === 0, scope, hits, errors };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = runPlaceholdersGate();
  console.log('[gate-placeholders-links] scope:', JSON.stringify(res.scope));
  if (res.errors.length > 0) {
    for (const e of res.errors) console.error('  [FAIL:TARGET]', e);
  }
  console.log('[gate-placeholders-links] violations:', res.hits.length);
  if (res.hits.length > 0) {
    for (const h of res.hits) console.error('  [FAIL]', h.rel, h.rule, 'count=' + h.count);
  }
  if (!res.ok) process.exit(1);
  console.log('[gate-placeholders-links] PASS');
}
