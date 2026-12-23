import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, decodeFileVariants, sha256File } from './_common.mjs';
import { loadDistributionMembers } from './distribution-membership.mjs';

/**
 * 门禁 1：旧内核（MeshCentral / MeshAgent / Mesh Agent / control.ashx / agent-heal 等）残留扫描
 * 第五批去自证加固：
 *   - 台账条目总数钉死上限 MAX_LEDGER_ENTRIES = 8（超限必红），类别白名单强校验
 *   - 展开顺序修为 { ...entry, category: catName, visited: false }，防止条目伪造 visited/category
 *   - Apple 扫描面扩到 AppleApp 全仓（含 Distribution）
 * 第六批：分发成员才可跳过 test/docs；IPA 检查器豁免须登记且不能随包；UTF-16BE 与无扩展名同样扫描。
 * 第七批：台账身份钉死不再看文件名。生产调用一律对照 PINNED_LEDGER_PATHS。
 * 第八批：skipLedgerPin / pinnedPaths 只有测试注入口 testPinOverride 才能改。
 * 生产入口和命令行参数到不了这个口。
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

export const PINNED_LEDGER_PATHS = [
  'windows/lea/QFRLEA.exe',
  'windows/privacy-lock/app/QFLockService.exe',
  'windows/privacy-lock/app/qf-lockctl.exe',
  'windows/privacy-lock/install.ps1',
  'android-app/lib/app/session/session_coordinator.dart',
  'android-app/lib/core/login_bridge.dart',
  'android-app/lib/core/session_perf.dart',
  'android-app/lib/data/session/session_recording.dart',
];

/** Tests must pass this exact token. Production calls and CLI flags cannot. */
export const TEST_PIN_OVERRIDE = 'qf30-gate-test-inject';

export function resolveLedgerPin(options = {}) {
  const injected = options.testPinOverride === TEST_PIN_OVERRIDE;
  if (!injected) return { paths: PINNED_LEDGER_PATHS, source: 'production-pinned' };
  if (options.skipLedgerPin === true) return { paths: null, source: 'test-skip' };
  if (Array.isArray(options.pinnedPaths)) return { paths: options.pinnedPaths, source: 'test-custom' };
  return { paths: PINNED_LEDGER_PATHS, source: 'test-default' };
}

export const IPA_LEGACY_CHECKER = {
  path: 'AppleApp/Distribution/check_ipa_legacy_account.py',
  reason: 'IPA 出包前拒签脚本：文件自身带 meshcentral/control.ashx 拒绝名单，命中会 raise ValueError。它不是 IPA 成员。仅当不在分发清单中才豁免；一旦打进分发包必须扫描，不能靠豁免藏残留。',
};

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'test', 'tests', 'dist', 'build', 'fixtures', 'docs', '__tests__']);
// Unit tests, markdown, and txt are skipped only after distribution membership proves they do not ship.
const IGNORE_FILE_RE = /(\.test\.|\.spec\.|test[-_]|[-_]test\.|\.md$|\.txt$)/i;
const IGNORED_DIR_NAMES = new Set(['test', 'tests', 'fixtures', 'docs', '__tests__']);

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
    const ledgerBase = path.basename(ledgerPath);
    const pinChoice = resolveLedgerPin(options);
    const pin = pinChoice.paths;
    if (pin) {
      const actual = new Set(ledgerMap.keys());
      const expected = new Set(pin.map((p) => String(p)));
      const missing = [...expected].filter((p) => !actual.has(p));
      const extra = [...actual].filter((p) => !expected.has(p));
      if (missing.length || extra.length) {
        ledgerErrors.push({
          rel: ledgerBase,
          reason: `ledger_identity_changed (missing=${missing.join('|')}; extra=${extra.join('|')})`,
        });
      }
    }
  }

  const unexpectedHits = [];
  const ledgerHits = [];
  const exemptions = [];
  let scannedFiles = 0;
  let skippedNonMembers = 0;
  const groupCounts = {};
  const proof = options.distributionProof || loadDistributionMembers(repoRoot);
  if (!proof.ok) {
    ledgerErrors.push({
      rel: 'distribution-membership',
      reason: 'distribution_membership_unproven (' + (proof.errors || []).join('; ') + ')',
    });
  }
  const members = proof.members || new Set();

  function pathHasIgnoredDir(rel) {
    return rel.split('/').some((part) => IGNORED_DIR_NAMES.has(part));
  }

  function exemptionApplies(rel, full) {
    if (rel !== IPA_LEGACY_CHECKER.path) return false;
    if (!proof.ok || members.has(rel)) return false;
    let text = '';
    try { text = fs.readFileSync(full, 'utf8'); } catch (e) { return false; }
    const stillRejects = text.includes('meshcentral') && text.includes('control.ashx') && /raise\s+ValueError/.test(text);
    return stillRejects;
  }

  function scanFile(full, rel, group) {
    scannedFiles++;
    groupCounts[group] = (groupCounts[group] || 0) + 1;
    const buf = fs.readFileSync(full);
    const { latin1Lower, utf16leLower, utf16beLower } = decodeFileVariants(buf, rel);
    const found = new Set();
    for (const marker of LEGACY_MARKERS) {
      if (latin1Lower.includes(marker) || (utf16leLower && utf16leLower.includes(marker)) || (utf16beLower && utf16beLower.includes(marker))) {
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

  function considerFile(full, rel, group) {
    const structuralIgnore = pathHasIgnoredDir(rel) || IGNORE_FILE_RE.test(rel);
    const ipa = rel === IPA_LEGACY_CHECKER.path;
    if (!structuralIgnore && !ipa) {
      scanFile(full, rel, group);
      return;
    }
    if (!proof.ok || members.has(rel)) {
      scanFile(full, rel, group);
      return;
    }
    if (ipa && exemptionApplies(rel, full)) {
      exemptions.push({ rel, reason: IPA_LEGACY_CHECKER.reason });
      return;
    }
    if (ipa) {
      scanFile(full, rel, group);
      return;
    }
    skippedNonMembers++;
  }

  function walkTarget(dir, group) {
    let seen = 0;
    function visit(cur) {
      for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
        if (ent.name === '.git' || ent.name === 'node_modules') continue;
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) visit(full);
        else if (ent.isFile()) {
          const rel = path.relative(repoRoot, full).replace(/\\/g, '/');
          seen++;
          considerFile(full, rel, group);
        }
      }
    }
    visit(dir);
    return seen;
  }

  for (const target of targets) {
    if (target.files) {
      for (const f of target.files) {
        const full = path.join(repoRoot, f);
        if (!fs.existsSync(full)) {
          ledgerErrors.push({ rel: f, reason: 'missing_required_target' });
          continue;
        }
        considerFile(full, f, target.group);
      }
    } else {
      const dir = path.join(repoRoot, target.dir);
      if (!fs.existsSync(dir)) {
        ledgerErrors.push({ rel: target.dir, reason: 'missing_required_target_dir' });
        continue;
      }
      const seen = walkTarget(dir, target.group);
      if (seen === 0) {
        ledgerErrors.push({ rel: target.dir, reason: 'zero_scannable_files_in_target_dir' });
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
    distributionProofOk: !!proof.ok,
    distributionMemberCount: members.size,
    skippedNonMemberFiles: skippedNonMembers,
    exemptions,
    pinSource: resolveLedgerPin(options).source,
  };

  return {
    ok: ledgerErrors.length === 0 && unexpectedHits.length === 0 && scannedFiles > 0,
    scope,
    ledgerHits,
    byCategory,
    ledgerErrors,
    unexpectedHits,
    exemptions,
    pinSource: scope.pinSource,
  };
}

export function runMeshCentralGateFromCli(argv = []) {
  const ignoredCliPinFlags = argv.some((arg) => arg === '--skip-ledger-pin' || String(arg).startsWith('--pinned-paths'));
  const res = runMeshCentralGate();
  return { ...res, ignoredCliPinFlags, pinSource: 'production-pinned' };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = runMeshCentralGateFromCli(process.argv);
  console.log('[gate-meshcentral] scope:', JSON.stringify(res.scope));
  console.log('[gate-meshcentral] ledgerCount:', res.ledgerHits.length, 'byCategory:', JSON.stringify(res.byCategory));
  for (const h of res.ledgerHits) {
    console.log(`  [LEDGER:${h.category}] ${h.rel} sha256=${h.sha256.slice(0, 12)}... markers=${h.markers.join(',')}`);
  }
  console.log('[gate-meshcentral] exemptions:', res.exemptions.length);
  for (const ex of res.exemptions) console.log('  [EXEMPT]', ex.rel, ex.reason);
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
