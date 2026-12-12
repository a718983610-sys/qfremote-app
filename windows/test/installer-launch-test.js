'use strict';
/*
 * 软件内更新静默拉起（installer-launch.js）本地自检（v2.3.0）：
 *  A. 静默参数恰为 ['/S', '/D=<目录>']，/D 在最后、路径不带引号；
 *  B. 当前安装目录 = path.dirname(execPath)；
 *  C. 拉起走注入的 spawn：参数/选项（detached、stdio ignore）原样、
 *     子进程 unref、返回值带回 args 与 installDir；空文件不拉起；
 *  D. 真 spawn 冒烟（非 Windows 沙箱以 /bin/true 冒充安装包，只验拉起
 *     不抛、参数回带——真安装包的静默行为属真机验收项，不在此冒充）；
 *  E. main.js 接线静态断言：require 了共享模块、软更新与强更两个入口
 *     都走 launchDownloadedInstaller、全文件再无 openPath、软更新拉起后
 *     置 'installing' 态并退出交接；
 *  G. F-07 启动超时：spawn/error 都不来时结构化拒绝（code/timeoutMs/
 *     file/installDir）＋尽力 kill，迟到 spawn 忽略；正常 spawn/error
 *     先到则清计时器、不误报超时；
 *  F. 网页下载路径零改动守卫：A1 两段式后目录页在外层安装器
 *     installer-outer.nsi、InstallDirRegKey 内外层各一；关于页/强更页
 *     文案已是「安装更新并重启」、再无「打开安装包」。
 * 结果写 JSON 到 QFTEST_OUT，退出码 0=通过。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { EventEmitter } = require('events');
const { currentInstallDir, buildSilentArgs, launchInstallerSilent, DEFAULT_LAUNCH_TIMEOUT_MS } = require('../installer-launch');

const OUT = process.env.QFTEST_OUT || '/tmp/qfr230/installer-launch-result.json';
const result = { cases: {}, pass: false };
const ok = (name, cond, extra) => { result.cases[name] = Object.assign({ pass: !!cond }, extra || {}); };

function segment(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  if (a < 0) return '';
  const b = endMarker ? src.indexOf(endMarker, a + startMarker.length) : -1;
  return src.slice(a, b > a ? b : undefined);
}

(async () => {
  try {
    const fakeDir = path.join(os.tmpdir(), 'QFRemoteFakeDir');
    const fakeExe = path.join(fakeDir, 'QFRemote.exe');
    const fakeInstaller = path.join(os.tmpdir(), 'QFRemote-Setup-v9.9.9.exe');

    // A
    const args = buildSilentArgs(fakeDir);
    let aExact = false;
    try { assert.deepStrictEqual(args, ['/S', '/D=' + fakeDir]); aExact = true; } catch (e) { /* 记录在下 */ }
    ok('A_args_exact', aExact && args.length === 2 && args[1].startsWith('/D=') && !args[1].includes('"'), { args });

    // B
    ok('B_install_dir_from_execpath', currentInstallDir(fakeExe) === fakeDir, { got: currentInstallDir(fakeExe), want: fakeDir });

    // C
    const calls = [];
    let unrefCalled = false;
    const fakeSpawn = (file, a, opts) => {
      calls.push({ file, args: a, opts });
      const child = new EventEmitter();
      child.unref = () => { unrefCalled = true; };
      process.nextTick(() => child.emit('spawn'));
      return child;
    };
    const r = await launchInstallerSilent(fakeInstaller, { execPath: fakeExe, spawn: fakeSpawn });
    ok('C1_spawn_args', calls.length === 1 && calls[0].file === fakeInstaller &&
      JSON.stringify(calls[0].args) === JSON.stringify(['/S', '/D=' + fakeDir]),
      { call: calls[0] || null });
    ok('C2_spawn_opts_detached', !!calls[0] && calls[0].opts.detached === true && calls[0].opts.stdio === 'ignore' && unrefCalled === true,
      { opts: calls[0] ? calls[0].opts : null, unrefCalled });
    ok('C3_return_shape', !!r && r.installDir === fakeDir && JSON.stringify(r.args) === JSON.stringify(['/S', '/D=' + fakeDir]),
      { returned: r });
    const rNull = await launchInstallerSilent('', { execPath: fakeExe, spawn: fakeSpawn });
    ok('C4_empty_file_no_launch', rNull === null && calls.length === 1);

    const bad = new EventEmitter();
    let badUnref = false;
    bad.unref = () => { badUnref = true; };
    const failing = launchInstallerSilent(fakeInstaller, { execPath: fakeExe, spawn: () => bad });
    process.nextTick(() => bad.emit('error', Object.assign(new Error('missing'), { code: 'ENOENT' })));
    let rejected = false;
    try { await failing; } catch (e) { rejected = e.code === 'ENOENT'; }
    ok('C5_async_failure_not_handoff', rejected && !badUnref);
    let failedReal = false;
    try { await launchInstallerSilent(path.join(fs.mkdtempSync(path.join(os.tmpdir(),'qfr-spawn-')), 'no-such-installer')); }
    catch (e) { failedReal = e.code === 'ENOENT'; }
    ok('C6_real_missing_executable', failedReal);

    // G（F-07 启动超时）
    const delay = (ms) => new Promise((res) => setTimeout(res, ms));
    {
      const hung = new EventEmitter();
      let hungKill = 0; let hungUnref = false;
      hung.kill = () => { hungKill++; };
      hung.unref = () => { hungUnref = true; };
      const t0 = Date.now();
      let timeoutErr = null;
      try {
        await launchInstallerSilent(fakeInstaller, { execPath: fakeExe, spawn: () => hung, timeoutMs: 30 });
      } catch (e) { timeoutErr = e; }
      const elapsed = Date.now() - t0;
      ok('G1_timeout_structured', !!timeoutErr && timeoutErr.code === 'INSTALLER_LAUNCH_TIMEOUT' &&
        timeoutErr.timeoutMs === 30 && timeoutErr.file === fakeInstaller && timeoutErr.installDir === fakeDir &&
        elapsed >= 20 && elapsed < 2000, { err: timeoutErr && { code: timeoutErr.code, timeoutMs: timeoutErr.timeoutMs }, elapsed });
      ok('G2_timeout_kills_child', hungKill === 1, { hungKill });
      hung.emit('spawn');
      hung.emit('error', new Error('late'));
      ok('G3_late_spawn_ignored', !hungUnref && hungKill === 1, { hungUnref, hungKill });
    }
    {
      const quick = new EventEmitter();
      let quickKill = 0;
      quick.kill = () => { quickKill++; };
      quick.unref = () => {};
      const rq = await launchInstallerSilent(fakeInstaller, {
        execPath: fakeExe, timeoutMs: 30,
        spawn: () => { process.nextTick(() => quick.emit('spawn')); return quick; },
      });
      await delay(60);
      ok('G4_spawn_before_timeout_no_kill', !!rq && rq.installDir === fakeDir && quickKill === 0, { quickKill });
    }
    {
      const errChild = new EventEmitter();
      let errKill = 0;
      errChild.kill = () => { errKill++; };
      errChild.unref = () => {};
      let got = null;
      try {
        await launchInstallerSilent(fakeInstaller, {
          execPath: fakeExe, timeoutMs: 30,
          spawn: () => { process.nextTick(() => errChild.emit('error', Object.assign(new Error('nope'), { code: 'EACCES' }))); return errChild; },
        });
      } catch (e) { got = e; }
      await delay(60);
      ok('G5_error_before_timeout_preserved', !!got && got.code === 'EACCES' && errKill === 0, { code: got && got.code, errKill });
    }
    {
      const c = new EventEmitter();
      c.unref = () => {};
      const ri = await launchInstallerSilent(fakeInstaller, {
        execPath: fakeExe, timeoutMs: -1,
        spawn: () => { process.nextTick(() => c.emit('spawn')); return c; },
      });
      ok('G6_default_timeout_and_invalid_fallback', DEFAULT_LAUNCH_TIMEOUT_MS === 30000 && !!ri,
        { DEFAULT_LAUNCH_TIMEOUT_MS });
    }

    // D（仅非 Windows 且 /bin/true 存在时冒烟；参数回带断言与平台无关地校验返回值）
    if (process.platform !== 'win32' && fs.existsSync('/bin/true')) {
      const rd = await launchInstallerSilent('/bin/true', { execPath: fakeExe });
      ok('D_real_spawn_smoke', !!rd && JSON.stringify(rd.args) === JSON.stringify(['/S', '/D=' + fakeDir]), { returned: rd });
    } else {
      ok('D_real_spawn_smoke', true, { skipped: 'platform-or-no-true' });
    }

    // E
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    ok('E1_require_shared', mainSrc.includes("require('./installer-launch')"));
    // F-08（2026-11-14）：main.js 的 IPC 注册已改走 trustedOn 包装器，定位符同步改名；断言本身（下载入口走共享安装器、先置 installing 再退出交接）不变。
    ok('E2_wrapper_uses_silent', segment(mainSrc, 'function launchDownloadedInstaller', "trustedOn('qf-update-open'")
      .includes('launchInstallerSilent') && segment(mainSrc, 'function launchDownloadedInstaller', "trustedOn('qf-update-open'")
      .includes('process.execPath'));
    const softSeg = segment(mainSrc, "trustedOn('qf-update-open'", '// ---------- v1.0.4');
    ok('E3_soft_uses_shared', softSeg.includes('launchDownloadedInstaller(updateState.download.file)'), {});
    ok('E4_soft_installing_then_quit', softSeg.includes("phase: 'installing'") && softSeg.includes('broadcastUpdate()') && (softSeg.includes('quitForInstaller()') || softSeg.includes('app.exit(0)')), {});
    const forceSeg = segment(mainSrc, "trustedOn('qf-force-open'", '// 启动门');
    ok('E5_force_uses_shared', forceSeg.includes('launchDownloadedInstaller(forceState.download.file)'), {});
    ok('E6_force_installing_then_quit', forceSeg.includes("phase: 'installing'") && forceSeg.includes('sendForceState()') && (forceSeg.includes('quitForInstaller()') || forceSeg.includes('app.exit(0)')), {});
    // D-07
    ok('E7_openpath_only_bootlog', (mainSrc.match(/openPath/g) || []).length === 1 && mainSrc.includes('shell.openPath(bootLogPath())'));
    ok('E8_both_entries_only', (mainSrc.match(/launchDownloadedInstaller\(/g) || []).length === 3,
      { count: (mainSrc.match(/launchDownloadedInstaller\(/g) || []).length });

    // F（A1 两段式：目录页在外层，InstallDirRegKey 内外层各一）
    const nsi = fs.readFileSync(path.join(__dirname, '..', 'installer.nsi'), 'utf8');
    const nsiOuter = fs.readFileSync(path.join(__dirname, '..', 'installer-outer.nsi'), 'utf8');
    ok('F1_nsi_directory_page_kept', nsiOuter.includes('MUI_PAGE_DIRECTORY'));
    ok('F2_nsi_regkey_kept', nsi.includes('InstallDirRegKey'));
    const about = fs.readFileSync(path.join(__dirname, '..', 'about.html'), 'utf8');
    const force = fs.readFileSync(path.join(__dirname, '..', 'force-update.html'), 'utf8');
    ok('F3_about_wording', about.includes('安装更新并重启') && about.includes("s.phase === 'installing'") && !about.includes('打开安装包'));
    ok('F4_force_wording', force.includes('安装更新并重启') && force.includes("s.phase === 'installing'") && !force.includes('打开安装包'));
    // R-W6：about 浅色 .btn.danger 文字须为中性墨色（F1 口径），不得用
    // var(--danger) 红字（#DC2626 于 --surface-3 #F0F0F2 仅 4.24:1，
    // 低于正文 4.5:1；墨色 #111113 为 16.57:1）。深色 #F87171 于
    // #1C1C1E 为 6.15:1 已过线，保留。
    const dangerRule = (about.match(/\.btn\.danger\s*\{[^}]*\}/) || [''])[0];
    ok('F6_about_danger_ink', dangerRule.includes('color:var(--text-1)') && !dangerRule.includes('color:var(--danger)'));
    const pkg = fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8');
    ok('F5_packaged_files_include_module', pkg.includes('"installer-launch.js"'));

    result.pass = Object.values(result.cases).every(c => c.pass);
  } catch (e) {
    result.fatal = e.message;
  } finally {
    try { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(result, null, 2)); } catch (e) { /* ignore */ }
    console.log(JSON.stringify({ pass: result.pass, cases: result.cases, fatal: result.fatal || null }));
    process.exit(result.pass ? 0 : 1);
  }
})();
