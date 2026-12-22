import fs from 'node:fs';
import path from 'node:path';

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

const DEFAULT_SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.gradle', '.dart_tool',
  'Pods', 'DerivedData', '__pycache__', '.venv'
]);

const TEXT_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.html', '.htm',
  '.css', '.scss', '.svg', '.md', '.txt', '.yml', '.yaml', '.sh', '.py',
  '.dart', '.swift', '.kt', '.java', '.gradle', '.kts', '.nsi', '.nsh',
  '.ps1', '.c', '.h', '.xml', '.plist', '.conf', '.service', '.ini', '.toml'
]);

export function walkFiles(roots, opts = {}) {
  const { includeBinary = false, exts = null, skipDirs = DEFAULT_SKIP_DIRS } = opts;
  const results = [];
  function visit(dir) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name)) continue;
        visit(full);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (exts && !exts.has(ext)) continue;
        if (!includeBinary && !exts && !TEXT_EXTS.has(ext)) continue;
        results.push(full);
      }
    }
  }
  for (const r of roots) {
    const abs = path.isAbsolute(r) ? r : path.join(REPO_ROOT, r);
    if (fs.existsSync(abs)) {
      const st = fs.statSync(abs);
      if (st.isFile()) results.push(abs);
      else visit(abs);
    }
  }
  results.sort();
  return results;
}

export function relPath(abs) {
  return path.relative(REPO_ROOT, abs).split(path.sep).join('/');
}
