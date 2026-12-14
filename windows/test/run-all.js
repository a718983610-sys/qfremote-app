'use strict';
/*
 * QFRemote Windows 运行端 — 统一跑测脚本（3.0.0，L3）
 * ================================================================
 * 用法：node test/run-all.js（或 npm test）
 * 顺序跑 windows/test 下全部 *-test.js、*.test.js 及对应 .cjs 套件，
 * 每个子进程单独跑、
 * 开发模式可跳过缺前置的套件；--release 要求套件齐全、全部通过、无 SKIP。
 * SKIP：需 Electron 的测试（watchdog-test、autologin-page-test）在
 * 沙箱（无 electron 模块）下跳过，记 SKIP 不记 FAIL——它们在 L7 的
 * Wine/真机窗口跑。logout-test 旧 console-skin/custom.js 缺口已于
 * 2026-12-13 关闭（改指仓内正本 server/meshcentral/public/scripts/
 * custom.js），照常全跑，不再 SKIP。
 * 各测试自带 QFTEST_OUT 默认路径，顺序跑不冲突。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const ELECTRON_TESTS = new Set(['watchdog-test.js', 'autologin-page-test.js']);
const SKIP_WITH_REASON = {};
// 慢测试单独放宽超时：release-gate-test.js（L2 的 RC-06 发版门回归，
// 含多次 makensis 编译＋全量 gate，需数分钟；默认 120 秒会被杀成 exit=null）。
const SLOW_TIMEOUT_MS = { 'release-gate-test.js': 600000 };
// release-gate 需同候选收据、真实产物、makensis 和 7z；缺任一记
// SKIP 并注明；发布模式因此返回非零。
const strict = process.argv.includes('--release');
if (process.argv.slice(2).some(x => x !== '--release')) throw Error('unknown runner option');
const root = path.resolve(DIR, '..', '..');
function releaseGateMissing() {
  const miss = [];
  try { require('./candidate-inputs').inputs(root); } catch (e) { miss.push(e.message); }
  for (const [tool, args] of [['makensis',['-VERSION']], ['7z',['i']]]) {
    if (spawnSync(tool, args, { encoding: 'utf8',timeout:10000 }).status !== 0) miss.push(tool);
  }
  return miss;
}

let electronAvailable = false;
let electronBin = null;
try {
  // require('electron') 在纯 node 下返回二进制路径字符串；--ignore-scripts
  // 安装时二进制未下载，路径指向不存在的文件——只 resolve 成功不算可用。
  const p = require('electron');
  if (typeof p === 'string' && fs.existsSync(p)) { electronAvailable = true; electronBin = p; }
} catch (e) { electronAvailable = false; }

const files = fs.readdirSync(DIR, { withFileTypes: true })
  .filter((entry) => entry.isFile() && /(?:-test|\.test)\.(?:js|cjs)$/.test(entry.name))
  .map((entry) => entry.name)
  .sort();

const rows = [];
let pass = 0, fail = 0, skip = 0;
if (strict) {
  for (const name of [...ELECTRON_TESTS, 'release-gate-test.js']) {
    if (!files.includes(name)) { rows.push({file:name,status:'FAIL',note:'required suite absent'}); fail++; }
  }
}
for (const file of files) {
  if (ELECTRON_TESTS.has(file) && !electronAvailable) {
    rows.push({ file, status: 'SKIP', note: '需 Electron（沙箱无 electron 模块，L7 Wine/真机窗口跑）' });
    skip++;
    continue;
  }
  if (file === 'release-gate-test.js') {
    const miss = releaseGateMissing();
    if (miss.length) {
      rows.push({ file, status: 'SKIP', note: '缺发版机前置（' + miss.join('/') + '），产物在位时全跑' });
      skip++;
      continue;
    }
  }
  if (SKIP_WITH_REASON[file]) {
    rows.push({ file, status: 'SKIP', note: SKIP_WITH_REASON[file] });
    skip++;
    continue;
  }
  // Electron 测试必须用 electron 二进制跑（node 下 require('electron')
  // 只是路径字符串，app 为 undefined 必崩）；其余用 node。
  const runner = ELECTRON_TESTS.has(file) ? electronBin : process.execPath;
  const r = spawnSync(runner, [path.join(DIR, file)], { encoding: 'utf8', timeout: SLOW_TIMEOUT_MS[file] || 120000 });
  const out = ((r.stdout || '') + (r.stderr || '')).trim().split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300);
  if (r.status === 0) { pass++; rows.push({ file, status: 'PASS', note: '' }); }
  else { fail++; rows.push({ file, status: 'FAIL', note: 'exit=' + r.status + ' ' + out }); }
}

console.log('windows tests: PASS=' + pass + ' FAIL=' + fail + ' SKIP=' + skip);
for (const row of rows) console.log('  ' + row.status + ' ' + row.file + (row.note ? ' — ' + row.note : ''));
const ok = fail === 0 && (!strict || (files.length > 0 && skip === 0));
const result = { mode:strict?'release':'developer', pass, fail, skip, ok, suites:rows };
if (process.env.QFR_WINDOWS_TEST_REPORT) fs.writeFileSync(process.env.QFR_WINDOWS_TEST_REPORT, JSON.stringify(result,null,2)+'\n');
process.exit(ok ? 0 : 1);
