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

export function requireTargetExists(relTarget, gateName) {
  const full = path.join(REPO_ROOT, relTarget);
  if (!fs.existsSync(full)) {
    console.error(`[${gateName}] [FAIL] required scan target does not exist: ${relTarget}`);
    process.exit(1);
  }
  return full;
}

export function sha256File(fullPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
}

export function walkFiles(dir, opts = {}) {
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
        const rel = path.relative(REPO_ROOT, full).replace(/\\/g, '/');
        if (ignoreFileRe && ignoreFileRe.test(rel)) continue;
        out.push({ full, rel });
      }
    }
  }
  visit(dir);
  return out;
}

export function relPath(p) {
  return path.relative(REPO_ROOT, p).replace(/\\/g, '/');
}
