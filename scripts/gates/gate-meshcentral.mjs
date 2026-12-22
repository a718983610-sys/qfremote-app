import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, walkFiles } from './_common.mjs';

/**
 * 门禁 1：旧内核（MeshCentral / MeshAgent / control.ashx / agent-heal 等）残留扫描
 * 口径：
 *   - 强制输出扫描范围（scope）
 *   - 读取 known-residue-ledger.json 三类已知残留台账（web_hashed_comments / windows_companion_pe / legacy_2x_excluded_source）
 *   - 任何不在台账中的新增残留、或台账条目新增未登记标记、或已清零类别出现回流 -> 立即 exit 1 红灯
 *   - 报告如实区分 ledgerCount（台账挂账数）与 unexpectedCount（新增违规数），绝不把台账挂账说成清零
 */
const LEGACY_MARKERS = [
  'meshcentral', 'meshagent', 'meshcore', 'meshcmd',
  'meshserver', 'meshrelay', 'meshctrl', 'amtmanager',
  'control.ashx', 'meshservice', 'meshcommander',
  'agent-heal', 'qf-agent-heal',
];
const MARKER_RE = new RegExp(LEGACY_MARKERS.join('|'), 'gi');

const DIST_TARGETS = [
  { group: 'website', dir: 'website/official' },
  { group: 'server-3.0', dir: 'server/product-session' },
  { group: 'webapp', dir: 'server/webapp' },
  { group: 'android-src', dir: 'android-app/lib' },
  { group: 'android-native', dir: 'android-app/android/app/src' },
  { group: 'apple', dir: 'apple-app' },
  { group: 'windows-3.0-renderer', files: ['windows/product-desktop.js', 'windows/product-desktop.html', 'windows/product-desktop.css'] },
  { group: 'windows-companion-pe', files: ['windows/lea/QFRLEA.exe', 'windows/privacy-lock/app/QFLockService.exe', 'windows/privacy-lock/app/qf-lockctl.exe'] },
];

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'test', 'tests', 'dist', 'build', 'fixtures', 'docs', '__tests__']);
const IGNORE_FILE_RE = /(\.test\.|\.spec\.|test[-_]|[-_]test\.|\.md$|\.txt$)/i;

const ledgerPath = path.join(REPO_ROOT, 'scripts/gates/known-residue-ledger.json');
const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
const ledgerMap = new Map();
for (const [catName, cat] of Object.entries(ledger.categories)) {
  for (const entry of cat.entries) {
    ledgerMap.set(entry.path, { category: catName, ...entry });
  }
}

const unexpectedHits = [];
const ledgerHits = [];
let scannedFiles = 0;

function scanFile(full, rel) {
  scannedFiles++;
  const buf = fs.readFileSync(full);
  const strAscii = buf.toString('latin1');
  const strUtf16 = rel.toLowerCase().endsWith('.exe') || rel.toLowerCase().endsWith('.dll')
    ? buf.toString('utf16le')
    : '';
  const found = new Set();
  for (const hay of [strAscii, strUtf16]) {
    if (!hay) continue;
    MARKER_RE.lastIndex = 0;
    let m;
    while ((m = MARKER_RE.exec(hay)) !== null) found.add(m[0].toLowerCase());
  }
  if (found.size === 0) return;

  const markers = [...found].sort();
  const reg = ledgerMap.get(rel);
  if (reg) {
    const allowed = new Set(reg.markers.map((x) => x.toLowerCase()));
    const extra = markers.filter((x) => !allowed.has(x));
    if (extra.length > 0) {
      unexpectedHits.push({ rel, bytes: buf.length, markers, extraMarkers: extra, note: 'exceeds registered ledger markers' });
    } else {
      ledgerHits.push({ rel, category: reg.category, bytes: buf.length, markers, reason: reg.reason });
    }
  } else {
    unexpectedHits.push({ rel, bytes: buf.length, markers, note: 'unregistered residue' });
  }
}

for (const target of DIST_TARGETS) {
  if (target.files) {
    for (const f of target.files) {
      const full = path.join(REPO_ROOT, f);
      if (fs.existsSync(full)) scanFile(full, f);
    }
  } else {
    const dir = path.join(REPO_ROOT, target.dir);
    for (const { full, rel } of walkFiles(dir, { ignoreDirs: IGNORE_DIRS, ignoreFileRe: IGNORE_FILE_RE })) {
      scanFile(full, rel);
    }
  }
}

const byCategory = { web_hashed_comments: 0, windows_companion_pe: 0, legacy_2x_excluded_source: 0 };
for (const h of ledgerHits) byCategory[h.category] = (byCategory[h.category] || 0) + 1;

const scope = {
  targets: DIST_TARGETS.map((t) => t.dir || t.files),
  extensions: 'all non-test/non-doc files + 3 Windows companion PEs',
  excludedDirs: [...IGNORE_DIRS],
  excludedFilePattern: IGNORE_FILE_RE.source,
  scannedFiles,
};

console.log('[gate-meshcentral] scope:', JSON.stringify(scope));
console.log('[gate-meshcentral] ledgerCount:', ledgerHits.length, '(byCategory:', JSON.stringify(byCategory) + ') — 注：台账挂账不等于全仓清零');
for (const h of ledgerHits) {
  console.log('  [LEDGER:' + h.category + ']', h.rel, 'markers=' + h.markers.join(','), '—', h.reason);
}
console.log('[gate-meshcentral] unexpectedCount:', unexpectedHits.length);

if (unexpectedHits.length > 0) {
  console.error('[gate-meshcentral] FAIL: unexpected/unregistered legacy kernel markers:');
  for (const h of unexpectedHits) {
    console.error('  -', h.rel, 'markers=' + h.markers.join(','), h.note || '');
  }
  process.exit(1);
}
console.log('[gate-meshcentral] PASS (0 unexpected hits; ' + ledgerHits.length + ' known items tracked in ledger)');
