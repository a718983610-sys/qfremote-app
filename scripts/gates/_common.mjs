import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

const DEFAULT_IGNORE_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.dart_tool', '.gradle',
  'DerivedData', 'Pods', '__pycache__', '.cache', 'coverage',
]);

export const TEXT_UTF16_EXT_RE = /\.(?:ps1|js|mjs|cjs|ts|tsx|jsx|dart|swift|html?|css|json|bat|cmd|md|txt|yml|yaml|xml|sh|py|c|cc|cpp|h|hpp|kt|java|gradle|plist|strings|ini|cfg|conf|toml|env|exe|dll|node|sys)$/i;

export function requireTargetExists(relTarget, gateName, repoRoot = REPO_ROOT) {
  const full = path.join(repoRoot, relTarget);
  if (!fs.existsSync(full)) {
    console.error(`[${gateName}] [FAIL] required scan target does not exist: ${relTarget}`);
    process.exit(1);
  }
  return full;
}

export function sha256File(fullPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
}

/**
 * Decode a file buffer into UTF-8/latin1 AND UTF-16LE variants (with or without BOM)
 * across all text and binary extensions so UTF-16LE hidden payloads in .ps1/.js/etc. cannot evade gates.
 */
export function decodeFileVariants(buf, relPath = '') {
  const hasUtf16LeBom = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe;
  let oddNulls = 0;
  const samplePairs = Math.min(Math.floor(buf.length / 2), 256);
  for (let i = 0; i < samplePairs; i++) {
    if (buf[i * 2 + 1] === 0x00 && buf[i * 2] !== 0x00) oddNulls++;
  }
  const looksUtf16Le = hasUtf16LeBom || (samplePairs >= 4 && oddNulls / samplePairs >= 0.3);
  const body = hasUtf16LeBom ? buf.subarray(2) : buf;
  const utf8 = buf.toString('utf8');
  const latin1Lower = buf.toString('latin1').toLowerCase();
  const shouldDecodeUtf16 = looksUtf16Le || TEXT_UTF16_EXT_RE.test(relPath);
  let utf16le = '';
  if (shouldDecodeUtf16 && body.length >= 2) {
    const evenStr = body.toString('utf16le');
    const oddStr = body.length >= 3 ? body.subarray(1).toString('utf16le') : '';
    utf16le = looksUtf16Le ? evenStr : evenStr + '\n' + oddStr;
  }
  const primaryText = looksUtf16Le ? utf16le : utf8;
  return {
    utf8,
    primaryText,
    latin1Lower,
    utf16le,
    utf16leLower: utf16le.toLowerCase(),
    looksUtf16Le,
  };
}

export function walkFiles(dir, opts = {}) {
  const repoRoot = opts.repoRoot || REPO_ROOT;
  const ignoreDirs = opts.ignoreDirs || DEFAULT_IGNORE_DIRS;
  const ignoreFileRe = opts.ignoreFileRe || null;
  const out = [];
  if (!fs.existsSync(dir)) return out;
  function visit(cur) {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ignoreDirs.has(ent.name)) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) visit(full);
      else {
        const rel = path.relative(repoRoot, full).replace(/\\/g, '/');
        if (ignoreFileRe && ignoreFileRe.test(rel)) continue;
        out.push({ full, rel });
      }
    }
  }
  visit(dir);
  return out;
}

export function relPath(p, repoRoot = REPO_ROOT) {
  return path.relative(repoRoot, p).replace(/\\/g, '/');
}
