import fs from 'node:fs';
import { requireTargetExists, walkFiles } from './_common.mjs';

/**
 * 门禁 2：真实邮箱、私钥、API 密钥/令牌防泄漏扫描
 * 严格白名单（无公开官方客服邮箱放行条——经核查前端与 3.0 服务端均无真实邮箱，与 check-public-contact-policy.py 口径一致）：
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

const SCAN_DIRS = [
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

const BINARY_EXT = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|7z|exe|dll|so|dylib|apk|ipa|pdf|mp4|mov|xcassets|storyboard|pbxproj)$/i;

const violations = [];
const whitelisted = [];
let scanned = 0;
let appleScanned = 0;

function isWhitelisted(match, rel, ruleId, line) {
  for (const w of FALSE_POSITIVE_WHITELIST) {
    if (w.test(match, rel, ruleId, line)) return w;
  }
  return null;
}

function scanOne(full, rel) {
  if (BINARY_EXT.test(rel)) return;
  scanned++;
  if (rel.startsWith('AppleApp/')) appleScanned++;
  const text = fs.readFileSync(full, 'utf8');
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
}

for (const target of SCAN_DIRS) {
  const full = requireTargetExists(target, 'gate-secrets-email');
  const st = fs.statSync(full);
  if (st.isFile()) {
    scanOne(full, target);
  } else {
    const list = walkFiles(full);
    if (list.length === 0) {
      console.error(`[gate-secrets-email] [FAIL] target directory yielded 0 files: ${target}`);
      process.exit(1);
    }
    for (const f of list) scanOne(f.full, f.rel);
  }
}

const scope = {
  targets: SCAN_DIRS,
  excludedExtensions: BINARY_EXT.source,
  excludedDirs: ['.git', 'node_modules'],
  scannedFiles: scanned,
  appleScannedFiles: appleScanned,
};

console.log('[gate-secrets-email] scope:', JSON.stringify(scope));
console.log('[gate-secrets-email] whitelistRules:', FALSE_POSITIVE_WHITELIST.map((w) => ({ id: w.id, scope: w.scope })));
console.log('[gate-secrets-email] whitelistedCount:', whitelisted.length);
for (const w of whitelisted) {
  console.log('  [WHITELIST:' + w.whitelistId + ']', w.rel + ':' + w.line, w.rule, 'match=' + w.match);
}
console.log('[gate-secrets-email] violations:', violations.length);
if (violations.length > 0) {
  for (const v of violations.slice(0, 30)) {
    console.error('  [FAIL]', v.rel + ':' + v.line, v.rule, v.sample);
  }
  process.exit(1);
}
console.log('[gate-secrets-email] PASS');
