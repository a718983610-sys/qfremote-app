import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, decodeFileVariants, walkFiles } from './_common.mjs';

/**
 * 门禁 2：真实邮箱、私钥、API 密钥/令牌防泄漏扫描
 * 第五批加固：
 *   - 实际扫描文件总数或任一目标实际扫描数（排除二进制后）为 0 时直接红灯
 *   - UTF-16LE 解码支持全部文本扩展名
 */
const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;

export const FALSE_POSITIVE_WHITELIST = [
  {
    id: 'rfc2606-reserved-test-domains-in-tests',
    ruleId: 'email-address',
    scope: '仅限测试目录/测试文件（tests/ 或 *.test.* / *.spec.*）内的 RFC 2606 保留测试域（*.invalid / example.com / example.org / example.net / localhost / test.local）',
    test: (match, rel, ruleId) =>
      ruleId === 'email-address' &&
      TEST_FILE_RE.test(rel) &&
      /@(?:[a-z0-9-]+\.)?(?:invalid|example\.com|example\.org|example\.net|localhost|test\.local)$/i.test(match),
    reason: 'RFC 2606 保留测试占位邮箱，仅允许出现在单测文件中，绝不放行任何前端/生产源码。',
  },
  {
    id: 'test-fixture-ephemeral-pem',
    ruleId: 'private-key-pem',
    scope: '仅限 tests/、server/ext/test*、server/product-session/*.test.*、windows/test/、tools/**/test* 目录下的测试夹具，且必须非生产密钥特征',
    test: (match, rel, ruleId, line) =>
      ruleId === 'private-key-pem' &&
      /^(?:tests\/|server\/ext\/test|server\/product-session\/.*\.test\.|windows\/test\/|tools\/.*test)/.test(rel) &&
      !/PROD|LIVE|REAL_KEY/i.test(line),
    reason: '仅限测试夹具目录中的临时测试 PEM 形态，源码与业务目录一律拒绝。',
  },
];

const RULES = [
  { id: 'private-key-pem', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g },
  { id: 'known-api-token', re: /\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-[A-Za-z0-9]{24,}|re_[A-Za-z0-9]{24,}|AKIA[0-9A-Z]{16})\b/g },
  { id: 'email-address', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
];

export const DEFAULT_SCAN_DIRS = [
  'website/official',
  'server/product-session',
  'server/webapp',
  'scripts/gates',
  'docs/qf30-bot',
  '.github/workflows',
  'windows/product-desktop.js',
  'windows/product-desktop.html',
  'windows/test/product-desktop-reconnect.test.cjs',
  'server/ext/account-selfservice-core.js',
  'server/ext/account-selfservice-page.js',
  'tests/bot-qf30-user-journey.test.cjs',
  'android-app/lib',
  'AppleApp',
];

const BINARY_EXT = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|7z|exe|dll|so|dylib|apk|ipa|pdf|mp4|mov|xcassets)$/i;

function isWhitelisted(match, rel, ruleId, line) {
  for (const w of FALSE_POSITIVE_WHITELIST) {
    if (w.test(match, rel, ruleId, line)) return w;
  }
  return null;
}

export function runSecretsGate(options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const targets = options.targets || DEFAULT_SCAN_DIRS;
  const violations = [];
  const whitelisted = [];
  const errors = [];
  let scanned = 0;
  let appleScanned = 0;

  function scanOne(full, rel) {
    if (BINARY_EXT.test(rel)) return false;
    scanned++;
    if (rel.startsWith('AppleApp/')) appleScanned++;
    const buf = fs.readFileSync(full);
    const { primaryText, utf16le, utf16be } = decodeFileVariants(buf, rel);
    const chunks = [primaryText];
    if (utf16le && utf16le !== primaryText) chunks.push(utf16le);
    if (utf16be && utf16be !== primaryText) chunks.push(utf16be);
    const text = chunks.join('\n');
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const rule of RULES) {
        rule.re.lastIndex = 0;
        let m;
        while ((m = rule.re.exec(line)) !== null) {
          const hit = m[0];
          if (rule.id === 'email-address' && /@[0-9]+\./.test(hit)) continue;
          const wl = isWhitelisted(hit, rel, rule.id, line);
          if (wl) {
            whitelisted.push({ rel, line: i + 1, rule: rule.id, whitelistId: wl.id, match: hit });
          } else {
            violations.push({ rel, line: i + 1, rule: rule.id, sample: hit.slice(0, 6) + '***' });
          }
        }
      }
    }
    return true;
  }

  for (const target of targets) {
    const full = path.join(repoRoot, target);
    if (!fs.existsSync(full)) {
      errors.push(`missing_target: ${target}`);
      continue;
    }
    const st = fs.statSync(full);
    if (st.isFile()) {
      if (!scanOne(full, target)) {
        errors.push(`zero_scannable_files: ${target}`);
      }
    } else {
      const list = walkFiles(full, { repoRoot });
      let targetScanned = 0;
      for (const f of list) {
        if (scanOne(f.full, f.rel)) targetScanned++;
      }
      if (targetScanned === 0) {
        errors.push(`zero_scannable_files: ${target}`);
      }
    }
  }

  if (scanned === 0) {
    errors.push('total_scanned_zero');
  }

  const scope = {
    targets,
    excludedExtensions: BINARY_EXT.source,
    excludedDirs: ['.git', 'node_modules'],
    scannedFiles: scanned,
    appleScannedFiles: appleScanned,
  };

  return {
    ok: errors.length === 0 && violations.length === 0 && scanned > 0,
    scope,
    whitelisted,
    violations,
    errors,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = runSecretsGate();
  console.log('[gate-secrets-email] scope:', JSON.stringify(res.scope));
  console.log('[gate-secrets-email] whitelistRules:', FALSE_POSITIVE_WHITELIST.map((w) => ({ id: w.id, scope: w.scope })));
  console.log('[gate-secrets-email] whitelistedCount:', res.whitelisted.length);
  for (const w of res.whitelisted) {
    console.log('  [WHITELIST:' + w.whitelistId + ']', w.rel + ':' + w.line, w.rule, 'match=' + w.match);
  }
  if (res.errors.length > 0) {
    for (const e of res.errors) console.error('  [FAIL:TARGET]', e);
  }
  console.log('[gate-secrets-email] violations:', res.violations.length);
  if (res.violations.length > 0) {
    for (const v of res.violations.slice(0, 30)) {
      console.error('  [FAIL]', v.rel + ':' + v.line, v.rule, v.sample);
    }
  }
  if (!res.ok) process.exit(1);
  console.log('[gate-secrets-email] PASS');
}
