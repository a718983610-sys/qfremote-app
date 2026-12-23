import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, decodeFileVariants, sha256File, walkFiles } from './_common.mjs';

/**
 * 门禁 1：旧内核（MeshCentral / MeshAgent / Mesh Agent / control.ashx / agent-heal 等）残留扫描
 * 第五批去自证加固：
 *   - 台账条目总数钉死上限 MAX_LEDGER_ENTRIES = 8（超限必红），类别白名单强校验
 *   - 展开顺序修为 { ...entry, category: catName, visited: false }，防止条目伪造 visited/category
 *   - Apple 扫描面扩到 AppleApp 全仓（含 Distribution）
 *   - UTF-16LE 解码扩到全部文本扩展名（.ps1/.js/.html/.dart/.swift 等）及二进制
 */
export const LEGACY_MARKERS = [
  'meshcentral', 'mesh central', 'mesh-central', 'mesh_central',
  'meshagent', 'mesh agent', 'mesh-agent', 'mesh_agent',
  'meshcore', 'meshcmd', 'meshserver', 'meshrelay', 'meshctrl', 'amtmanager',
  'control.ashx', 'meshservice', 'meshcommander',
  'agent-heal', 'agent heal', 'agent_heal', 'qf-agent-heal', 'qf_agent_heal',
];

export const MAX_LEDGER_ENTRIES = 8;
export const ALLOWED_LEDGER_CATEGORIES = new Set([
  'web_hashed_comments',
  'windows_companion_pe',
  'legacy_2x_excluded_source',
]);

export const DEFAULT_DIST_TARGETS = [
  { group: 'website', dir: 'website/official' },
  { group: 'server-3.0', dir: 'server/product-session' },
  { group: 'webapp', dir: 'server/webapp' },
  { group: 'android-src', dir: 'android-app/lib' },
  { group: 'android-native', dir: 'android-app/android/app/src' },
  { group: 'apple', dir: 'AppleApp' },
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
// Exclude unit tests, markdown/txt docs, and the IPA legacy-marker rejector script itself (which defines the deny-list)
const IGNORE_FILE_RE = /(\.test\.|\.spec\.|test[-_]|[-_]test\.|\.md$|\.txt$|AppleApp\/Distribution\/check_ipa_legacy_account\.py$)/i;

export function runMeshCentralGate(options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const ledgerPath = options.ledgerPath || path.join(repoRoot, 'scripts/gates/known-residue-ledger.json');
  const targets = options.targets || DEFAULT_DIST_TARGETS;
  const maxEntries = typeof options.maxEntries === 'number' ? options.maxEntries : MAX_LEDGER_ENTRIES;

  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const ledgerMap = new Map();
  const ledgerErrors = [];

  if (!ledger || typeof ledger !== 'object' || !ledger.categories || typeof ledger.categories !== 'object' || Array.isArray(ledger.categories)) {
    ledgerErrors.push({ rel: 'known-residue-ledger.json', reason: 'invalid_ledger_structure' });
  } else {
    let totalEntries = 0;
    for (const [catName, cat] of Object.entries(ledger.categories)) {
      if (!ALLOWED_LEDGER_CATEGORIES.has(catName)) {
        ledgerErrors.push({ rel: 'known-residue-ledger.json', reason: `unknown_ledger_category (${catName})` });
        continue;
      }
      const entries = Array.isArray(cat && cat.entries) ? cat.entries : null;
      if (!entries) {
        ledgerErrors.push({ rel: 'known-residue-ledger.json', reason: `invalid_category_entries (${catName})` });
        continue;
      }
      for (const entry of entries) {
        totalEntries++;
        if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string' || !entry.path) {
          ledgerErrors.push({ rel: 'known-residue-ledger.json', reason: 'invalid_ledger_entry_path' });
          continue;
        }
        if (ledgerMap.has(entry.path)) {
          ledgerErrors.push({ rel: entry.path, reason: 'duplicate_ledger_entry' });
          continue;
        }
        // Spread entry FIRST so entry cannot spoof category or visited: true
        ledgerMap.set(entry.path, { ...entry, category: catName, visited: false });
        const full = path.join(repoRoot, entry.path);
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
    if (totalEntries > maxEntries) {
      ledgerErrors.push({
        rel: 'known-residue-ledger.json',
        reason: `ledger_entry_limit_exceeded (count=${totalEntries}, max=${maxEntries})`,
      });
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
    const { latin1Lower, utf16leLower } = decodeFileVariants(buf, rel);
    const found = new Set();
    for (const marker of LEGACY_MARKERS) {
      if (latin1Lower.includes(marker) || (utf16leLower && utf16leLower.includes(marker))) {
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
      const allowed = new Set((reg.markers || []).map((x) => x.toLowerCase()));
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

  for (const target of targets) {
    if (target.files) {
      for (const f of target.files) {
        const full = path.join(repoRoot, f);
        if (!fs.existsSync(full)) {
          ledgerErrors.push({ rel: f, reason: 'missing_required_target' });
          continue;
        }
        scanFile(full, f, target.group);
      }
    } else {
      const dir = path.join(repoRoot, target.dir);
      if (!fs.existsSync(dir)) {
        ledgerErrors.push({ rel: target.dir, reason: 'missing_required_target_dir' });
        continue;
      }
      const files = walkFiles(dir, { repoRoot, ignoreDirs: IGNORE_DIRS, ignoreFileRe: IGNORE_FILE_RE });
      if (files.length === 0) {
        ledgerErrors.push({ rel: target.dir, reason: 'zero_scannable_files_in_target_dir' });
        continue;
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
    targets: targets.map((t) => (t.dir ? t.dir : t.files)),
    excludedDirs: [...IGNORE_DIRS],
    excludedFilePattern: IGNORE_FILE_RE.source,
    markersCount: LEGACY_MARKERS.length,
    maxLedgerEntries: maxEntries,
    scannedFiles,
    scannedByGroup: groupCounts,
    appleScannedFiles: groupCounts.apple || 0,
    ledgerFile: path.relative(repoRoot, ledgerPath).replace(/\\/g, '/'),
  };

  return {
    ok: ledgerErrors.length === 0 && unexpectedHits.length === 0 && scannedFiles > 0,
    scope,
    ledgerHits,
    byCategory,
    ledgerErrors,
    unexpectedHits,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = runMeshCentralGate();
  console.log('[gate-meshcentral] scope:', JSON.stringify(res.scope));
  console.log('[gate-meshcentral] ledgerCount:', res.ledgerHits.length, 'byCategory:', JSON.stringify(res.byCategory));
  for (const h of res.ledgerHits) {
    console.log(`  [LEDGER:${h.category}] ${h.rel} sha256=${h.sha256.slice(0, 12)}... markers=${h.markers.join(',')}`);
  }
  console.log('[gate-meshcentral] ledgerErrors:', res.ledgerErrors.length);
  for (const e of res.ledgerErrors) {
    console.error('  [FAIL:LEDGER]', e.rel, e.reason);
  }
  console.log('[gate-meshcentral] unexpectedCount:', res.unexpectedHits.length);
  for (const u of res.unexpectedHits) {
    console.error('  [FAIL]', u.rel, u.note, 'markers=' + u.markers.join(','));
  }
  if (!res.ok) {
    process.exit(1);
  }
  console.log('[gate-meshcentral] PASS (0 unexpected residues, 0 ledger errors; NOTE: ledger entries remain tracked until cleared)');
}
