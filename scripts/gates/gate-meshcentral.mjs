import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, walkFiles } from './_common.mjs';

/**
 * 门禁 1：旧内核（MeshCentral / MeshAgent 等）残留扫描
 * 严格区分：
 *   A. 3.0 实际分发面（官网、Web 分发目录、3.0 独立服务端、Windows 3.0 渲染层、Android 3.0 分发代码、Apple 端）
 *   B. 仓库内尚未下线的 2.x 历史文件 / 预编译 PE（单独统计报告，绝不拿全仓命中冒充分发包命中）
 */
const LEGACY_MARKERS = [
  'meshcentral', 'meshagent', 'meshcore', 'meshcmd',
  'meshserver', 'meshrelay', 'meshctrl', 'amtmanager',
  'control.ashx', 'meshservice', 'meshcommander',
];
const MARKER_RE = new RegExp(LEGACY_MARKERS.join('|'), 'gi');

// 3.0 分发面扫描范围（仅用户侧实际分发文件，排除测试与文档）
const DIST_TARGETS = [
  { group: 'website', dir: 'website/official' },
  { group: 'server-3.0', dir: 'server/product-session' },
  { group: 'webapp', dir: 'server/webapp' },
  { group: 'android-src', dir: 'android-app/lib' },
  { group: 'android-native', dir: 'android-app/android/app/src' },
  { group: 'apple', dir: 'apple-app' },
  { group: 'windows-3.0-renderer', files: ['windows/product-desktop.js', 'windows/product-desktop.html', 'windows/product-desktop.css'] },
];

// 已核查且明确记录原因的“当前分支无法原地改写”的注释/2.x 兼容文件白名单
// 任何未在此表中的新命中都会导致门禁直接红灯退出（exit 1）
const KNOWN_UNREMOVABLE_DIST_NOTES = new Map([
  ['server/webapp/app-44c6118d.js', '仅 3 处 JS 注释（L1412/L1456/L3618），文件名含内容 SHA-256 哈希且被 HTML/清单/打包校验锁定，原地改动会破坏 build-readonly-web-zip.py 哈希校验。'],
  ['server/webapp/qf-runtime-89e9c2c8.js', '仅 2 处 JS 注释（L878/L1500），文件名含内容 SHA-256 哈希且被 HTML/打包校验锁定，原地改动会破坏哈希校验。'],
  ['server/webapp/qf-schema-02173329.js', '仅 2 处 JS 注释（L135/L214），文件名含内容 SHA-256 哈希且被 HTML/打包校验锁定，原地改动会破坏哈希校验。'],
  ['android-app/lib/app/session/session_coordinator.dart', '2.x 旧会话源码，3.0 Android 组装脚本 stage-android-product.sh 已排除，不进 3.0 APK。'],
  ['android-app/lib/core/login_bridge.dart', '2.x 旧登录桥接源码，3.0 Android 组装脚本 stage-android-product.sh 已排除，不进 3.0 APK。'],
  ['android-app/lib/core/session_perf.dart', '2.x 旧性能埋点源码，3.0 Android 组装脚本 stage-android-product.sh 已排除，不进 3.0 APK。'],
  ['android-app/lib/data/session/session_recording.dart', '2.x 旧录制源码，3.0 Android 组装脚本 stage-android-product.sh 已排除，不进 3.0 APK。'],
]);

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'test', 'tests', 'dist', 'build', 'fixtures', 'docs', '__tests__']);
const IGNORE_FILE_RE = /(\.test\.|\.spec\.|test[-_]|[-_]test\.|\.md$|\.txt$)/i;

const unexpectedHits = [];
const knownNotes = [];
let scannedFiles = 0;

function scanFile(full, rel) {
  scannedFiles++;
  const buf = fs.readFileSync(full);
  const str = buf.toString('latin1');
  const found = new Set();
  let m;
  MARKER_RE.lastIndex = 0;
  while ((m = MARKER_RE.exec(str)) !== null) found.add(m[0].toLowerCase());
  if (found.size === 0) return;
  const entry = { rel, bytes: buf.length, markers: [...found].sort() };
  if (KNOWN_UNREMOVABLE_DIST_NOTES.has(rel)) {
    knownNotes.push({ ...entry, reason: KNOWN_UNREMOVABLE_DIST_NOTES.get(rel) });
  } else {
    unexpectedHits.push(entry);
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

// 单独盘点 Windows 预编译伴随 PE（不与 3.0 分发包混为一谈，明确标注状态）
const WIN_COMPANIONS = [
  'windows/lea/QFRLEA.exe',
  'windows/privacy-lock/app/QFLockService.exe',
  'windows/privacy-lock/app/qf-lockctl.exe',
];
const companionReport = [];
for (const rel of WIN_COMPANIONS) {
  const full = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(full)) continue;
  const buf = fs.readFileSync(full);
  const str = buf.toString('latin1');
  const found = new Set();
  let m;
  MARKER_RE.lastIndex = 0;
  while ((m = MARKER_RE.exec(str)) !== null) found.add(m[0].toLowerCase());
  companionReport.push({ rel, bytes: buf.length, markers: [...found].sort() });
}

console.log('[gate-meshcentral] scanned 3.0 distribution surface files:', scannedFiles);
console.log('[gate-meshcentral] unexpected legacy hits:', unexpectedHits.length);
console.log('[gate-meshcentral] documented comment-only/excluded items:', knownNotes.length);
for (const n of knownNotes) {
  console.log('  [DOCUMENTED]', n.rel, 'markers=' + n.markers.join(','), '—', n.reason);
}
console.log('[gate-meshcentral] windows prebuilt companion PE audit (separate from 3.0 web/android/apple):');
for (const c of companionReport) {
  console.log('  [WIN-PE]', c.rel, '(' + c.bytes + ' B) markers=' + (c.markers.join(',') || 'none'));
}

if (unexpectedHits.length > 0) {
  console.error('[gate-meshcentral] FAIL: unexpected legacy kernel markers in distribution surface:');
  for (const h of unexpectedHits) {
    console.error('  -', h.rel, 'markers=' + h.markers.join(','));
  }
  process.exit(1);
}
console.log('[gate-meshcentral] PASS');
