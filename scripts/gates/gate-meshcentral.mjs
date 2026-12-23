import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, requireTargetExists, sha256File, walkFiles } from './_common.mjs';

/**
 * 门禁 1：旧内核（MeshCentral / MeshAgent / Mesh Agent / control.ashx / agent-heal 等）残留扫描
 * 口径：
 *   - 扫描真实目录（含 AppleApp/Sources、AppleApp/Services/Sources、AppleApp/Resources）；任一目标不存在直接红
 *   - 标记词表覆盖无空格/带空格/连字符/下划线及大小写变体
 *   - 台账强校验：每条必须带 sha256 且与磁盘一致，文件缺失或已清零未删台账条目直接红
 *   - 任何未登记命中或超出登记标记直接红
 */
export const LEGACY_MARKERS = [
  'meshcentral', 'mesh central', 'mesh-central', 'mesh_central',
  'meshagent', 'mesh agent', 'mesh-agent', 'mesh_agent',
  'meshcore', 'meshcmd', 'meshserver', 'meshrelay', 'meshctrl', 'amtmanager',
  'control.ashx', 'meshservice', 'meshcommander',
  'agent-heal', 'agent heal', 'agent_heal', 'qf-agent-heal', 'qf_agent_heal',
];

const DIST_TARGETS = [
  { group: 'website', dir: 'website/official' },
  { group: 'server-3.0', dir: 'server/product-session' },
  { group: 'webapp', dir: 'server/webapp' },
  { group: 'android-src', dir: 'android-app/lib' },
  { group: 'android-native', dir: 'android-app/android/app/src' },
  { group: 'apple', dir: 'AppleApp/Sources' },
  { group: 'apple', dir: 'AppleApp/Services/Sources' },
  { group: 'apple', dir: 'AppleApp/Resources' },
  { group: 'windows-3.0-renderer', files: ['windows/product-desktop.js', 'windows/product-desktop.html', 'windows/product-desktop.css'] },
  {
    group: 'windows-companion-pe',
    files: [
      'windows/lea/QFRLEA.exe',
      'windows/lea/qf-lea-client.exe',
      'windows/privacy-lock/app/QFLockService.exe',
      'windows/privacy-lock/app/qf-lockctl.exe',
      'windows/privacy-lock/app/QFLockUI.exe',
      'windows/privacy-lock/app/qf-lockupdater.exe',
      'windows/install-lea.ps1',
      'windows/install-system-services.ps1',
      'windows/privacy-lock/install.ps1',
      'windows/privacy-lock/install-upgrade.ps1',
      'windows/privacy-lock/uninstall.ps1',
      'windows/privacy-lock/install-manifest.template.json',
    ],
  },
];

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'test', 'tests', 'dist', 'build', 'fixtures', 'docs', '__tests__']);
const IGNORE_FILE_RE = /(\.test\.|\.spec\.|test[-_]|[-_]test\.|\.md$|\.txt$)/i;

const ledgerPath = path.join(REPO_ROOT, 'scripts/gates/known-residue-ledger.json');
const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
const ledgerMap = new Map();
const ledgerErrors = [];

for (const [catName, cat] of Object.entries(ledger.categories)) {
  for (const entry of cat.entries) {
    ledgerMap.set(entry.path, { category: catName, visited: false, ...entry });
    const full = path.join(REPO_ROOT, entry.path);
    if (!fs.existsSync(full)) {
      ledgerErrors.push({ rel: entry.path, reason: 'stale_missing_file (registered file no longer exists)' });
    } else if (!entry.sha256) {
      ledgerErrors.push({ rel: entry.path, reason: 'missing_ledger_sha256' });
    } else {
      const actualSha = sha256File(full);
      if (actualSha !== entry.sha256) {
        ledgerErrors.push({ rel: entry.path, reason: `ledger_sha256_mismatch (expected=${entry.sha256}, actual=${actualSha})` });
      }
    }
  }
}

const unexpectedHits = [];
const ledgerHits = [];
let scannedFiles = 0;
const groupCounts = {};

function scanFile(full, rel, group) {
  scannedFiles++;
  groupCounts[group] = (groupCounts[group] || 0) + 1;
  const buf = fs.readFileSync(full);
  const strAscii = buf.toString('latin1').toLowerCase();
  const isBin = /\.(?:exe|dll|sys|node)$/i.test(rel);
  const strUtf16 = isBin ? buf.toString('utf16le').toLowerCase() : '';
  const found = new Set();
  for (const marker of LEGACY_MARKERS) {
    if (strAscii.includes(marker) || (strUtf16 && strUtf16.includes(marker))) {
      found.add(marker);
    }
  }
  const reg = ledgerMap.get(rel);
  if (reg) reg.visited = true;

  if (found.size === 0) {
    if (reg) {
      ledgerErrors.push({ rel, reason: 'stale_cleared_entry (file now has 0 legacy markers; remove from ledger)' });
    }
    return;
  }

  const markers = [...found].sort();
  if (reg) {
    const allowed = new Set(reg.markers.map((x) => x.toLowerCase()));
    const extra = markers.filter((x) => !allowed.has(x));
    const missing = [...allowed].filter((x) => !found.has(x));
    if (extra.length > 0) {
      unexpectedHits.push({ rel, bytes: buf.length, markers, extraMarkers: extra, note: 'exceeds registered ledger markers' });
    } else if (missing.length > 0) {
      ledgerErrors.push({ rel, reason: `stale_ledger_markers (registered markers no longer present: ${missing.join(',')})` });
    } else {
      ledgerHits.push({ rel, category: reg.category, bytes: buf.length, sha256: reg.sha256, markers, reason: reg.reason });
    }
  } else {
    unexpectedHits.push({ rel, bytes: buf.length, markers, note: 'unregistered residue' });
  }
}

for (const target of DIST_TARGETS) {
  if (target.files) {
    for (const f of target.files) {
      const full = requireTargetExists(f, 'gate-meshcentral');
      scanFile(full, f, target.group);
    }
  } else {
    const dir = requireTargetExists(target.dir, 'gate-meshcentral');
    const files = walkFiles(dir, { ignoreDirs: IGNORE_DIRS, ignoreFileRe: IGNORE_FILE_RE });
    if (files.length === 0) {
      console.error(`[gate-meshcentral] [FAIL] target directory yielded 0 scannable files: ${target.dir}`);
      process.exit(1);
    }
    for (const { full, rel } of files) {
      scanFile(full, rel, target.group);
    }
  }
}

for (const [rel, reg] of ledgerMap.entries()) {
  if (!reg.visited && !ledgerErrors.some((e) => e.rel === rel)) {
    ledgerErrors.push({ rel, reason: 'stale_unvisited_entry (registered file is outside scan scope)' });
  }
}

const byCategory = { web_hashed_comments: 0, windows_companion_pe: 0, legacy_2x_excluded_source: 0 };
for (const h of ledgerHits) byCategory[h.category] = (byCategory[h.category] || 0) + 1;

const scope = {
  targets: DIST_TARGETS.map((t) => (t.dir ? t.dir : t.files)),
  excludedDirs: [...IGNORE_DIRS],
  excludedFilePattern: IGNORE_FILE_RE.source,
  markersCount: LEGACY_MARKERS.length,
  scannedFiles,
  scannedByGroup: groupCounts,
  appleScannedFiles: groupCounts.apple || 0,
  ledgerFile: 'scripts/gates/known-residue-ledger.json',
};

console.log('[gate-meshcentral] scope:', JSON.stringify(scope));
console.log('[gate-meshcentral] ledgerCount:', ledgerHits.length, 'byCategory:', JSON.stringify(byCategory));
for (const h of ledgerHits) {
  console.log(`  [LEDGER:${h.category}] ${h.rel} sha256=${h.sha256.slice(0, 12)}... markers=${h.markers.join(',')}`);
}
console.log('[gate-meshcentral] ledgerErrors:', ledgerErrors.length);
for (const e of ledgerErrors) {
  console.error('  [FAIL:LEDGER]', e.rel, e.reason);
}
console.log('[gate-meshcentral] unexpectedCount:', unexpectedHits.length);
for (const u of unexpectedHits) {
  console.error('  [FAIL]', u.rel, u.note, 'markers=' + u.markers.join(','));
}
if (ledgerErrors.length > 0 || unexpectedHits.length > 0) {
  process.exit(1);
}
console.log('[gate-meshcentral] PASS (0 unexpected residues, 0 ledger errors; NOTE: ledger entries remain tracked until cleared)');
