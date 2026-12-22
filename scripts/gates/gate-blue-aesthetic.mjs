#!/usr/bin/env node
// Gate 3: Blue aesthetic residue scan (UI files across Web, Website, Windows, Android, Apple)
// Exit code: 0 = 0 blue aesthetic hits; 1 = hits found.
import fs from 'node:fs';
import { walkFiles, relPath } from './_common.mjs';

const UI_ROOTS = [
  'website/official',
  'server/webapp',
  'windows',
  'android-app/lib',
  'AppleApp/Sources',
];

const UI_EXTS = new Set(['.css', '.html', '.htm', '.js', '.mjs', '.dart', '.swift', '.svg']);

const HEX_RE = /#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;
const RGB_RE = /rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/gi;
const TAILWIND_BLUE_RE = /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:blue|sky|cyan|indigo)-\d{2,3}\b/g;
const NAMED_BLUE_RE = /(?:color|background|border|fill|stroke)\s*:\s*(?:blue|royalblue|dodgerblue|steelblue|skyblue|deepskyblue|cornflowerblue|navy|cyan|aqua|indigo)\b/gi;
const SWIFT_DART_BLUE_RE = /\b(?:Color\.blue|Colors\.blue|Colors\.lightBlue|Colors\.indigo|Colors\.cyan|UIColor\.systemBlue|UIColor\.blue)\b/g;

function isBlueRgb(r, g, b) {
  return b >= 95 && (b - r) >= 32 && (b - g) >= 22;
}

function parseHex(hex) {
  if (hex.length === 3) {
    return [parseInt(hex[0]+hex[0], 16), parseInt(hex[1]+hex[1], 16), parseInt(hex[2]+hex[2], 16)];
  }
  return [parseInt(hex.slice(0,2), 16), parseInt(hex.slice(2,4), 16), parseInt(hex.slice(4,6), 16)];
}

const hits = [];

for (const file of walkFiles(UI_ROOTS, { exts: UI_EXTS })) {
  const rel = relPath(file);
  if (rel.includes('/test/') || rel.includes('/tests/') || rel.includes('.test.') || rel.includes('node_modules')) continue;
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('//') || line.trim().startsWith('/*') || line.trim().startsWith('*')) continue;
    let found = null;
    HEX_RE.lastIndex = 0;
    let m;
    while ((m = HEX_RE.exec(line)) !== null) {
      const [r, g, b] = parseHex(m[1]);
      if (isBlueRgb(r, g, b)) { found = '#' + m[1]; break; }
    }
    if (!found) {
      RGB_RE.lastIndex = 0;
      while ((m = RGB_RE.exec(line)) !== null) {
        if (isBlueRgb(+m[1], +m[2], +m[3])) { found = m[0] + ')'; break; }
      }
    }
    if (!found) {
      TAILWIND_BLUE_RE.lastIndex = 0;
      if ((m = TAILWIND_BLUE_RE.exec(line))) found = m[0];
    }
    if (!found) {
      NAMED_BLUE_RE.lastIndex = 0;
      if ((m = NAMED_BLUE_RE.exec(line))) found = m[0];
    }
    if (!found) {
      SWIFT_DART_BLUE_RE.lastIndex = 0;
      if ((m = SWIFT_DART_BLUE_RE.exec(line))) found = m[0];
    }
    if (found) {
      hits.push({ file: rel, line: i + 1, token: found });
    }
  }
}

console.log(JSON.stringify({
  gate: 'blue-aesthetic-scan',
  hitCount: hits.length,
  hits: hits.slice(0, 60),
  truncated: hits.length > 60
}, null, 2));

process.exit(hits.length > 0 ? 1 : 0);
