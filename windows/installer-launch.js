'use strict';
/*
 * QFRemote 软件内更新：安装包拉起（v2.3.0，站长 2026-10-25 10:16 口径）
 * ================================================================
 * 口径钉死，只管「软件内更新」这一条路：
 *   - 只有从网页下载的安装包，双击安装时才走安装向导、可选安装目录
 *     （installer.nsi 的目录页与 InstallDirRegKey 回填就是为那条路留的，
 *     本模块不碰它）；
 *   - 软件内更新一律自动安装：下载并核对通过后，用 NSIS 静默参数拉起
 *     安装包，装回软件当前所在的文件夹——不弹向导、不出现目录页、
 *     用户改不了、也不会装到别处。
 *
 * 静默参数（NSIS 官方口径，见 Docs/Chapter3.html「Command Line Usage」）：
 *   /S     静默运行：不显示任何向导页面；
 *   /D=xx  指定默认安装目录；必须是命令行最后一个参数，且路径不加引号
 *          （用 spawn 数组传参天然满足：参数逐个传递、没有 shell 拼串）。
 * 「当前文件夹」= 正在运行的本应用所在目录 path.dirname(process.execPath)：
 * 已安装的应用就装在那里，静默装回原地即原地升级。另外 installer.nsi 里
 * InstallDirRegKey 还会把上次安装位置回填为默认目录，作双保险（网页下载
 * 路径也受益），两处口径一致、不冲突。
 *
 * 本模块刻意不依赖 Electron，方便单测直接注入假 spawn 验证拉起参数。
 *
 * F-07 启动超时：spawn 的 'spawn'／'error' 都不来（杀软扫描、系统加载
 * 卡住等）时 Promise 绝不能悬死——调用方靠它置 installing 并退出交接，
 * 悬死即更新入口永久 pending、用户无法重试。超时（默认 30 秒，spawn
 * 确认本应近乎即时；UAC 在外层安装器内部，不在此计时内）以结构化
 * 错误拒绝：err.code='INSTALLER_LAUNCH_TIMEOUT'，并带 timeoutMs／
 * file／installDir 供日志与单测断言；同时尽力 kill 子进程，避免迟到
 * 的安装器与用户重试的第二次拉起并发。超时后迟到的 spawn／error
 * 一律忽略（settle-once），error 监听保留防迟到错误崩父进程。
 */
const path = require('path');
const childProcess = require('child_process');

const DEFAULT_LAUNCH_TIMEOUT_MS = 30000;

// 当前安装目录：已安装的应用，其主程序所在目录就是它装着的文件夹。
function currentInstallDir(execPath) {
  return path.dirname(execPath || process.execPath);
}

// NSIS 静默拉起参数：恰为 ['/S', '/D=<目录>']，/D 必须在最后、路径不加引号。
function buildSilentArgs(installDir) {
  return ['/S', '/D=' + installDir];
}

// 以静默方式拉起安装包（detached：安装程序独立于本应用存活，本应用随后
// 退出交接、放开对自身文件的占用，静默安装才能顺利替换）。
// opts 可注入 { execPath, installDir, spawn, timeoutMs }（单测用；
// timeoutMs 非正数／非有限值时回退默认超时）。
// Promise resolves only when the OS confirms the child started, not when setup finishes.
// Neither 'spawn' nor 'error' within timeoutMs -> structured timeout rejection (F-07).
function launchInstallerSilent(file, opts) {
  if (!file) return Promise.resolve(null);
  const o = opts || {};
  const installDir = o.installDir || currentInstallDir(o.execPath);
  const args = buildSilentArgs(installDir);
  const timeoutMs = (typeof o.timeoutMs === 'number' && Number.isFinite(o.timeoutMs) && o.timeoutMs > 0)
    ? o.timeoutMs : DEFAULT_LAUNCH_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const child = (o.spawn || childProcess.spawn)(file, args, { detached: true, stdio: 'ignore' });
    if (!child || typeof child.once !== 'function') {
      reject(new Error('安装程序未启动。'));
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      // Best effort: a late-starting installer must not race a user retry.
      try { if (typeof child.kill === 'function') child.kill(); } catch (e) { /* ignore */ }
      const err = new Error('安装程序启动超时（' + timeoutMs + 'ms 内未确认启动）。');
      err.code = 'INSTALLER_LAUNCH_TIMEOUT';
      err.timeoutMs = timeoutMs;
      err.file = file;
      err.installDir = installDir;
      reject(err);
    }, timeoutMs);
    // Keep an error listener after startup too: later errors must not crash the parent.
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once('spawn', () => {
      if (settled) return; // late spawn after timeout: already rejected + kill attempted
      settled = true;
      clearTimeout(timer);
      child.unref();
      resolve({ file, args, installDir });
    });
  });
}

module.exports = { currentInstallDir, buildSilentArgs, launchInstallerSilent, DEFAULT_LAUNCH_TIMEOUT_MS };
