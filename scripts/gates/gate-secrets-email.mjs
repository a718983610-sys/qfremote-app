#!/usr/bin/env node
// Gate 2: Real email and secret/token scan (ALL matched values are REDACTED in output)
// Exit code: 0 = 0 real hits; 1 = hits found.
import fs from 'node:fs';
import { REPO_ROOT, walkFiles, relPath } from './_common.mjs';

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}/g;
const SAFE_EMAIL_DOMAINS = new Set([
  'example.com', 'example.org', 'example.net', 'example.invalid',
  'test.local', 'localhost.localdomain', 'qfremote.invalid', 'invalid.test',
  'users.noreply.github.com', 'placeholder.invalid', 'qfremote.test'
]);
const SAFE_LOCAL_PREFIXES = ['noreply', 'no-reply', 'example', 'test', 'demo', 'placeholder', 'sample', 'user', 'someone'];

const SECRET_RULES = [
  { cat: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { cat: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { cat: 'resend-key', re: /\bre_[A-Za-z0-9_]{20,}\b/ },
  { cat: 'openai-or-sk-key', re: /\bsk-(?:live|test|proj)?-?[A-Za-z0-9]{24,}\b/ },
  { cat: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
];

const SCAN_ROOTS = [
  'website/official',
  'server/webapp',
  'server/product-session',
  'server/friends',
  'server/register',
  'server/gateway',
  'server/ext',
  'android-app/lib',
  'AppleApp/Sources',
  'AppleApp/Services',
  'windows',
  'docs',
  '.github/workflows'
];

const hits = [];

for (const file of walkFiles(SCAN_ROOTS)) {
  const rel = relPath(file);
  if (rel.startsWith('scripts/gates/')) continue;
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Email check
    EMAIL_RE.lastIndex = 0;
    let m;
    while ((m = EMAIL_RE.exec(line)) !== null) {
      const full = m[0].toLowerCase();
      const [local, domain] = full.split('@');
      if (SAFE_EMAIL_DOMAINS.has(domain)) continue;
      if (domain.endsWith('.invalid') || domain.endsWith('.example') || domain.endsWith('.test') || domain.endsWith('.local')) continue;
      if (SAFE_LOCAL_PREFIXES.some(p => local === p || local.startsWith(p + '+') || local.startsWith(p + '.'))) continue;
      // Ignore JS/TS/Dart/Swift decorators or package scoped names like @electron/asar or foo@1.2.3
      if (domain.match(/^[0-9]+\./)) continue;
      hits.push({ file: rel, line: i + 1, category: 'real-email', value: '***REDACTED***' });
      break;
    }
    // Secret check (skip test fixture files for synthetic private key headers)
    const isTestFile = rel.includes('.test.') || rel.includes('/test/') || rel.includes('/tests/') || rel.endsWith('Tests.swift') || rel.endsWith('_test.dart');
    for (const r of SECRET_RULES) {
      if (r.cat === 'private-key' && isTestFile) continue;
      if (r.re.test(line)) {
        hits.push({ file: rel, line: i + 1, category: r.cat, value: '***REDACTED***' });
      }
    }
  }
}

console.log(JSON.stringify({
  gate: 'secrets-email-scan',
  hitCount: hits.length,
  hits: hits.slice(0, 60),
  truncated: hits.length > 60
}, null, 2));

process.exit(hits.length > 0 ? 1 : 0);
