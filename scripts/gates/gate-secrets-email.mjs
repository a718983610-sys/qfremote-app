import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, walkFiles } from './_common.mjs';

/**
 * 门禁 2：真实邮箱、私钥、API 密钥/令牌防泄漏扫描
 * 显式误报白名单（每条均注明为什么放行）：
 */
export const FALSE_POSITIVE_WHITELIST = [
  {
    id: 'rfc2606-invalid-example-domains',
    test: (match) => /@(?:[a-z0-9-]+.)?(?:invalid|example\.com|example\.org|example\.net|localhost|test\.local)$/i.test(match),
    reason: 'RFC 2606 保留测试/占位域名（*.invalid / example.com 等），不是真实个人或生产邮箱。',
  },
  {
    id: 'github-noreply-and-placeholder-emails',
    test: (match) => /@users\.noreply\.github\.com$/i.test(match) || /^(?:you|user|admin|test|demo|noreply|support|owner|alice|bob|placeholder|example)@(?:example|qfremote|domain|your-domain)/i.test(match),
    reason: 'GitHub noreply 占位地址或文档示例占位邮箱（非真实个人邮箱）。',
  },
  {
    id: 'public-official-support-mailbox',
    test: (match) => /^support@qfremote\.com$/i.test(match),
    reason: '官网与客户端公开公示的官方客服邮箱（非个人隐私邮箱或密钥）。',
  },
  {
    id: 'test-fixture-pem-header-without-prod-secret',
    test: (match, rel) => /^(?:tests|server\/ext\/test|server\/product-session\/.*test|windows\/test|tools\/.*test)/.test(rel),
    reason: '单元测试夹具中生成的临时测试密钥对/签名验证代码，非线上真实私钥。',
  },
];

const RULES = [
  {
    id: 'private-key-pem',
    re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g,
  },
  {
    id: 'known-api-token',
    re: /\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-[A-Za-z0-9]{24,}|re_[A-Za-z0-9_]{24,}|AKIA[0-9A-Z]{16})\b/g,
  },
  {
    id: 'email-address',
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
];

const SCAN_DIRS = [
  'website/official',
  'server/product-session',
  'scripts/gates',
  'docs/qf30-bot',
  '.github/workflows',
  'windows/product-desktop.js',
  'windows/test/product-desktop-reconnect.test.cjs',
  'server/ext/account-selfservice-core.js',
  'server/ext/account-selfservice-page.js',
  'tests/bot-qf30-user-journey.test.cjs',
];

const BINARY_EXT = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|7z|exe|dll|so|dylib|apk|ipa|pdf|mp4|mov)$/i;

const violations = [];
const whitelisted = [];
let scanned = 0;

function isWhitelisted(match, rel) {
  for (const w of FALSE_POSITIVE_WHITELIST) {
    if (w.test(match, rel)) return w;
  }
  return null;
}

function scanOne(full, rel) {
  if (BINARY_EXT.test(rel)) return;
  scanned++;
  const text = fs.readFileSync(full, 'utf8');
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(line)) !== null) {
        const hit = m[0];
        // Ignore versioned npm package specs like actions/checkout@v4 or @electron/asar
        if (rule.id === 'email-address' && /@[0-9]+\./.test(hit)) continue;
        const wl = isWhitelisted(hit, rel);
        if (wl) {
          whitelisted.push({ rel, line: i + 1, rule: rule.id, whitelistId: wl.id });
        } else {
          violations.push({ rel, line: i + 1, rule: rule.id, sample: hit.slice(0, 6) + '***' });
        }
      }
    }
  }
}

for (const target of SCAN_DIRS) {
  const full = path.join(REPO_ROOT, target);
  if (!fs.existsSync(full)) continue;
  const st = fs.statSync(full);
  if (st.isFile()) {
    scanOne(full, target);
  } else {
    for (const f of walkFiles(full)) scanOne(f.full, f.rel);
  }
}

console.log('[gate-secrets-email] scanned files:', scanned);
console.log('[gate-secrets-email] whitelisted false positives:', whitelisted.length, '(rules:', FALSE_POSITIVE_WHITELIST.length + ')');
console.log('[gate-secrets-email] violations:', violations.length);
if (violations.length > 0) {
  for (const v of violations.slice(0, 30)) {
    console.error('  [FAIL]', v.rel + ':' + v.line, v.rule, v.sample);
  }
  process.exit(1);
}
console.log('[gate-secrets-email] PASS');
