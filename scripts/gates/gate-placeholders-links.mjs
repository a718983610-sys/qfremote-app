import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, decodeFileVariants, walkFiles } from './_common.mjs';
import { loadDistributionMembers } from './distribution-membership.mjs';

/**
 * 门禁 4：官网、Web、Windows、Apple 全仓与 Android 分发面占位符/假下载链接/假 URL 检查
 * 第五批加固：
 *   - 模式补齐：裸文本 example.com、协议相对 //example.com、JS 字符串拼接
 * 第六批：扩展名补 plist/strings/xml；Android 与 Windows 扩到分发成员。
 * 第七批：扩展名再补 kt/java/gradle/properties/pbxproj/storyboard/entitlements。
 * 分发清单加载失败则红灯，不退回“扫全仓”以免把未进包的测试夹具误当成分发面。
 */
export const DEFAULT_TARGETS = [
  'website/official',
  'server/webapp',
  'AppleApp',
];

const EXT = /\.(?:html?|css|js|mjs|cjs|json|dart|swift|ps1|bat|plist|strings|xml|kt|java|gradle|properties|pbxproj|storyboard|entitlements)$/i;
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

export function isPlaceholderScannable(rel) {
  return EXT.test(rel) || !path.extname(rel);
}

export function runPlaceholdersGate(options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  let targets = options.targets;
  const hits = [];
  const errors = [];
  if (!targets) {
    const dist = loadDistributionMembers(repoRoot);
    if (!dist.ok) {
      return {
        ok: false,
        scope: { targets: DEFAULT_TARGETS, distributionProofOk: false },
        hits,
        errors: dist.errors.map((e) => 'distribution_unproven: ' + e),
      };
    }
    const extra = [...dist.members]
      .filter((rel) => (rel.startsWith('android-app/') || rel.startsWith('windows/')) && isPlaceholderScannable(rel))
      .sort();
    targets = DEFAULT_TARGETS.concat(extra);
  }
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
      if (!isPlaceholderScannable(rel)) continue;
      scanned++;
      targetScanned++;
      if (rel.startsWith('AppleApp/')) appleScanned++;
      const buf = fs.readFileSync(f);
      const { primaryText, utf16le, utf16be } = decodeFileVariants(buf, rel);
      const textsToScan = [primaryText];
      if (utf16le && utf16le !== primaryText) textsToScan.push(utf16le);
      if (utf16be && utf16be !== primaryText) textsToScan.push(utf16be);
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
  console.log('[gate-placeholders-links] scope:', JSON.stringify({ ...res.scope, targets: (res.scope.targets || []).length }));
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
