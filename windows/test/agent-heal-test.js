'use strict';
/*
 * QFCore installer boundary and retained legacy repair helpers.
 * The 3.0 installer now must not invoke the legacy helpers; the legacy
 * scripts and their JS-equivalent fixtures remain covered for rollback.
 * Static checks do not execute the NSIS installer or the PowerShell helper.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const OUT = process.env.QFTEST_OUT || '/tmp/qfr243/agent-heal-result.json';
const result = { cases: {}, pass: false };
const ok = (name, cond, extra) => { result.cases[name] = Object.assign({ pass: !!cond }, extra || {}); };

const NSI = fs.readFileSync(path.join(__dirname, '..', 'installer.nsi'), 'utf8');
// A1（2026-11-13，两段式）：外层 installer-outer.nsi（user 级，只启动＋
// 报错）＋内层 installer.nsi（admin 级，真正释放文件、装服务）。目录页／
// 完成页／OutFile 名／user 级在外层；admin 级／服务安装／注册表写在内层。
const NSI_OUTER = fs.readFileSync(path.join(__dirname, '..', 'installer-outer.nsi'), 'utf8');
const PS1 = fs.readFileSync(path.join(__dirname, '..', 'qf-agent-heal.ps1'), 'utf8');
const TARGET = 'wss://app.qfremote.top:8443/agent.ashx';
const OLD_IP = '54.248.9.192';

function segment(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  if (a < 0) return '';
  const b = src.indexOf(endMarker, a + startMarker.length);
  return b < 0 ? src.slice(a) : src.slice(a, b);
}

try {
  // ---- A. QFCore installer no longer invokes the legacy repair flow ----
  const secMain = segment(NSI, 'Section "QFRemote" SEC_MAIN', 'SectionEnd');
  const secA1 = segment(NSI, 'Section "A1 首装：文件校验与 LEA 服务安装" SEC_A1', 'SectionEnd');
  const nsiCode = NSI.split('\n').filter(line => !/^\s*;/.test(line)).join('\n');
  ok('A-qfcore-no-mesh-side-effects',
    !/QFHealAgentMsh|qf-agent-heal|RestoreMeshAgent|MeshAgent\.msh|\.qfbak/i.test(nsiCode));
  ok('A6-installer-two-stage-levels',
    /^RequestExecutionLevel admin$/m.test(NSI) && !/^RequestExecutionLevel user$/m.test(NSI) &&
    /^RequestExecutionLevel user$/m.test(NSI_OUTER) && !/^RequestExecutionLevel admin$/m.test(NSI_OUTER));
  ok('A10-directory-page-and-regkey-intact',
    NSI_OUTER.includes('MUI_PAGE_DIRECTORY') && NSI.includes('InstallDirRegKey HKCU') &&
    NSI_OUTER.includes('InstallDirRegKey HKCU'));

  // ---- B. qf-agent-heal.ps1 ----
  ok('B1-ps1-target', PS1.includes("'" + TARGET + "'") || PS1.includes(TARGET));
  ok('B2-ps1-qfbak-guard',
    PS1.includes(".qfbak") && PS1.includes("if (-not (Test-Path -LiteralPath $bak))"));
  ok('B3-ps1-only-meshserver-line',
    PS1.includes("(?m)^MeshServer=[^\\r\\n]*") && PS1.includes('MeshServer='));
  ok('B4-ps1-restarts-service',
    PS1.includes("Restart-Service -Name 'Mesh Agent'"));
  ok('B5-ps1-fail-soft',
    PS1.includes("$ErrorActionPreference = 'SilentlyContinue'") &&
    PS1.includes('try {') && PS1.includes('} catch {'));
  ok('B6-ps1-always-exit-0', (PS1.match(/exit 0/g) || []).length >= 3);
  ok('B7-ps1-no-old-ip', !PS1.includes(OLD_IP));
  ok('B8-ps1-logs-result', PS1.includes('qf-agent-heal.log'));

  // ---- C. 改写算法等价夹具 ----
  // 与 PS1 同款规则：行首 MeshServer= 整行替换（不吞行尾回车），无此行追加。
  function healTransform(raw) {
    // 逐行精确比对（与 PS1 的 (?m)^MeshServer=...\\r?$ 等价）
    const lines = raw.split('\n');
    const hasTarget = lines.some((l) => l.replace(/\r$/, '') === 'MeshServer=' + TARGET);
    if (hasTarget) return { changed: false, out: raw };
    if (/^MeshServer=/m.test(raw)) {
      return { changed: true, out: raw.replace(/^MeshServer=[^\r\n]*/m, 'MeshServer=' + TARGET) };
    }
    const nl = raw.includes('\r\n') ? '\r\n' : '\n';
    let out = raw;
    if (out !== '' && !out.endsWith('\n')) out += nl;
    return { changed: true, out: out + 'MeshServer=' + TARGET + nl };
  }

  const stale = 'MeshServer=wss://54.248.9.192:8443/agent.ashx\r\nServerID=01234567-89ab-cdef-0123-456789abcdef\r\nMeshName=DESKTOP-D39ABOL\r\n';
  const r1 = healTransform(stale);
  ok('C1-stale-only-that-line-changes', r1.changed &&
    r1.out === 'MeshServer=' + TARGET + '\r\nServerID=01234567-89ab-cdef-0123-456789abcdef\r\nMeshName=DESKTOP-D39ABOL\r\n');
  const good = 'MeshServer=' + TARGET + '\r\nServerID=01234567-89ab-cdef-0123-456789abcdef\r\n';
  const r2 = healTransform(good);
  ok('C2-already-correct-untouched', !r2.changed && r2.out === good);
  const missing = 'ServerID=01234567-89ab-cdef-0123-456789abcdef\r\nMeshName=DESKTOP-D39ABOL\r\n';
  const r3 = healTransform(missing);
  ok('C3-missing-appended', r3.changed &&
    r3.out === missing + 'MeshServer=' + TARGET + '\r\n');
  const staleLf = 'MeshServer=wss://54.248.9.192:8443/agent.ashx\nServerID=x\n';
  const r4 = healTransform(staleLf);
  ok('C4-lf-endings-preserved', r4.changed && !r4.out.includes('\r') &&
    r4.out === 'MeshServer=' + TARGET + '\nServerID=x\n');
  const r5 = healTransform('');
  ok('C5-empty-file-appended', r5.changed && r5.out === 'MeshServer=' + TARGET + '\n');

  // ---- D. 目标地址唯一来源（2.4.5：NSI 不再自写目标地址，以 PS1 为准） ----
  ok('D1-target-in-ps1-only', PS1.includes(TARGET) && !NSI.includes('MeshServer=' + TARGET));

  ok('E9-strfunc-declared',
    NSI.includes('!include "StrFunc.nsh"') &&
    NSI.includes('${Using:StrFunc} StrLoc') &&
    NSI.includes('${Using:StrFunc} StrStr'));

  // ---- F. 2.4.4 PS1 v2 ----
  ok('F1-ps1-start-line-for-guard',
    PS1.includes("'QFRemote agent heal start'"));
  ok('F2-ps1-result-set-complete',
    ['RESULT: fixed', 'RESULT: already_correct', 'RESULT: service_started',
     'RESULT: service_restarted', 'RESULT: restarted_stale_config',
     'RESULT: service_restart_failed', 'RESULT: msh_write_failed',
     'RESULT: no_agent'].every((s) => PS1.includes(s)));
  ok('F3-ps1-correct-still-handles-service',
    PS1.includes('MeshServer already correct, no file change') &&
    PS1.includes("Start-Service -Name 'Mesh Agent'"));
  ok('F4-ps1-service-retry-once',
    PS1.includes('retrying once after 5s'));
  ok('F5-ps1-locate-fallbacks',
    PS1.includes('ImagePath') && PS1.includes('ProgramData'));
  ok('F6-ps1-stale-config-detection',
    PS1.includes('LastWriteTime') && PS1.includes('StartTime'));

  // ---- G. 2.4.5 ----
  const lockSec = segment(NSI, 'Section "隐私锁组件" SEC_LOCK', 'SectionEnd');
  ok('G1-lock-section-required',
    NSI.includes('Section "隐私锁组件" SEC_LOCK') && lockSec.includes('SectionIn RO'));
  ok('G2-lock-files-shipped',
    ['privacy-lock\\install.ps1', 'privacy-lock\\uninstall.ps1',
     'privacy-lock\\app\\QFLockService.exe', 'privacy-lock\\app\\QFLockUI.exe',
     'privacy-lock\\app\\qf-lockctl.exe', 'privacy-lock\\app\\qf-lockupdater.exe']
      .every((s) => lockSec.includes('File "' + s + '"')) &&
    lockSec.includes('DetailPrint "隐私锁组件 v2.0.3'));
  // A1 两段式：对外安装包名在外层 OutFile，内层 OutFile 是 QFRSetupAdmin.exe；
  // 版本字符串与卸载注册表写仍在内层。
  // G3：版本字符串与卸载注册表写仍在内层，但改走 ${BUILD_VERSION} 统一注入
  //（单一版本源，防手写漂移）。行为已核验（v6 Wine 实装）：makensis 以
  // BUILD_VERSION=3.0.0 编译、外层实出 QFRemote-Setup-v3.0.0.exe；装完
  // 真实注册表 DisplayName="QFRemote 3.0.0"、DisplayVersion="3.0.0"。
  // 另 pin 默认值：未传参时 !define 兜底仍为 3.0.0。
  ok('G3-version-245',
    NSI_OUTER.includes('OutFile "${OUT_DIR}/QFRemote-Setup-v${BUILD_VERSION}.exe"') &&
    NSI.includes('OutFile "${OUT_DIR}/QFRSetupAdmin.exe"') &&
    NSI.includes('VIProductVersion "${BUILD_VERSION}.0"') &&
    !NSI.includes('VIProductVersion "3.0.0.0"') &&
    !NSI_OUTER.includes('VIProductVersion "3.0.0.0"') &&
    NSI.includes('!ifndef BUILD_VERSION') &&
    NSI.includes('!define BUILD_VERSION "3.0.0"') &&
    NSI.includes('"DisplayVersion" "${BUILD_VERSION}"') &&
    NSI.includes('"DisplayName" "QFRemote ${BUILD_VERSION}"'));
  // A1：app.7z 改由 SEC_A1 校验通过后删（校验失败要从它重放），SEC_MAIN
  // 内解压失败仍是 IfErrors 紧跟、Abort 收尾。注意 SEC_MAIN 开头的 A1
  // 备份块也有一个 IfErrors 0 +2（读旧版本号），故从解压处起找后续那处。
  // 解压失败分支现为 Call A1RestoreOldLea + Abort 两条，故 IfErrors 0 +3
  // （+2 会只跳过 Call、Abort 无条件执行，2026-12-12 NSIS CI 实打抓出）。
  const extIdx = secMain.indexOf('Nsis7z::Extract');
  const errIdx = secMain.indexOf('IfErrors 0 +3', extIdx);
  ok('G4-iferrors-right-after-extract',
    extIdx >= 0 && errIdx > extIdx &&
    secMain.indexOf('Abort "解压失败，请重新运行安装包。"', errIdx) > errIdx &&
    secA1.includes('Delete "$PLUGINSDIR\\app.7z"'));
  ok('G5-wait-old-process-before-extract',
    secMain.includes('waitOldProc:') &&
    secMain.includes('tasklist /FI "IMAGENAME eq QFRemote.exe"') &&
    secMain.indexOf('waitOldProcDone:') < secMain.indexOf('Nsis7z::Extract'));
  // G6（2026-11-15，陈旧断言修复）：installer.nsi:43 现行文案为“卸载将彻底清除
  // 本机上的 QFRemote，包括登录信息、设置、服务、全部数据与残留文件。同时注销
  // 本设备在服务端的登记与绑定（付费密钥不受影响）。”——语义覆盖且强于旧断言
  // 的字面短语“将同时清除本机保存的登录信息与设置”。断言改为语义要点全在，
  // 且限定在 MUI_UNCONFIRMPAGE_TEXT_TOP 这一行内（避免全文件 includes 误命中）。
  const unconfirmLine = (NSI.match(/!define MUI_UNCONFIRMPAGE_TEXT_TOP[^\n]*/) || [''])[0];
  ok('G6-uninstall-warns-login-data',
    unconfirmLine.includes('登录信息') && unconfirmLine.includes('设置') &&
    unconfirmLine.includes('服务') && unconfirmLine.includes('全部数据与残留文件') &&
    unconfirmLine.includes('注销本设备在服务端的登记与绑定') &&
    unconfirmLine.includes('付费密钥不受影响'));
  ok('G7-ps1-detect-mode',
    PS1.includes('param(') && PS1.includes('$Mode') &&
    PS1.includes("if ($Mode -eq 'Detect')") &&
    PS1.includes('DETECT: ') &&
    PS1.includes('Get-CimInstance Win32_Service') &&
    PS1.includes('StartPending') && PS1.includes('StopPending') &&
    PS1.includes('msh_write_failed') &&
    PS1.includes('PS1: '));
  // 保留的 JS 与 PS1 分类码一致（QFCore 安装器不再使用这些分类）。
  const healJs = fs.readFileSync(path.join(__dirname, '..', 'agent-heal.js'), 'utf8');
  const codes = ['local-ok', 'service-missing', 'service-pending', 'msh-missing',
    'msh-wrong-target', 'stale-config', 'service-stopped'];
  ok('G8-code-table-consistent',
    codes.every((c) => healJs.includes("'" + c + "'") && PS1.includes("'" + c + "'")));
  // W-09②/观察项②：Detect 判定优先级统一为服务缺失优先——PS1
  // Detect-Code 内 service-missing 的 return 先于 msh-missing 的 return
  // 出现；JS localCode 同顺序（M8 双缺失用例见 agent-heal-startup-test.js）。
  const detectFn = segment(PS1, 'function Detect-Code {', '$detectCode = Detect-Code');
  ok('G11-detect-order-service-first',
    detectFn.includes("return 'service-missing'") &&
    detectFn.includes("return 'msh-missing'") &&
    detectFn.indexOf("return 'service-missing'") < detectFn.indexOf("return 'msh-missing'"));
  // W-06：pending 强制重启失败分支（$okPending 为假）必有一行
  // RESULT: service_restart_failed，不再只写 done 即 exit 0。
  const pendingBlk = segment(PS1, 'service still pending after wait, forcing restart', "Write-HealLog 'QFRemote agent heal done'");
  ok('G12-pending-fail-has-result',
    pendingBlk.includes('$okPending = Restart-AgentServiceOnce') &&
    pendingBlk.includes('RESULT: service_restart_failed'));
  // G9（2026-11-15，陈旧断言修复）：segment() 用 indexOf('Section "Uninstall"')
  // 会先命中 installer.nsi:341 的注释行（"; Section \"Uninstall\" 绝不在此跑…"），
  // 截到 :385 的 SectionEnd，该段内无 sc 命令故误报。真实 Uninstall 段在 :614-730，
  // 行首即 Section "Uninstall"（全文件仅一处行首命中）。改用行首锚定起截。
  const uninst = segment(NSI, '\nSection "Uninstall"', 'SectionEnd');
  ok('G9-uninstall-stops-helper-services',
    uninst.includes("sc stop QFLockSvc") && uninst.includes("sc delete QFLockSvc") &&
    uninst.includes("sc stop QFSysHelper") && uninst.includes("sc delete QFSysHelper"));
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const buildFiles = (pkg.build && pkg.build.files) || [];
  ok('G10-helper-and-heal-packaged',
    ['qf-agent-heal.ps1', 'sys-helper.js', 'install-system-services.ps1',
     'syshelper/QFSysHelper.exe', 'syshelper/whitelist.json']
      .every((f) => buildFiles.includes(f)) && pkg.version === '3.0.0');

  // ---- H. F1/F2（深查发现）：asar 解包＋unverified 文案 ----
  const heal = require('../agent-heal');
  const asarUnpack = (pkg.build && pkg.build.asarUnpack) || [];
  ok('H1-asar-unpack-native-files',
    ['syshelper/QFSysHelper.exe', 'install-system-services.ps1', 'qf-agent-heal.ps1']
      .every((f) => asarUnpack.includes(f)));
  ok('H2-unverified-service-missing-text',
    heal.healOutcomeMessage('unverified', 'service-missing').includes('服务器那边显示这台设备在线')
    && !heal.healOutcomeMessage('unverified', 'service-missing').includes('还没看到'));
  ok('H3-unverified-other-text-unchanged',
    heal.healOutcomeMessage('unverified').includes('还没看到这台设备在线')
    && heal.healOutcomeMessage('unverified', 'server-unconfirmed').includes('还没看到这台设备在线'));
  ok('H4-unpacked-path-transform',
    heal.unpackedAppPath('/x/resources/app.asar/qf-agent-heal.ps1') === '/x/resources/app.asar.unpacked/qf-agent-heal.ps1'
    && heal.unpackedAppPath('/x/resources/app.asar.unpacked/qf-agent-heal.ps1') === '/x/resources/app.asar.unpacked/qf-agent-heal.ps1'
    && heal.unpackedAppPath('/x/other/qf-agent-heal.ps1') === '/x/other/qf-agent-heal.ps1');
  {
    const hbase = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-asar-'));
    const resDir = path.join(hbase, 'resources');
    const asarDir = path.join(resDir, 'app.asar');
    fs.mkdirSync(asarDir, { recursive: true });
    fs.mkdirSync(path.join(resDir, 'app.asar.unpacked'), { recursive: true });
    fs.writeFileSync(path.join(asarDir, 'qf-agent-heal.ps1'), 'asar-copy\n');
    fs.writeFileSync(path.join(resDir, 'app.asar.unpacked', 'qf-agent-heal.ps1'), 'unpacked-copy\n');
    ok('H5-resolve-prefers-unpacked',
      heal.resolveHealScriptPath({ resourcesPath: resDir, dirname: asarDir, tempDir: hbase }) ===
      path.join(resDir, 'app.asar.unpacked', 'qf-agent-heal.ps1'));
    fs.unlinkSync(path.join(resDir, 'app.asar.unpacked', 'qf-agent-heal.ps1'));
    ok('H6-resolve-falls-back-to-asar',
      heal.resolveHealScriptPath({ resourcesPath: resDir, dirname: asarDir, tempDir: hbase }) ===
      path.join(asarDir, 'qf-agent-heal.ps1'));
    const tmpOnly = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-temp-'));
    fs.writeFileSync(path.join(tmpOnly, 'qf-agent-heal.ps1'), 'temp-copy\n');
    ok('H7-resolve-temp-last-resort',
      heal.resolveHealScriptPath({ resourcesPath: resDir, dirname: asarDir, tempDir: tmpOnly }) ===
      path.join(asarDir, 'qf-agent-heal.ps1'));
    fs.unlinkSync(path.join(asarDir, 'qf-agent-heal.ps1'));
    ok('H8-resolve-temp-when-no-app-copy',
      heal.resolveHealScriptPath({ resourcesPath: resDir, dirname: asarDir, tempDir: tmpOnly }) ===
      path.join(tmpOnly, 'qf-agent-heal.ps1'));
  }

  result.pass = Object.values(result.cases).every((c) => c.pass);
} catch (e) {
  result.error = String(e && e.stack || e);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
if (!result.pass) {
  console.error(JSON.stringify(result, null, 2));
  process.exit(1);
}
console.log('agent-heal-test: all ' + Object.keys(result.cases).length + ' cases pass');
