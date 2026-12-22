#!/usr/bin/env node
// Gate 5: Website & Web client entry dead-link scan (relative href/src & local anchors)
// Exit code: 0 = 0 dead links; 1 = dead links found.
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, walkFiles, relPath } from './_common.mjs';

const HTML_ROOTS = [
  { root: 'website/official', webBase: 'website/official' },
  { root: 'server/webapp', webBase: 'server/webapp' },
];

const LINK_RE = /(?:href|src)=["']([^"']+)["']/gi;
const ID_RE = /\bid=["']([^"']+)["']/gi;

const deadLinks = [];
let checkedCount = 0;

for (const { root, webBase } of HTML_ROOTS) {
  const baseAbs = path.join(REPO_ROOT, webBase);
  for (const file of walkFiles([root], { exts: new Set(['.html', '.htm']) })) {
    const rel = relPath(file);
    if (rel.includes('/tests/') || rel.includes('/test/')) continue;
    const text = fs.readFileSync(file, 'utf8');
    const ids = new Set();
    let im;
    ID_RE.lastIndex = 0;
    while ((im = ID_RE.exec(text)) !== null) ids.add(im[1]);

    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      LINK_RE.lastIndex = 0;
      let m;
      while ((m = LINK_RE.exec(line)) !== null) {
        const raw = m[1].trim();
        if (!raw || raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('mailto:') || raw.startsWith('tel:') || raw.startsWith('data:') || raw.startsWith('javascript:')) {
          continue;
        }
        checkedCount++;
        if (raw.startsWith('#')) {
          const anchor = raw.slice(1);
          if (anchor && !ids.has(anchor)) {
            deadLinks.push({ file: rel, line: i + 1, target: raw, reason: 'missing-same-page-anchor' });
          }
          continue;
        }
        const [pathPart] = raw.split(/[?#]/);
        if (!pathPart) continue;
        // Skip server runtime API / app mount routes served by nginx/backend
        if (pathPart.startsWith('/api/') || pathPart.startsWith('/app/') || pathPart.startsWith('/releases/') || pathPart.startsWith('/downloads/')) {
          continue;
        }
        const resolved = pathPart.startsWith('/')
          ? path.join(baseAbs, pathPart.slice(1))
          : path.resolve(path.dirname(file), pathPart);
        const exists = fs.existsSync(resolved) || fs.existsSync(resolved + '.html') || fs.existsSync(path.join(resolved, 'index.html'));
        if (!exists) {
          deadLinks.push({ file: rel, line: i + 1, target: raw, reason: 'missing-local-target' });
        }
      }
    }
  }
}

console.log(JSON.stringify({
  gate: 'dead-links-scan',
  checkedRelativeLinks: checkedCount,
  deadLinkCount: deadLinks.length,
  deadLinks: deadLinks.slice(0, 60),
  truncated: deadLinks.length > 60
}, null, 2));

process.exit(deadLinks.length > 0 ? 1 : 0);
