const { app, powerMonitor, BaseWindow, BrowserWindow, WebContentsView, webContents, session, ipcMain, screen, clipboard, shell, safeStorage, dialog, Menu, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const http = require('http');
const svcUrlsMod = require('./svc-urls');
const baseUrls = require('./base-urls');
const viewsMod = require('./views');
const { createWatchdog, SESSION_DETECT_JS } = require('./watchdog');
const sessionStateMod = require('./session-state'); // 顶栏状态真值判定（假已连修复）
const updater = require('./update');
const agentHeal = require('./agent-heal');
const sysHelper = require('./sys-helper');
const installerLaunch = require('./installer-launch');
const lockBridgeMod = require('./lock');
const credsMod = require('./creds');
const autologinMod = require('./autologin');
const deviceKeyMod = require('./device-key');
const licenseMod = require('./license');
const deviceCodeMod = require('./device-code');
const devicesMod = require('./devices');
const clientVersion = require('./client-version');
const extRetryMod = require('./ext-retry');
const ipcTrust = require('./ipc-trust'); // F-08：IPC sender 来源统一校验
const viewRegistryMod = require('./view-registry'); // S-001：视图统一登记与释放
const permissionPolicy = require('./permission-policy'); // S-003：权限 deny-by-default
const sysPrograms = require('./sys-programs'); // D-09：系统程序一律绝对路径
const crashHandler = require('./crash-handler'); // D-06：崩溃处理（OBS 全套）
const leaStatus = require('./lea-status'); // S-021：LEA 本机状态查询解析层
const leaLoginRetry = require('./lea-login-retry'); // V2a 登录通知自动重试（GPT 2026-11-18 定夺问题 2）
const settingsStore = require('./settings-store'); // D-10：设置分层＋冲突可见＋快照回滚
const themeCatalog = require('./theme-catalog'); // 主题目录（与服务端 /theme/api/list 同 id）
const startupStages = require('./startup-stages'); // D-08：分阶段初始化
const trayManager = require('./tray-manager'); // D-07：托盘专项
const reconnectTicketMod = require('./reconnect-ticket'); // RC-04 票据恢复层（L1 票据规范 v1）
const qfProtocolMod = require('./qf-protocol'); // RC-03/07/08/09/10 画面与传输协议客户端（QF-VIDEO/RELAY/STREAM/QUALITY/REC-1 规范 v1）
const sessionWiringMod = require('./session-wiring'); // 会话层接线：中继选路/画质探针测量/录像埋点（2026-12-13 补做⑧）
let BUILD_INFO = { buildDate: '' };
try { BUILD_INFO = require('./build-info.json'); } catch (e) { /* 开发环境缺失时用空值，关于面板显示 — */ }

// ---------- TEST 隔离（A16-S2，GPT 2026-11-18 定夺 §1） ----------
// 身份唯一源是构建期常量 test-policy.BUILD_FLAVOR（build-flavor.js，
// 由打包脚本在 staging 时写入）；任何环境变量都不能改变 TEST 身份。
// IS_TEST 为真时：全部本地状态走 TEST 独立目录、全部生产组件入口拒绝，
// 校验失败即拒绝进入登录流程、绝不降级为生产模式。
const testPolicy = require('./test-policy');
const IS_TEST = testPolicy.isTestBuild();
// TEST 启动校验结果（true 仅当 validateTestEnvironment 全过）；
// notifyLeaLogin 在 TEST 下须此标志为真才执行。
let testIsolationValidated = false;

// ---------- 启动日志 bootLog（W-08，2.4.5；r10 fallback） ----------
// 启动全程留痕：%TEMP%\qfremote-boot.log，本地时间戳＋节点＋分类码，
// 只写时间戳与节点，绝不写账号、密码、令牌、cookie。写盘失败静默，
// 绝不因日志影响启动。诊断信息里会给出本文件路径。
// r10（2026-11-12，触发器证据缺口 1）：%TEMP% 在管理员控制台会话下
// 解析为 per-session 目录（Temp\1），验证者曾在 Temp\ 顶层查无此行而
// 误判“日志缺失”——行一直在，只是目录多了一层。主路径行为不变；主路
// 径追加失败时改写到 userData\logs\qfremote-boot.log（会话无关、恒可
// 写），并记一行 bootlog-fallback 标明主路径失败；bootLogPath() 返回
// 最近一次写成功的实际路径。启动时另记 bootlog.path 一行（见
// whenReady.begin 之后），把解析后的实际主路径打出来，验证者按行取
// 路径、不再猜目录。路径行含本机 profile 路径是必要的（那就是文件位置）。
let bootLogLastPath = '';
let bootLogFallbackNoted = false;
function bootLog(tag, detail) {
  try {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const ts = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    const line = ts + ' ' + tag + (detail ? ' ' + String(detail).replace(/[\r\n]+/g, ' ') : '') + '\n';
    try {
      const primary = path.join(os.tmpdir(), testPolicy.bootLogFileName());
      fs.appendFileSync(primary, line);
      bootLogLastPath = primary;
      return;
    } catch (e1) { /* fall through to fallback */ }
    try {
      const dir = path.join(app.getPath('userData'), 'logs');
      try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
      const fb = path.join(dir, testPolicy.bootLogFileName());
      if (!bootLogFallbackNoted) {
        try { fs.appendFileSync(fb, ts + ' bootlog-fallback primary-tmpdir-unwritable\n'); } catch (e) { /* ignore */ }
        bootLogFallbackNoted = true;
      }
      fs.appendFileSync(fb, line);
      bootLogLastPath = fb;
    } catch (e2) { /* ignore */ }
  } catch (e) { /* ignore */ }
}
function bootLogPath() { try { if (bootLogLastPath) return bootLogLastPath; return path.join(os.tmpdir(), testPolicy.bootLogFileName()); } catch (e) { return ''; } }

// ---------- 全局异常处理（W-16，2.4.5） ----------
// 主进程任意未捕获异常/未处理拒绝：记 bootLog、弹原生人话提示、干净退出，
// 绝不静默常驻成僵尸进程。dialog 在 app 未就绪时可能失败，包 try/catch。
process.on('uncaughtException', (e) => {
  try { bootLog('uncaughtException', e && e.stack || String(e)); } catch (err) { /* ignore */ }
  // D-06：未捕获异常先落一份崩溃报告（150KB 上限，见 crash-handler.js），
  // 再弹提示退出；app.exit 不触发 before-quit，哨兵残留，下次启动进二选一。
  try { crashHandler.writeCrashReport(app.getPath('userData'), { version: app.getVersion(), kind: 'uncaughtException', module: 'main', stack: e && e.stack || String(e) }); } catch (err) { /* ignore */ }
  try {
    if (app.isReady()) dialog.showMessageBoxSync({ type: 'error', title: 'QFRemote', message: 'QFRemote 遇到未处理错误，请重启软件。如果反复出现，请联系客服。', buttons: ['确定'], defaultId: 0, noLink: true });
  } catch (err) { /* ignore */ }
  try { app.exit(1); } catch (err) { /* ignore */ }
});
process.on('unhandledRejection', (reason) => {
  try { bootLog('unhandledRejection', reason && reason.stack || String(reason)); } catch (err) { /* ignore */ }
  try { crashHandler.writeCrashReport(app.getPath('userData'), { version: app.getVersion(), kind: 'unhandledRejection', module: 'main', stack: reason && reason.stack || String(reason) }); } catch (err) { /* ignore */ }
  try {
    if (app.isReady()) dialog.showMessageBoxSync({ type: 'error', title: 'QFRemote', message: 'QFRemote 遇到未处理错误，请重启软件。如果反复出现，请联系客服。', buttons: ['确定'], defaultId: 0, noLink: true });
  } catch (err) { /* ignore */ }
  try { app.exit(1); } catch (err) { /* ignore */ }
});

// 隔离包：配置缺失、为空或不合法就停，不回落正式站。证书错误仍一律拒绝。
const isoBoot = baseUrls.evaluateStartup(baseUrls.READ_FILE);
const useIso = isoBoot.packageKind === 'isolation' && isoBoot.ok === true;
const isolationBootStop = isoBoot.stop ? isoBoot : null;
if (isolationBootStop) {
  const reasonText = {
    'missing-config': '隔离配置缺失',
    'empty-config': '隔离配置为空',
    'invalid-config': '隔离配置不合法',
    'login-proof-unavailable': '隔离登录证明未接通'
  }[isoBoot.reason] || '隔离配置不可用';
  try { bootLog('isolation-startup.stop', isoBoot.reason || ''); } catch (e) { /* ignore */ }
  try {
    dialog.showMessageBoxSync({
      type: 'error', title: 'QFRemote',
      message: reasonText + '，已停止启动。',
      detail: '不会连接正式站，也不会跳过登录证明。',
      buttons: ['确定'], defaultId: 0, noLink: true
    });
  } catch (e) { /* ignore */ }
  try { app.exit(1); } catch (e) { /* ignore */ }
}

// 2.4.2 紧急修复：服务器换 IP 后，写死旧 IP 的直连源全灭（旧 IP 已被
// 云厂商收回）。控制台与好友/聊天一律改走正式域名 app.qfremote.top 的
// 同名聚合路径（nginx 按路径反代引擎/好友服务），不再写死任何 IP。
const CONSOLE_URL = 'https://app.qfremote.top/';
// 好友页/聊天页（独立小服务 qfremote-friends）：经域名聚合路径 /friends、
// /chat 到达（与网页版同一入口）。免登口径（2.3.0 H 线纠正）：此前「免密
// 直达不成立」的真因是控制台会话绑了登录 IP、服务端校验时没把会话自带
// IP 带上（详见服务端好友 server.js 的 sessionIpFromCookie 注释）；服务
// 端已修复，壳内凭控制台会话直达成立。product.json 的 friendsUrl 只作备选。
const FRIENDS_URL = 'https://app.qfremote.top/friends';
const CHAT_URL = 'https://app.qfremote.top/chat';
// 壳内会话深链基址：与网页版同一规范源（SPA 的 QF_CANON_ORIGIN 同值）——
// 域名根路径是网页控制台，会话深链（?node=&viewmode=）只在引擎规范源
// /console-engine/ 下成立，故会话视图单独用这一基址拼深链（devices.js）。
// 2026-12-13 补做⑧：拨号基址改走 qf-relay 选路（session-wiring.js
// resolveSessionBase，宣告列表默认 tier-1 即本源 /console-engine/）；
// 本常量只保留作规范源参照与选路结果比对，不再作硬编码拨号兜底
// （QF-RELAY-1：列表为空/失败不建连、不得硬编码兜底）。
const SESSION_BASE_URL = 'https://app.qfremote.top/console-engine/';
let FRIENDS_FALLBACK_URL = '';
// 论坛/注册/管理/积分服务地址（v2.2.0 改运行时解析，见 svc-urls.js）：
// 启动时拉官网 product.json 的 web.* 更新下面这组变量，拉不到用上次缓存、
// 再兜底 svc-urls.js 里的写死值（正式 Web 基座 app.qfremote.top，friendsUrl 同为域名聚合路径）。
let FORUM_URL = svcUrlsMod.FALLBACKS.forumUrl;
let REGISTER_URL = svcUrlsMod.FALLBACKS.registerUrl;
let ADMIN_URL = svcUrlsMod.FALLBACKS.adminUrl;
let POINTS_URL = svcUrlsMod.FALLBACKS.pointsUrl;
const ALLOWED_HOST = 'app.qfremote.top';
// 自家源识别（导航归类/版本头/退出拦截共用）：只认正式域名。端口口径：
// https 默认端口——URL.port 在默认端口时为空串，显式写出时为 '443'，两者都认。
// 注：这组常量只作「是不是自家页面」的识别，不再作证书放行依据（见下方
// certificate-error 处理：正式域名是公共 CA 证书，不放行任何证书错误）。
const ALLOWED_PORTS = ['443', ''];
const TOOLBAR_HEIGHT = 52; // 重做 A §3.2：工具栏 52px（原 48px）
const PREVIEW_RAW = process.env.QFREMOTE_PREVIEW || ''; // '', 'main', 'offline', 'splash'
// TEST 隔离：QFREMOTE_PREVIEW=main 只能辅助 UI 预览，绝不能作为 TEST
// 执行模式；TEST 构建下 PREVIEW 恒为空，预览流程一律不走。
const PREVIEW = IS_TEST ? '' : PREVIEW_RAW;
const PREVIEW_DIR = process.env.QFREMOTE_PREVIEW_DIR || '';
const PREVIEW_THEME = process.env.QFREMOTE_PREVIEW_THEME || ''; // 仅预览自检：强制主题 'light' | 'dark'（旧 'blue' 为历史键名，读兼容归一化为 'light'）
// 仅预览自检：探活目标可经环境变量改指（与生产相同的探活代码、仅路由不同）；
// 生产环境恒用正式域名源（2026-10-29 审计 J-2 定案，见下方探活节口径）
const PROBE_URL = (PREVIEW && process.env.QFREMOTE_PROBE_URL) ? process.env.QFREMOTE_PROBE_URL : 'https://app.qfremote.top/release.json';
const BG_DEEP = '#ffffff'; // 窗口底色（黑白化 2026-11-13：浅色白底 #FFFFFF；深色 #08090A，与 shared.css --bg 对齐）

app.setName('QFRemote');
// 重做 B §6.2：Windows reduced motion 显式接线——Chromium 的 prefers-reduced-motion
// 本就映射 Windows UISettings.AnimationsEnabled；此处再显式兜底：任一 webContents
// 载入完成时，若系统动画已关，给 html 加 .reduced-motion（shared.css 内 instant 降级）。
function animationsEnabled() {
  try {
    const sp = require('electron').systemPreferences;
    if (sp && typeof sp.getAnimationSettings === 'function') {
      const st = sp.getAnimationSettings();
      if (st && typeof st.shouldRenderRichAnimation === 'boolean') return st.shouldRenderRichAnimation;
    }
  } catch (e) {}
  return true;
}
app.on('web-contents-created', (e, wc) => {
  wc.on('did-finish-load', () => {
    if (!animationsEnabled()) wc.executeJavaScript("document.documentElement.classList.add('reduced-motion')", true).catch(() => {});
  });
});
// 2.3.2 互联窗第一步：把运行时版本注入统一版本头模块（各请求出口共用，
// 服务端本版只记录观察；见 client-version.js 文件头口径）。
try { clientVersion.setClientVersion(app.getVersion()); } catch (e) { /* 回落 package.json 版本 */ }
if (process.platform === 'win32') app.setAppUserModelId(testPolicy.appUserModelId());
if (process.getuid && process.getuid() === 0) {
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-gpu');
}
if (PREVIEW && process.env.QFREMOTE_PREVIEW_USERDATA) {
  try { app.setPath('userData', process.env.QFREMOTE_PREVIEW_USERDATA); } catch (e) { /* ignore */ }
}
// TEST 隔离：userData/sessionData 须在 Electron ready 前配置，且必须在
// loadSettings()/credStore 等捕获 userData 之前（模块作用域 :237 起）
// 完成——故放在此处、单实例锁之前。TEST 下：
//   · userData 强制为 %APPDATA%\QFRemote-TEST（与生产隔离）；
//   · 运行时强制校验（运行文件／重解析点／TEST 客户端 SHA／LEA 目录），
//     任一条件不满足即记日志＋弹框＋app.exit(1)，绝不降级为生产模式；
//   · 校验通过后 testIsolationValidated=true，notifyLeaLogin 才可执行。
if (IS_TEST) {
  try { app.setPath('userData', testPolicy.testUserDataDir(app)); } catch (e) { /* 下面校验会拦下 */ }
  const testCheck = testPolicy.validateTestEnvironment(process.execPath);
  if (!testCheck.ok) {
    bootLog('test-isolation.fail', testCheck.failures.join(' | '));
    try { dialog.showMessageBoxSync(null, { type: 'error', title: 'QFRemote TEST', message: 'TEST 隔离校验未通过，拒绝启动。\n' + testCheck.failures.join('\n') }); } catch (e) { /* ignore */ }
    app.exit(1);
  }
  testIsolationValidated = true;
  bootLog('test-isolation.ok', 'TEST 模式已校验：' + testPolicy.testExePath());
}

// 证书处理：2.4.2 起全部自家页面走正式域名（公共 CA 签发，证书链正常），
// 旧自签直连源已退役——任何证书错误一律拒绝，不放行（与浏览器同口径）。
app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  callback(false);
});

// ---------- 单开：重复双击只唤起已有窗口 ----------
let gotSingleLock = true;
if (!PREVIEW) {
  gotSingleLock = app.requestSingleInstanceLock();
  if (!gotSingleLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      // W-01：三窗全不存在时必须重建主窗，绝不静默吞掉；每个分支统一
      // restore（若最小化）→ show（若不可见）→ focus；win 加 isDestroyed 守卫。
      const hasForce = !!(forceWin && !forceWin.isDestroyed());
      const hasSplash = !!(splash && !splash.isDestroyed());
      const hasWin = !!(win && !win.isDestroyed());
      bootLog('second-instance', 'forceWin=' + hasForce + ' splash=' + hasSplash + ' win=' + hasWin);
      try {
        if (hasForce) { if (forceWin.isMinimized()) forceWin.restore(); if (!forceWin.isVisible()) forceWin.show(); forceWin.focus(); return; }
        if (hasSplash) { if (splash.isMinimized()) splash.restore(); if (!splash.isVisible()) splash.show(); splash.focus(); return; }
        if (hasWin) {
          if (win.isMinimized()) win.restore();
          if (!win.isVisible()) win.show();
          win.focus();
          return;
        }
      } catch (e) { bootLog('second-instance.wake.throw', e && e.stack || String(e)); }
      // 兜底：主进程活着就必须重建一个可见窗口。
      setImmediate(() => {
        try {
          if (!win || win.isDestroyed()) {
            bootLog('second-instance.no-window.reopen');
            createWindow();
          }
        } catch (e) { bootLog('second-instance.reopen.throw', e && e.stack || String(e)); }
      });
    });
  }
}

// ---------- 设置（自启、窗口位置、缩放、置顶共用一份） ----------
function userDataDir() { try { return app.getPath('userData'); } catch (e) { return ''; } }
function settingsFile() { return path.join(app.getPath('userData'), 'qf-settings.json'); }
// D-10：设置分层——账号级（theme，跟人走，qf-account-settings.json）与
// 本机级（窗口/托盘/自启等，qf-settings.json）分开存、合并读；冲突时账号级
// 获胜并记冲突记录（settings-conflicts.json），不静默覆盖。
function loadSettings() {
  try {
    const layers = settingsStore.loadLayers(userDataDir());
    const merged = settingsStore.mergeLayers(layers);
    if (merged.conflicts.length) {
      settingsStore.recordConflicts(userDataDir(), merged.conflicts);
      try { bootLog('settings.conflict', merged.conflicts.map((c) => c.key).join(',')); } catch (e) { /* ignore */ }
    }
    return merged.settings;
  } catch (e) { return {}; }
}
// D-06/D-07 共用状态：safeMode（崩溃后二选一或 --safe-mode）；
// suppressShowMain（启动最小化到托盘时不弹主窗）；appQuitting（点 X 托盘
// 判定用：真正退出时不再拦截 close 事件）。
let safeMode = false;
let suppressShowMain = false;
let appQuitting = false;
let trayMgr = null;
let settings = loadSettings();
// 服务地址解析器：缓存进 qf-settings.svcUrls（经 saveSettings 落盘）
const svcUrls = svcUrlsMod.createSvcUrls({
  loadCache: () => settings.svcUrls || null,
  saveCache: (obj) => { settings.svcUrls = obj; saveSettings(); },
  clientVersion: () => clientVersion.getClientVersion(),
  onRejected: (host) => bootLog('svc-urls.rejected-host', host),
  isolation: isoBoot.packageKind === 'isolation' ? isoBoot : null
});
function applySvcUrls() {
  const a = svcUrls.all();
  FORUM_URL = a.forumUrl;
  REGISTER_URL = a.registerUrl;
  ADMIN_URL = a.adminUrl;
  POINTS_URL = a.pointsUrl;
  const friendsBase = ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.friendsUrl) ? isoBoot.friendsUrl : FRIENDS_URL));
  FRIENDS_FALLBACK_URL = a.friendsUrl && a.friendsUrl !== friendsBase ? a.friendsUrl : '';
  if ((useIso || isolationBootStop) && FRIENDS_FALLBACK_URL && !baseUrls.approveNavigation(FRIENDS_FALLBACK_URL, isoBoot)) FRIENDS_FALLBACK_URL = '';
}
applySvcUrls();

// ---------- 自动重新登录 + 记住账号密码（v2.3.0，机制在 autologin.js / creds.js） ----------
// 记住标记（勾没勾「记住此设备」、是不是手动退出）存 qf-settings.auth；
// 账号密码只进保险箱（系统加密落盘），绝不进 settings、不进日志、不进诊断。
if (!settings.auth || typeof settings.auth !== 'object') settings.auth = {};
const credStore = credsMod.createCredStore({
  file: path.join(app.getPath('userData'), 'qf-creds.json'),
  safeStorage
});
// 聊天设备密钥保险箱（L 线）：与凭据保险箱相互独立——退出登录不清设备
// 密钥（退出不等于换设备）；系统加密不可用时 ensure() 返回 null，聊天
// 页自动回退其内置的 WebCrypto 设备密钥路径。
const deviceKeyStore = deviceKeyMod.createDeviceKeyStore({
  file: path.join(app.getPath('userData'), 'qf-device-key.json'),
  safeStorage
});
// 本机设备码（2.3.1 许可体系）：上报/绑定用的稳定标识，生成一次恒定
// 不变、退出登录不清（见 device-code.js 文件头口径）。
const deviceCodeStore = deviceCodeMod.createDeviceCodeStore({
  file: path.join(app.getPath('userData'), 'qf-device-code.json'),
  safeStorage
});
// ---------- 许可门状态（2.3.1 阶段 E，口径与安卓阶段 D 同源） ----------
// gateCredsMemory：本次登录的账号＋密码只留内存（不落盘），供拦截面
// 领取转赠时走 §7.5.3 无会话核验入口（用户不重复输密码）；手动退出
// 时清掉，强制下线/待审终止时由终止流程保存恢复（见 gateTerminateSession）。
let gateDecision = null;       // 当前拦截判定（license.js parseDecision 形），null=未拦截
let gateUsername = '';         // 拦截面「当前账号」展示
let gateForced = false;        // 当前拦截来自会话已被终止的路径（forceLogout/待审）
let gateCredsMemory = null;    // {username, password} 仅内存
let licenseCheckedSession = false; // 本会话已跑过许可门检查（契约 §3 时机：会话建立后一次）
let licenseCheckBusy = false;
let licenseErrorToastShown = false; // 接口全失败的诚实提示每会话只出一次
let browsingExt = false;       // 首页视图正以「壳内网页」模式展示购买/查询/申诉/客服（带返回栏）
let extReturnGate = false;     // 返回栏回去后是否回到拦截面
let extReturnRecheck = false;  // 返回后是否复查许可（购买返回照安卓口径复查）
const authPolicy = autologinMod.createAutoLoginPolicy({ maxAttempts: 2 });
let authProcessing = false;
let silentLoginInFlight = false;
let pendingVerify = null; // { at: number, source: 'startup' | 'page' }
let authNoticePending = false;
const PENDING_VERIFY_TTL_MS = 20000;

let pendingVerifyTimer = null;
function setPendingVerify(source) {
  pendingVerify = { at: Date.now(), source: source || 'page' };
  // 复检兜底（门三第 8 项）：若裁定这次静默登录的 did-finish-load 恰好落在
  // authProcessing 窗口被早退吞掉，3 秒后主动再裁定一次，防 pendingVerify 悬空。
  if (pendingVerifyTimer) clearTimeout(pendingVerifyTimer);
  let rechecks = 0;
  const recheck = () => {
    pendingVerifyTimer = null;
    if (!pendingVerify) return;
    if (authProcessing && rechecks < 5) {
      // 复检自己又撞上处理中：别白触发，重挂再等一轮（门三 #8-1）
      rechecks += 1;
      pendingVerifyTimer = setTimeout(recheck, 3000);
      return;
    }
    processAuthPage().catch(() => {});
  };
  pendingVerifyTimer = setTimeout(recheck, 3000);
}
function clearPendingVerify() {
  pendingVerify = null;
  if (pendingVerifyTimer) { clearTimeout(pendingVerifyTimer); pendingVerifyTimer = null; }
}
function isPendingVerifyFresh() {
  return !!pendingVerify && (Date.now() - pendingVerify.at) <= PENDING_VERIFY_TTL_MS;
}
// 振荡熔断（门三第 10 项签收条件，我方增补）：短时窗内反复落登录页，说明会话被
// 持续失效（服务端会话策略/多端互踢/会话过期），此时「成功清零」会让失败断路器
// 失效，故单独计数：超阈值停手并提示，计数打进主进程日志备查。
const OSC_WINDOW_MS = 10 * 60 * 1000;
const OSC_MAX_LANDINGS = 6;
let loginLandings = []; // 落登录页时刻（毫秒）
let oscTripped = false;
let oscNoticeShown = false;
function noteLoginLanding() {
  const now = Date.now();
  loginLandings = loginLandings.filter((t) => now - t <= OSC_WINDOW_MS);
  loginLandings.push(now);
  try { console.log('[auth] login landing x' + loginLandings.length); } catch (e) { /* ignore */ }
  if (loginLandings.length >= OSC_MAX_LANDINGS) oscTripped = true;
  return oscTripped;
}
function resetOscillation() {
  loginLandings = [];
  oscTripped = false;
  oscNoticeShown = false;
}
function safeLoad(wc, url) {
  try {
    const p = wc.loadURL(url);
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) { /* ignore */ }
}
let pendingManualClear = false; // 已命中退出、等回到登录页时把会话 cookie 清干净
function authSession() { const s = session.fromPartition(testPolicy.consolePartition()); permissionPolicy.installPermissionPolicy(s); return s; }
let cookieFlushTimer = null;
function flushConsoleCookies() {
  try {
    const p = authSession().cookies.flushStore();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) { /* ignore */ }
}
function scheduleCookieFlush() {
  clearTimeout(cookieFlushTimer);
  cookieFlushTimer = setTimeout(flushConsoleCookies, 600);
}
// 手动退出（唯一人工终止）：三路检测任一命中都走这里——立刻清保险箱与
// 记住标记，并立即清控制台会话 cookie。
// P1（2026-11-11）：旧注释称“会话 cookie 在回到登录页时清干净（见
// processAuthPage）”，但 SPA 登出只换 DOM、不导航、不改 hash，
// processAuthPage 永不跑，cookie 永不清——致登出后重启仍自动登录
// （03:27/03:33 阿里真机实测）。此处登出即清（与 processAuthPage 登录
// 分支同函数、同会话），不再押在一次可能永不发生的页面事件上。
function handleManualLogout() {
  clearAccountPresentation();
  openSessionSeq++;
  if (desktopWindow.active()) { disposeDesktopWindow(); viewMgr.markUnloaded('session'); }
  viewMgr.noteLogout();
  // V2a：登出即作废在途登录重试（切换账号／退出登录时取消；窗口退出
  // 另由 before-quit 取消。取消后在途事件不再发包）。
  try { if (leaLoginRetryInstance) leaLoginRetryInstance.cancel('identity-changed'); } catch (e) { /* ignore */ }
  leaLoginRetryInstance = null;
  // H07：登出通知 LEA，撤销当前绑定（best-effort，不阻塞登出）。
  notifyLeaLogout().catch(() => {});
  // RC-04 票据层：登出即作废内存票据与会话 id（不跨账号、不跨登录会话复用）。
  try { reconnectTicketStore.stopSession('logout'); } catch (e) { /* ignore */ }
  // RC-03/07/08/09/10：登出即解绑协议客户端会话（停探针、清绑定）。
  try { sessionWiring.stop(); } catch (e) { /* ignore */ }
  try { qfProtocol.unbindSession('logout'); } catch (e) { /* ignore */ }
  settings.auth.manualLogout = true;
  settings.auth.rememberDevice = false;
  pendingManualClear = true;
  // r8 登录 #1：登出即作废此前任何登录 POST 的打戳——守门只认“本次登出之后的新 POST”，
  // 登录后 15 秒内登出再重载，登录分支仍正常清旧会话（见 processAuthPage 登录分支守门）。
  lastLoginPostAt = 0;
  // 补-低（L-C）：clear() 失败即抛 CLEAR_FAIL，须记 bootLog——旧凭据
  // 可能仍在，登出流程本身不阻塞，但不得静默当作已清。
  try { credStore.clear(); } catch (e) { bootLog('creds.clear-failed', e && e.message || String(e)); }
  saveSettings();
  // 子会话级联终止（好友/聊天/论坛/管理）＋保活视图回落到各自起始页；
  // 与「正式退出登录」共用同一条路径，不另造平行退出。
  terminateSubSessions().catch(() => {});
  reloadSocialViewsToStart();
  // P1（2026-11-11）：登出即清控制台会话 cookie（fire-and-forget；
  // /logout 请求照常放行，服务端会话失效与客户端 cookie 清除互不阻塞；
  // 旧“回到登录页时清”路径在 SPA 登出下永不跑，见函数头注释）。
  try {
    if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) {
      autologinMod.clearConsoleSession(authSession(), isoBoot.consoleUrl).then(
        () => { try { flushConsoleCookies(); } catch (e) { /* ignore */ } },
        () => { try { flushConsoleCookies(); } catch (e) { /* ignore */ } }
      );
    } else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) {
      autologinMod.clearConsoleSession(authSession(), CONSOLE_URL).then(
        () => { try { flushConsoleCookies(); } catch (e) { /* ignore */ } },
        () => { try { flushConsoleCookies(); } catch (e) { /* ignore */ } }
      );
    }
  } catch (e) { /* ignore */ }
  // 许可门复位（2.3.1）：手动退出后内存核验凭据清掉、拦截消解、检查
  // 标记复位，下次登录成功重新按 §3 时机跑门检查；首页视图回空白，
  // 不许残留上一个账号的页面（设备码不清，口径见 device-code.js）。
  gateCredsMemory = null;
  gateDecision = null;
  gateForced = false;
  gateUsername = '';
  licenseCheckedSession = false;
  licenseErrorToastShown = false;
  browsingExt = false;
  extReturnGate = false;
  extReturnRecheck = false;
  homePreloaded = false;
  if (gateView && !gateView.webContents.isDestroyed()) { try { gateView.setVisible(false); } catch (e) { /* ignore */ } }
  if (extBarView && !extBarView.webContents.isDestroyed()) { try { extBarView.setVisible(false); } catch (e) { /* ignore */ } }
  if (homeView && !homeView.webContents.isDestroyed()) {
    try { homeView.webContents.loadURL('about:blank'); viewMgr.markUnloaded('home'); } catch (e) { /* ignore */ }
  }
  // 收编视图复位（2.3.2）：会话真正断开卸载、设备页清掉上个账号的清单
  devicesLanded = false;
  sessionCtx = null;
  if (sessionView && !sessionView.webContents.isDestroyed()) {
    try { sessionView.webContents.loadURL('about:blank'); viewMgr.markUnloaded('session'); } catch (e) { /* ignore */ }
  }
  // r12②：登出只清不读——发 qf-devices-clear（清模型、清计数、藏报错态，
  // 废止在途 load），不再发 qf-devices-reset：reset 会跑 load()，登出时
  // loggedIn 已为假、必以 not-logged-in 失败并画出“没能读取到设备列表”，
  // 该报错态会残留到下次登录见光（r8–r11 首刷失败根因）。
  if (devicesView && !devicesView.webContents.isDestroyed()) {
    try { devicesView.webContents.send('qf-devices-clear'); } catch (e) { /* ignore */ }
  }
  // P1-4a（2026-11-11）：登出后登录表单须立即出现（见 recoverConsoleViewAfterLogout）。
  recoverConsoleViewAfterLogout();
}
// P1-4a（2026-11-11）登出后控制台视图恢复：r4 真机实证——登出后内容区变深蓝
// 空白（控制台视图底色 contentBg()=#0d2f66，实测像素 #0f2f68），工具栏刷新与
// 网格切视图均不恢复，只有整应用重启后登录表单才出现；webapp 侧 doLogout→
// showAuth 在浏览器桩中已证实可用，故根因在 Electron 视图层。防御纵深两层：
// ① 强制控制台视图回到前台：登出时若控制台视图被其他视图盖住，页内 showAuth
//    无法让表单可见；showView('console') 只改可见性、不重载、不扰已显表单。
// ② 3 秒后复核页面状态：manualLogout 仍在位（未重登）且页面检测不到登录态、
//    无控制台标记（空白文档/渲染失效）时，重载控制台地址——与重启同效，登录
//    表单必现。只认 state==='other'/检测失败才重载：重登后 state 为 'console'，
//    不触发；manualLogout 已清时不触发；/logout 慢回包时 state 仍为 'console'，
//    不触发（等页内 showAuth 自行跑）。重载与否记 bootLog 供真机复核。
function recoverConsoleViewAfterLogout() {
  try { showView('console'); } catch (e) { /* ignore */ }
  setTimeout(() => {
    try {
      if (!settings.auth.manualLogout) return;
      if (!view || view.webContents.isDestroyed()) return;
      view.webContents.executeJavaScript(autologinMod.DETECT_JS, true).then((det) => {
        try {
          if (!settings.auth.manualLogout) return;
          if (!det || det.state === 'other') {
            bootLog('logout.recover-reload', 'state=' + (det && det.state));
            if (view && !view.webContents.isDestroyed()) {
              if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(isoBoot.consoleUrl);
              else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(CONSOLE_URL);
            }
          }
        } catch (e) { /* ignore */ }
      }).catch(() => {
        try {
          if (!settings.auth.manualLogout) return;
          bootLog('logout.recover-reload', 'state=detect-failed');
          if (view && !view.webContents.isDestroyed()) {
            if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(isoBoot.consoleUrl);
            else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(CONSOLE_URL);
          }
        } catch (e) { /* ignore */ }
      });
    } catch (e) { /* ignore */ }
  }, 3000);
}
// ---- end recoverConsoleViewAfterLogout ----
// 子服务会话级联终止：复用 H 线各服务自己的退出端点（服务端会话作废＋
// 落单点登录抑制标记），请求走 extRequest 的整罐 cookie 转发；5 秒内去重，
// 避免多路检测命中时重复打。失败一律安静忽略（本地凭据与标记已先清）。
let lastSubTerminateAt = 0;
async function terminateSubSessions() {
  const now = Date.now();
  if (now - lastSubTerminateAt < 5000) return;
  lastSubTerminateAt = now;
  const targets = [];
  try { targets.push(new URL(((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.friendsUrl) ? isoBoot.friendsUrl : FRIENDS_URL))).origin + '/api/friends/logout'); } catch (e) { /* ignore */ }
  if (FRIENDS_FALLBACK_URL) { try { targets.push(new URL(FRIENDS_FALLBACK_URL).origin + '/api/friends/logout'); } catch (e) { /* ignore */ } }
  try { targets.push(svcUrls.forumApi('logout')); } catch (e) { /* ignore */ }
  try { targets.push(svcUrls.adminApi('logout')); } catch (e) { /* ignore */ }
  await Promise.all(targets.map((u) => extRequest('POST', u, {}, { retries: 2 }).catch(() => null)));
}
function reloadSocialViewsToStart() {
  const starts = { friends: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.friendsUrl) ? isoBoot.friendsUrl : FRIENDS_URL)), chat: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.chatUrl) ? isoBoot.chatUrl : CHAT_URL)), forum: FORUM_URL };
  for (const k of Object.keys(starts)) {
    const v = socialViews[k];
    if (v && !v.webContents.isDestroyed()) {
      try { v.webContents.loadURL(starts[k]); viewMgr.markUnloaded(k); } catch (e) { /* ignore */ }
    }
  }
}
async function silentLoginWithCreds(creds) {
  try {
    const r = await autologinMod.httpSilentLogin({
      baseUrl: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)),
      username: creds.username,
      password: creds.password,
      timeoutMs: 8000,
      clientVersion: clientVersion.getClientVersion()
    });

    // 只有非空 xid 才继续；302/200 的页面形状不再作为成功依据。
    if (!r.ok) return false;

    if (r.setCookies && r.setCookies.length) {
      const applied = await autologinMod.applySetCookies(authSession(), r.setCookies, ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)));
      // 服务端下发了 cookie 却一条都没写进去 = 会话根本没落地，必须判失败，
      // 不能静默当成功（门三存疑 1/S4）。个别条目失败但有成功写入则照常往下走，
      // 最终由页面状态裁定。
      if (!applied) return false;
    }
    flushConsoleCookies();

    // 探活仅作诊断/快速路径，不参与成败裁定；最终由页面 DETECT_JS 确认。
    // 不 await，避免探活超时拖慢 reload。
    (async () => {
      try {
        const cookies = await authSession().cookies.get({ url: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)) });
        const header = cookies.map((c) => c.name + '=' + c.value).join('; ');
        if (header) {
          await autologinMod.httpProbeSession({
            baseUrl: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)),
            cookieHeader: header,
            timeoutMs: 5000,
            clientVersion: clientVersion.getClientVersion()
          });
        }
      } catch (e) { /* ignore */ }
    })();

    return true;
  } catch (e) {
    return false;
  }
}
function showAuthNotice(wc, text) {
  if (!wc || wc.isDestroyed()) return;
  const noticeText = text || '自动登录没有成功，请手动输入密码登录；如果密码改过，请用新密码登录一次。';
  const js = "(function(){ if (document.getElementById('qfAuthNotice')) return false;" +
    " var d=document.createElement('div'); d.id='qfAuthNotice';" +
    " d.textContent=" + JSON.stringify(noticeText) + ";" +
    " d.style.cssText='box-sizing:border-box;width:280px;margin:0 auto 8px auto;border-radius:8px;padding:8px;background:#111113;border:1px solid #2E2F34;border-left:3px solid #FB923C;color:#F5F5F7;font-size:13px;text-align:left';" +
    " var m=document.getElementById('message1');" +
    " var p=(m&&m.parentNode)?m.parentNode:(document.querySelector('form')||document.body);" +
    " if(!p) return false;" +
    " if(m&&m.parentNode){p.insertBefore(d,m.nextSibling);}else{p.insertBefore(d,p.firstChild);}" +
    " return true; })()";
  wc.executeJavaScript(js, true).catch(() => {});
}
async function processAuthPage() {
  if (PREVIEW || authProcessing) return;
  if (!view || view.webContents.isDestroyed()) return;
  const wc = view.webContents;
  if (!isTargetUrl(wc.getURL())) return;

  authProcessing = true;
  try {
    let det = null;
    try { det = await wc.executeJavaScript(autologinMod.DETECT_JS, true); } catch (e) { return; }
    if (!det || wc.isDestroyed()) return;
    if (det.state === 'login' || (det.state === 'console' && (det.pending || det.freshLogin ||
        (det.username && det.username !== gateUsername)))) {
      clearAccountPresentation();
      stopDesktopWindow();
    }

    // 先裁定上一次静默登录的 pendingVerify。
    // 手动退出/用户清框优先，不能误判为假成功。
    if (pendingVerify) {
      if (det.state === 'console') {
        clearPendingVerify(); // console 分支马上 noteSuccess
      } else if (det.state === 'login') {
        if (det.manualLogout || settings.auth.manualLogout || det.fieldsCleared) {
          clearPendingVerify();
        } else if (isPendingVerifyFresh()) {
          clearPendingVerify();
          authPolicy.noteFailure();
          showAuthNotice(wc);
          authNoticePending = false;
        } else {
          clearPendingVerify();
        }
      } else {
        // token 页说明密码已被接受，只是还要二次验证；不要在这里判失败。
        clearPendingVerify();
      }
    }

    // 振荡监控：非人工信号下又落登录页就计数；超阈值熔断停手并提示（第 10 项）。
    if (det.state === 'login' && !det.manualLogout && !settings.auth.manualLogout && !det.fieldsCleared) {
      if (noteLoginLanding() && !oscNoticeShown) {
        oscNoticeShown = true;
        authPolicy.noteFailure();
        showAuthNotice(wc, '登录状态反复失效，已停止自动登录；请手动登录一次，若仍反复请检查账号是否在其他设备上同时使用。');
      }
    }

    if (det.state === 'console') {
      // QFR webapp 登录：detection 带回的用户名即当前账号——先落 gateUsername，
      // 使 currentGateUsername() 在 maybeInstallSystemServices 同步取 owner 时
      // 已有值（不等 runLicenseGateCheck 的 /me 网络回包，避免 no-owner 竞态）。
      // （runLicenseGateCheck 与 maybeInstallSystemServices 是同分支内两个不 await
      // 的并行调用，先跑到的若读不到用户名即报 no-owner。）
      if (det.username) gateUsername = det.username;
      if (det.pending && det.pending.u && det.pending.p) {
        gateCredsMemory = { username: det.pending.u, password: det.pending.p };
      }
      if (det.pending) {
        const plan = autologinMod.planHarvest(det.pending, 'success');
        if (plan.save) {
          try { credStore.save(plan.save.username, plan.save.password); } catch (e) { /* ignore */ }
        } else if (plan.clearVault) {
          // 补-低（L-C）：clear() 失败即抛 CLEAR_FAIL，须记 bootLog——
          // 用户未勾记住密码时旧凭据必须真清掉，不得静默残留。
          try { credStore.clear(); } catch (e) { bootLog('creds.clear-failed', e && e.message || String(e)); }
        }
        if (plan.rememberDevice !== null) settings.auth.rememberDevice = plan.rememberDevice;
        if (plan.clearManualLogout) settings.auth.manualLogout = false;
        saveSettings();
        try { await wc.executeJavaScript(autologinMod.CLEAR_PAGE_STATE_JS, true); } catch (e) { /* ignore */ }
      } else if (det.freshLogin) {
        // P1（2026-11-11）：manualLogout 只在一次真实新登录成功时清。
        // 旧代码无条件清（页面一认成 console 且无 pending 即清）——冷启时
        // 凭残留 cookie 恢复成 console 即把标记洗掉，致重启后自动登录
        // （03:36 实测 auth.manualLogout:false）。freshLogin 由 webapp
        // doLogin 成功时写 sessionStorage（仅凭据提交的新登录，不含
        // checkSession 冷启恢复），见 autologin.js pageDetect；消费后
        // 随 CLEAR_PAGE_STATE_JS 一并清掉，不留残标记。
        if (settings.auth.manualLogout) {
          settings.auth.manualLogout = false;
          saveSettings();
        }
        try { await wc.executeJavaScript(autologinMod.CLEAR_PAGE_STATE_JS, true); } catch (e) { /* ignore */ }
      }

      authPolicy.noteSuccess();
      // 振荡计数只在「页面真实提交进的控制台」才清零（det.pending 在场）；
      // 壳静默登录进控制台不留 pending、不得清零，否则交替振荡永远攒不满阈值（门三 D-1）。
      if (det.pending) resetOscillation();
      authNoticePending = false;
      viewMgr.noteLogin();
      schedulePreload();

      if (!devicesLanded) {
        devicesLanded = true;
        // r12②：登出时设备页已跑过一次必失败的 load()（not-logged-in），
        // 报错态会残留到本次登录。视图若在登录前已存在，showView 只切可
        // 见性不重跑 load()，须补发 reset 在已登录态下重刷；新创建的视图
        // 创建时已 load()，且 send 可能在页面就绪前丢失，故不重复发。
        // 只在页面未加载中时发（已加载完成的旧页监听必在位）。
        const hadDevicesView = !!devicesView;
        try { showView('devices'); } catch (e) { /* ignore */ }
        if (hadDevicesView && devicesView && !devicesView.webContents.isDestroyed() &&
            !devicesView.webContents.isLoading() && viewMgr.state().loggedIn) {
          try { devicesView.webContents.send('qf-devices-reset'); } catch (e) { /* ignore */ }
        }
      }

      runLicenseGateCheck().catch(() => {});
      // W-11：登录成功后触发锁组件＋SYSTEM helper 首装（每版本一次 UAC）。
      maybeInstallSystemServices().catch(() => {});
      // A1：登录后 LEA 健康检查（健康即不打扰；不健康走修复路径）。
      maybeCheckLeaHealth().catch(() => {});
      // H07：登录／换号通知 LEA，绑定跟随当前账号（best-effort，不阻塞登录）。
      notifyLeaLogin(currentGateUsername()).catch(() => {});
      // RC-04 票据层：登录成功后申领一张重连票据（best-effort，不阻塞登录）。
      refreshReconnectTicketAfterLogin().catch(() => {});
      flushConsoleCookies();
      try { await wc.executeJavaScript(autologinMod.GUARD_JS, true); } catch (e) { /* ignore */ }
    } else if (det.state === 'login') {
      if (authNoticePending) {
        authNoticePending = false;
        showAuthNotice(wc);
      }

      if (det.manualLogout && !settings.auth.manualLogout) {
        try { await Promise.resolve(handleManualLogout()); } catch (e) { /* ignore */ }
        gateCredsMemory = null;
      }

      // r8 登录 #1（2026-11-11，r7 实证）：登出后立即重登时，/qf-login 回包后的
      // 500ms 补跑恰落在 doLogin 等 /me＋/stats 的窗口里——页面仍是登录表单、
      // 主进程 manualLogout 仍为真，旧代码在此无条件清掉全站 cookie，把刚下发的
      // 新会话 xid 一并删掉；随后 doLogin 回 ok 翻壳、立即心跳 401 落 BanLock
      // 插页，2500ms 补跑撞上插页已画、console 分支永不跑，LEA 全程零记录。
      // 新登录进行中绝不碰 cookie：旧会话在登出入口已 await 清净（6364abc），
      // 此处只是纵深防御，不得以新会话为代价。守门两路任一成立即跳过整块
      // （pendingManualClear 也不消费，留给窗口过期后的下一发；跳过时记
      // bootLog 供真机复核）：① DETECT 已见 doLogin 写下的 freshLogin 标记；
      // ② 距最近一次 /qf-login POST 不足 15 秒（覆盖 /me 600ms 重试＋慢网 stats）。
      if (settings.auth.manualLogout || pendingManualClear) {
        const freshPost = Date.now() - lastLoginPostAt < LOGIN_POST_QUIET_MS;
        if (!det.freshLogin && !freshPost) {
          pendingManualClear = false;
          gateCredsMemory = null;
          try {
            if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) await autologinMod.clearConsoleSession(authSession(), isoBoot.consoleUrl);
            else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) await autologinMod.clearConsoleSession(authSession(), CONSOLE_URL);
          } catch (e) { /* ignore */ }
          flushConsoleCookies();
          try { await wc.executeJavaScript(autologinMod.CLEAR_PAGE_STATE_JS, true); } catch (e) { /* ignore */ }
        } else {
          bootLog('auth.skip-cookie-clear-fresh-login');
        }
      }

      if (det.fieldsCleared) {
        // 补-低（L-C）：同上，clear 失败须记 bootLog，不得静默当作已清。
        try { credStore.clear(); } catch (e) { bootLog('creds.clear-failed', e && e.message || String(e)); }
        gateCredsMemory = null;
        try { await wc.executeJavaScript(autologinMod.CLEAR_PAGE_STATE_JS, true); } catch (e) { /* ignore */ }
        det = Object.assign({}, det, { fieldsCleared: false, pending: null });
      }

      let failed = !!det.failedBanner;
      if (det.pending) {
        try { await wc.executeJavaScript(autologinMod.CLEAR_PAGE_STATE_JS, true); } catch (e) { /* ignore */ }
      }

      const creds = (!settings.auth.manualLogout && credStore.has()) ? credStore.load() : null;
      const decision = authPolicy.decide({
        pageState: 'login',
        hasCreds: !!creds,
        manualLogout: !!settings.auth.manualLogout,
        failedBanner: failed
      });

      if (decision.action === 'silent-login' && creds && !oscTripped) {
        if (silentLoginInFlight) return; // startup 正在登录，等它 reload；不要双发 POST
        silentLoginInFlight = true;
        authPolicy.noteAttempt();
        let okLogin = false;
        try {
          okLogin = await silentLoginWithCreds(creds);
        } finally {
          silentLoginInFlight = false;
        }

        if (okLogin) {
          setPendingVerify('page');
          safeLoad(wc, ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)));
          return;
        }

        authPolicy.noteFailure();
        showAuthNotice(wc);
      }

      const fresh = (!settings.auth.manualLogout && credStore.has()) ? credStore.load() : null;
      try {
        await wc.executeJavaScript(autologinMod.buildInjectScript({
          username: fresh ? fresh.username : null,
          password: fresh ? fresh.password : null,
          rememberPassword: !!fresh,
          rememberDevice: !!settings.auth.rememberDevice
        }), true);
      } catch (e) { /* ignore */ }
    }
    // token 页不介入：等用户完成验证，进控制台时自然收割
  } finally {
    authProcessing = false;
  }
}
async function startupAuthFlow() {
  try {
    // D-06 安全模式：不做静默登录，用户在登录页手动登。
    if (safeMode) return;
    if (settings.auth.manualLogout) return;

    let header = '';
    try {
      const cookies = await authSession().cookies.get({ url: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)) });
      header = cookies.map((c) => c.name + '=' + c.value).join('; ');
    } catch (e) { /* ignore */ }

    if (header) {
      const probe = await autologinMod.httpProbeSession({
        baseUrl: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)),
        cookieHeader: header,
        timeoutMs: 5000,
        clientVersion: clientVersion.getClientVersion()
      });
      // 只作快速路径；即使假阳性，页面落登录页后 processAuthPage 仍会兜底。
      // 这里绝不 noteSuccess。
      if (probe.alive) return;
    }

    if (!credStore.has()) return;
    const creds = credStore.load();
    if (!creds) return;
    if (silentLoginInFlight) return;

    const decision = authPolicy.decide({
      pageState: 'login',
      hasCreds: true,
      manualLogout: false,
      failedBanner: false
    });
    if (decision.action !== 'silent-login') return;

    silentLoginInFlight = true;
    authPolicy.noteAttempt();
    let okLogin = false;
    try {
      okLogin = await silentLoginWithCreds(creds);
    } finally {
      silentLoginInFlight = false;
    }

    if (okLogin) {
      setPendingVerify('startup');
      // 若页面已经加载在目标地址上，主动重载一次让 pendingVerify 得到裁定；
      // 若尚未加载，后续首次 loadURL 会触发 processAuthPage。
      try {
        if (view && !view.webContents.isDestroyed()) {
          const cur = view.webContents.getURL();
          if (cur && isTargetUrl(cur)) safeLoad(view.webContents, ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)));
        }
      } catch (e) { /* ignore */ }
    } else {
      authPolicy.noteFailure();
      authNoticePending = true;
      try {
        if (view && !view.webContents.isDestroyed()) showAuthNotice(view.webContents);
      } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
}
function saveSettings() {
  // D-10：保存前先给两层文件各拍一份快照（settings-snapshots/，最近 12 份），
  // 再按 ACCOUNT_KEYS 拆回两层文件写盘；其余调用点只认平铺 settings 视图，不变。
  try {
    const dir = userDataDir();
    settingsStore.snapshotFile(dir, settingsStore.MACHINE_FILE);
    settingsStore.snapshotFile(dir, settingsStore.ACCOUNT_FILE);
    const split = settingsStore.splitLayers(settings);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, settingsStore.MACHINE_FILE), JSON.stringify(split.machine));
    fs.writeFileSync(path.join(dir, settingsStore.ACCOUNT_FILE), JSON.stringify(split.account));
  } catch (e) { /* ignore */ }
}
function applyAutoLaunchDefault() {
  if (IS_TEST) return; // TEST 隔离：不注册 Windows 自启动。
  if (!app.isPackaged || PREVIEW) return;
  if (settings.autoLaunchConfigured !== true) {
    // W-23：setLoginItemSettings 失败记 bootLog，不再静默吞掉。
    try { app.setLoginItemSettings({ openAtLogin: true }); } catch (e) { bootLog('autolaunch.set-failed', e && e.message || String(e)); }
    settings.autoLaunchConfigured = true;
    saveSettings();
  }
}

// ---------- 主题（浅色 / 深色 / 跟随系统，工具栏与各页联动，选择持久化） ----------
// 三态迁移（2026-11-18，GPT 新材料回复裁决）：对外统一 'system' | 'light' | 'dark'；
// 旧 'blue' 只保留读取兼容（归一化为 'light'），新写入一律 'light'。无键／空值／非法值
// 统一按 'system'（默认跟随系统，与安卓一致）；只有用户点三态按钮才写盘，启动时
// 不把无键老用户写死；从旧版迁移来的 'blue' 视为用户明确选过的浅色，绝不能变成跟随系统。
function currentThemeMode() {
  if (PREVIEW_THEME === 'dark') return 'dark';
  if (PREVIEW_THEME === 'blue' || PREVIEW_THEME === 'light') return 'light';
  const m = settings.theme;
  if (m === 'blue') return 'light';
  return (m === 'system' || m === 'light' || m === 'dark') ? m : 'system';
}
// 解析后的实际主题，只返回 'dark' | 'light'（渲染端只认识这两值，绝不下发 'system'）。
function currentTheme() {
  const mode = currentThemeMode();
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}
function themeBg() { return currentTheme() === 'dark' ? '#08090A' : BG_DEEP; }
function contentBg() { return currentTheme() === 'dark' ? '#08090A' : BG_DEEP; }
// W9 定夺（2026-11-14，大肥鱼）：Mica 透明底默认不做，只留默认关闭的试验开关
// QFREMOTE_MICA_TRANSPARENT=1（11/15 真机通过后再开）；任一异常立即回退
// backgroundColor: themeBg()＋backgroundMaterial: 'none'（手动回退，见交卷报告）。
function windowBgColor() {
  if (process.env.QFREMOTE_MICA_TRANSPARENT === '1' && windowBackgroundMaterial() === 'mica') return '#00000000';
  return themeBg();
}
// F-Win1（A §3.2）：Win11（build ≥ 22000）窗口用 Mica；其余平台/版本返回
// undefined，Electron 忽略该项，窗口走 backgroundColor: themeBg() 纯色
// fallback（深 #08090A／浅 #FFFFFF，与 shared.css --bg0 一致；A §3.2 写
// 的浅色 fallback #F7F7F8 与页面底色 #FFFFFF 差一级，未擅自改——见修复报告）。
// 只接窗口创建参数，不改其他逻辑。
function windowBackgroundMaterial() {
  if (process.platform !== 'win32') return undefined;
  try {
    const parts = String(os.release()).split('.');
    if (Number(parts[0]) >= 10 && Number(parts[2] || 0) >= 22000) return 'mica';
  } catch (e) { /* 取不到版本时不用 Mica，走纯色 fallback */ }
  return undefined;
}

let win = null;
let view = null;
let toolbarView = null;
// S-001：视图统一登记（view-registry.js）：创建时登记，closed 时先停
// timer／watchers、再逐个 removeChildView＋webContents.close()、清空引用；
// 临时窗口（splash／about／force／lock）走同一 disposer。
const viewRegistry = viewRegistryMod.createViewRegistry();
function registryParent() { try { return (win && !win.isDestroyed()) ? win.contentView : null; } catch (e) { return null; } }
let splash = null;
let mainShown = false;
let splashBornAt = 0;
let offlineActive = false;
let consoleLoaded = false;
let friendsFallbackTried = false;
// ---------- 持久视图（2.3.0 M 线同框集成，决策层在 views.js） ----------
// 好友/聊天/论坛各是一块保活的 WebContentsView，与控制台视图并存于
// 同一主窗：切换 = 显示/隐藏，不重载、不白屏；控制台视图的状态
// （滚动/已选设备/远程会话）切走再切回原样在位。预加载策略：登录
// 成功后才开始，空闲分批（好友→聊天→论坛，步间 1200ms），论坛在
// 创建时后台完成令牌交接；登录页出现前绝不创建，不拖慢冷启动。
const viewMgr = viewsMod.createViewManager();
const socialViews = { friends: null, chat: null, forum: null };
// 首页视图（2.3.1）：扩展源 /home 正本的保活视图，与社交视图同级并存；
// 兼作购买/查询/申诉/客服等自有网页的壳内打开落点（browsingExt 模式）。
let homeView = null;
let homePreloaded = false;
// ---------- 收编设备页与会话视图（2.3.2 收编 Windows 线） ----------
// devicesView：新版设备页（本地页，设计令牌与新版一致），登录后默认落点；
// sessionView：壳内会话视图，复用既有会话通道（控制台源深链），会话期间
// 盖住内容区，顶部配壳内会话栏（sessionBarView）；断开＝真正卸载会话页。
let devicesView = null;
let sessionView = null;
let sessionBarView = null;
const SESSION_BAR_HEIGHT = 40;
// Single-session, explicit local reparenting. The page, partition, session and authorization
// never change. The secondary host has no content of its own and no alternate login path.
const desktopWindow = require('./desktop-window').createDesktopWindow({
  BaseWindow, registry: viewRegistry, barHeight: SESSION_BAR_HEIGHT,
  isAllowed: desktopWindowAllowed, endSession: () => closeSession(), dockSession: dockDesktopWindow,
  savePlacement: rememberDesktopWindow
});
function rememberDesktopWindow(bounds) {
  if (PREVIEW || IS_TEST) return;
  // settings-store defaults unlisted preferences to the local machine layer.
  const old = settings.desktopWindowBounds;
  if (old && Object.keys(bounds).every(k => old[k] === bounds[k])) return;
  settings.desktopWindowBounds = bounds;
  saveSettings();
}
function desktopWindowAllowed({ owner, page, bar, context }) {
  return owner === win && page === sessionView && bar === sessionBarView && context === sessionCtx &&
    context.mode === 'desktop' && viewMgr.state().loggedIn && !appQuitting && !gateDecision &&
    !browsingExt && (!lockWin || lockWin.isDestroyed()) && (!forceWin || forceWin.isDestroyed()) &&
    !bar.webContents.isLoadingMainFrame() &&
    ipcTrust.fileUrlMatchesPath(bar.webContents.getURL(), path.join(__dirname, 'session-bar.html'), process.platform);
}
function disposeDesktopWindow() {
  if (!desktopWindow.active()) return;
  desktopWindow.release(false);
  sessionBarView = sessionView = null;
  sessionRelayOrigin = '';
}
function stopDesktopWindow() {
  // Revocation / logout / lock / shutdown must never reveal the old session in the main window.
  if (desktopWindow.active()) closeSession({ stay: true });
}
function openDesktopWindow() {
  if (!desktopChromeActive() || desktopFocus || !win.isFocused() || !sessionBarView) return;
  const { options, maximized } = desktopWindow.placement(win.getBounds(),
    PREVIEW || IS_TEST ? null : settings.desktopWindowBounds, clampSizeToWorkArea);
  options.backgroundColor = windowBgColor();
  options.icon = path.join(__dirname, 'build', 'icon.png');
  if (!desktopWindow.mount({ owner: win, page: sessionView, bar: sessionBarView, context: sessionCtx, options, maximized })) {
    toolbarView.webContents.send('qf-shot-feedback', { ok: false, text: '独立窗口未打开，请检查会话或稍后重试' });
    return;
  }
  openSessionSeq++; // invalidate any pending device pick; never replace the floating page
  showView('devices');
}
function dockDesktopWindow() {
  if (!desktopWindow.active()) return;
  if (!desktopWindow.release(true)) {
    sessionView = sessionBarView = null;
    closeSession({ stay: true });
    return;
  }
  viewMgr.switchTo('session');
  applyViewVisibility();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  focusDesktopContent();
}
// 桌面会话使用同一个本地标题栏。仅在工具栏完成加载后取代备用会话栏；
// 文件、终端、许可页与网页返回栏保留各自原来的布局。
const DESKTOP_CHROME_HEIGHT = 44;
const DESKTOP_FOCUS_HEIGHT = 36;
let desktopToolbarReady = false;
let desktopFocus = null; // { context, ownsFullscreen }，仅本机视图状态，不持久化
function desktopChromeActive() {
  return !!(!desktopWindow.active() && desktopToolbarReady && win && !win.isDestroyed() && toolbarView && !toolbarView.webContents.isDestroyed() &&
    sessionView && !sessionView.webContents.isDestroyed() &&
    sessionCtx && sessionCtx.mode === 'desktop' && activeKey() === 'session' &&
    !browsingExt && !gateDecision);
}
function desktopChromeState() {
  if (!desktopChromeActive()) return null;
  // 本地工具栏只收显示名、显示模式及焦点；不传节点、深链、认证或连接数据。
  const inputHere = win.isFocused() && sessionView.webContents.isFocused();
  return { title: sessionCtx.name || '远程桌面', focus: !!desktopFocus, inputHere };
}
function exitDesktopFocus(restoreWindow = true) {
  const previous = desktopFocus;
  desktopFocus = null;
  if (previous && previous.ownsFullscreen && restoreWindow && win && !win.isDestroyed()) {
    try { if (win.isFullScreen()) win.setFullScreen(false); } catch (e) { /* 不阻塞切页 */ }
  }
}
function refreshDesktopChrome() {
  layout();
  broadcastViewState();
}
function focusDesktopContent() {
  if (desktopChromeActive() && win.isFocused()) {
    try { sessionView.webContents.focus(); } catch (e) { /* 视图正在关闭 */ }
  }
}
let sessionCtx = null;      // { nodeId, name, mode } 当前会话，null=无会话
let devicesLanded = false;   // 本次登录已自动落过设备页（每会话一次）
// 许可拦截面与壳内网页返回栏（2.3.1）：本地页视图，盖在内容区之上。
let gateView = null;
let extBarView = null;
const EXT_BAR_HEIGHT = 40;
let consoleSes = null;
let preloadTimer = null;
function urlCtx() {
  return { consoleUrl: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)), friendsUrl: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.friendsUrl) ? isoBoot.friendsUrl : FRIENDS_URL)), chatUrl: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.chatUrl) ? isoBoot.chatUrl : CHAT_URL)), forumUrl: FORUM_URL, extUrl: svcUrls.homeUrl() };
}
function socialUrls() { return { friends: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.friendsUrl) ? isoBoot.friendsUrl : FRIENDS_URL)), chat: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.chatUrl) ? isoBoot.chatUrl : CHAT_URL)), forum: FORUM_URL, home: svcUrls.homeUrl() }; }
function activeKey() { return viewMgr.state().active; }
function activeWc() {
  if (browsingExt && homeView && !homeView.webContents.isDestroyed()) return homeView.webContents;
  const k = activeKey();
  if (k === 'console') return (view && !view.webContents.isDestroyed()) ? view.webContents : null;
  if (k === 'home') return (homeView && !homeView.webContents.isDestroyed()) ? homeView.webContents : null;
  if (k === 'devices') return (devicesView && !devicesView.webContents.isDestroyed()) ? devicesView.webContents : null;
  if (k === 'session') return (sessionView && !sessionView.webContents.isDestroyed()) ? sessionView.webContents : null;
  const v = socialViews[k];
  return (v && !v.webContents.isDestroyed()) ? v.webContents : null;
}
function broadcastViewState() {
  if (toolbarView && !toolbarView.webContents.isDestroyed()) {
    toolbarView.webContents.send('qf-view-state', activeKey(), desktopChromeState());
  }
}
let failStreak = 0;
let watchdog = null;

function layout() {
  if (!win || !view || !toolbarView) return;
  const { width, height } = win.getContentBounds();
  const desktop = desktopChromeActive();
  const top = desktop ? (desktopFocus ? DESKTOP_FOCUS_HEIGHT : DESKTOP_CHROME_HEIGHT) : TOOLBAR_HEIGHT;
  toolbarView.setBounds({ x: 0, y: 0, width, height: top });
  const rect = { x: 0, y: TOOLBAR_HEIGHT, width, height: Math.max(0, height - TOOLBAR_HEIGHT) };
  view.setBounds(rect);
  for (const k of Object.keys(socialViews)) {
    if (socialViews[k]) { try { socialViews[k].setBounds(rect); } catch (e) { /* ignore */ } }
  }
  // 首页视图：壳内网页模式下让出顶部返回栏的高度，其余时候占满内容区
  if (homeView) {
    const hr = browsingExt
      ? { x: 0, y: TOOLBAR_HEIGHT + EXT_BAR_HEIGHT, width, height: Math.max(0, height - TOOLBAR_HEIGHT - EXT_BAR_HEIGHT) }
      : rect;
    try { homeView.setBounds(hr); } catch (e) { /* ignore */ }
  }
  if (devicesView) { try { devicesView.setBounds(rect); } catch (e) { /* ignore */ } }
  if (sessionBarView && !desktopWindow.active()) {
    try { sessionBarView.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width, height: SESSION_BAR_HEIGHT }); } catch (e) { /* ignore */ }
  }
  if (sessionView && !desktopWindow.active()) {
    const y = desktop ? top : TOOLBAR_HEIGHT + SESSION_BAR_HEIGHT;
    const sr = { x: 0, y, width, height: Math.max(0, height - y) };
    try { sessionView.setBounds(sr); } catch (e) { /* ignore */ }
  }
  if (extBarView) {
    try { extBarView.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width, height: EXT_BAR_HEIGHT }); } catch (e) { /* ignore */ }
  }
  if (gateView) { try { gateView.setBounds(rect); } catch (e) { /* ignore */ } }
}
function applyViewVisibility() {
  if (!win || !view) return;
  const k = activeKey();
  // 壳内网页模式（购买/查询/申诉/客服）：首页视图＋返回栏在最上，拦截面暂隐
  // 拦截面（gateDecision 在位）：盖住全部内容视图，工具栏（窗口控制）保留可用
  const showGate = !!gateDecision && !browsingExt;
  if ((gateDecision || browsingExt) && desktopWindow.active()) stopDesktopWindow();
  if (desktopFocus && (!desktopChromeActive() || desktopFocus.context !== sessionCtx)) exitDesktopFocus();
  try { view.setVisible(!browsingExt && !showGate && k === 'console'); } catch (e) { /* ignore */ }
  for (const key of Object.keys(socialViews)) {
    if (socialViews[key]) { try { socialViews[key].setVisible(!browsingExt && !showGate && key === k); } catch (e) { /* ignore */ } }
  }
  if (homeView) { try { homeView.setVisible(browsingExt || (!showGate && k === 'home')); } catch (e) { /* ignore */ } }
  if (devicesView) { try { devicesView.setVisible(!browsingExt && !showGate && k === 'devices'); } catch (e) { /* ignore */ } }
  if (sessionView && !desktopWindow.active()) { try { sessionView.setVisible(!browsingExt && !showGate && k === 'session'); } catch (e) { /* ignore */ } }
  if (sessionBarView && !desktopWindow.active()) { try { sessionBarView.setVisible(!browsingExt && !showGate && k === 'session' && !desktopChromeActive()); } catch (e) { /* ignore */ } }
  if (extBarView) { try { extBarView.setVisible(browsingExt); } catch (e) { /* ignore */ } }
  if (gateView) { try { gateView.setVisible(showGate); } catch (e) { /* ignore */ } }
  // 许可或外部页面可遮盖会话而不改变 activeKey；同步恢复/清除桌面标题及几何。
  if (k === 'session') refreshDesktopChrome();
}

// 渲染进程崩溃看护（W-03③）：挂在控制台视图 view.webContents 上
// （BaseWindow 本身无 webContents，绝不能挂 win.webContents）。
// 同一会话内最多重建 2 次，第 3 次弹原生提示并干净退出，防重建循环。
let rendererCrashRebuilds = 0;
function handleRenderProcessGone(event, details) {
  stopDesktopWindow();
  bootLog('mainWindow.render-process-gone', 'reason=' + (details && details.reason) + ' exitCode=' + (details && details.exitCode));
  // C-4 交接：渲染进程崩溃记一份本地报告（只写盘、不上传、不弹窗；
  // 下次启动走同一哨兵＋同意流程上传）。失败静默，不影响重建流程。
  try { crashHandler.recordRendererCrash(app.getPath('userData'), { reason: details && details.reason, exitCode: details && details.exitCode, view: 'console', version: app.getVersion() }); } catch (e) { /* ignore */ }
  if (rendererCrashRebuilds >= 2) {
    try {
      if (app.isReady()) dialog.showMessageBoxSync({ type: 'error', title: 'QFRemote', message: '页面多次崩溃，软件将退出，请重新打开。如果反复出现，请联系客服。', buttons: ['确定'], defaultId: 0, noLink: true });
    } catch (e) { /* ignore */ }
    try { app.exit(1); } catch (e) { /* ignore */ }
    return;
  }
  rendererCrashRebuilds++;
  try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) { /* ignore */ }
  win = null; view = null; toolbarView = null;
  setImmediate(() => {
    try { createWindow(); } catch (e) { bootLog('createWindow.rebuild.throw', e && e.stack || String(e)); }
  });
}

function showMain() {
  if (mainShown || !win || win.isDestroyed()) return;
  // D-07：启动最小化到托盘时不弹主窗，只关启动画面、留在托盘里；
  // 托盘“打开主窗口”会把 suppressShowMain 清掉再调 showMain。
  if (suppressShowMain) {
    try { if (splash && !splash.isDestroyed()) splash.close(); } catch (e) { /* ignore */ }
    splash = null;
    return;
  }
  mainShown = true;
  if (splash && !splash.isDestroyed()) splash.close();
  splash = null;
  win.show();
  win.focus();
}

function scheduleShowMain() {
  // 启动画面至少停留一小段，让「启动 -> 主窗」衔接平稳，不闪烁
  const owner = win;
  const wait = Math.max(0, 850 - (Date.now() - splashBornAt));
  setTimeout(() => { if (win === owner) showMain(); }, wait);
}

const INITIAL_CONSOLE_WAIT_MS = 15000;
function armInitialConsoleTimeout(owner, wc) {
  const current = () => win === owner && !owner.isDestroyed() &&
    view?.webContents === wc && !wc.isDestroyed();
  function dispose() {
    clearTimeout(timer);
    wc.removeListener('did-finish-load', dispose);
    wc.removeListener('destroyed', dispose);
    owner.removeListener('closed', dispose);
  }
  const timer = setTimeout(() => {
    dispose();
    if (!current() || offlineActive) return;
    bootLog('startup.console-timeout', 'waitMs=' + INITIAL_CONSOLE_WAIT_MS);
    // Only reveal the window when the local page paints. The normal
    // did-finish-load path handles it, just like an explicit network failure.
    const failed = () => {
      if (!current()) return;
      bootLog('startup.console-timeout-page-failed');
      if (mainShown || suppressShowMain) return;
      try { dialog.showErrorBox('QFRemote', '启动超时，且无法打开本地重试页。请重新启动；若仍失败，请联系支持。'); } catch (e) { /* ignore */ }
      try { app.quit(); } catch (e) { /* ignore */ }
    };
    try { showOfflinePage(false, 'startup-timeout').catch(failed); }
    catch (e) { failed(); }
  }, INITIAL_CONSOLE_WAIT_MS);
  wc.once('did-finish-load', dispose);
  wc.once('destroyed', dispose);
  owner.once('closed', dispose);
}

function createSplash() {
  splashBornAt = Date.now();
  const splashSize = clampSizeToWorkArea(520, 360);
  splash = new BrowserWindow({
    width: splashSize.width,
    height: splashSize.height,
    frame: false,
    resizable: false,
    movable: false,
    center: true,
    show: true,
    backgroundColor: windowBgColor(),
    backgroundMaterial: windowBackgroundMaterial(),
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  splash.loadFile(path.join(__dirname, 'splash.html'), { query: { v: app.getVersion(), t: currentTheme() } });
  viewRegistry.register('splash', splash, { kind: 'window' }); // S-001
  splash.on('closed', () => viewRegistry.unregister('splash'));
  if (PREVIEW === 'splash') {
    splash.webContents.once('did-finish-load', () => setTimeout(captureSplashPreview, 700));
  }
}

function validBounds(b) {
  if (!b || typeof b.width !== 'number' || b.width < 900 || b.height < 600) return null;
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const onScreen = screen.getAllDisplays().some(dsp => {
    const a = dsp.workArea;
    return cx >= a.x - 80 && cx <= a.x + a.width + 80 && cy >= a.y - 40 && cy <= a.y + a.height + 80;
  });
  return onScreen ? b : null;
}

// 窗口尺寸收口（2.3.0 适配）：任何窗口都不许比所在显示器的可用区更大——
// 小屏（800×600/720p）、高 DPI 缩放后可用区变小（如 720p@150% 只剩约
// 853×480 DIP）、窗口尺寸是从更大的屏幕存下来的，这三种情况都会把窗口
// 顶出屏幕。取不到显示器信息时原样返回，绝不因此打不开窗。
function clampSizeToWorkArea(width, height, refPoint) {
  try {
    const dsp = refPoint ? screen.getDisplayNearestPoint(refPoint) : screen.getPrimaryDisplay();
    const wa = dsp.workArea;
    return { width: Math.min(width, wa.width), height: Math.min(height, wa.height), workArea: wa };
  } catch (e) { return { width, height, workArea: null }; }
}

let saveBoundsTimer = null;
function persistBounds() {
  if (PREVIEW || !win) return;
  clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    settings.windowMaximized = win.isMaximized();
    if (!win.isMaximized() && !win.isFullScreen()) settings.windowBounds = win.getBounds();
    saveSettings();
  }, 400);
}

// 中继选路选中的会话源（openSession 选路成功后登记，closeSession 清）：
// tier-2/3 中继主机不在 ALLOWED_HOST 内，会话视图导航须放行选中中继
// 的 origin（只认 https 且 origin 精确相等；未选中时为空串不放行）。
let sessionRelayOrigin = '';
function isTargetUrl(raw) {
  try {
    const u = new URL(raw);
    if (typeof isolationBootStop !== 'undefined' && isolationBootStop) return false;
    if (typeof useIso !== 'undefined' && useIso) {
      if (baseUrls.approveNavigation(raw, isoBoot)) return true;
      return !!sessionRelayOrigin && u.protocol === 'https:' && u.origin === sessionRelayOrigin;
    }
    if (u.hostname === ALLOWED_HOST && ALLOWED_PORTS.includes(u.port)) return true;
    return !!sessionRelayOrigin && u.protocol === 'https:' && u.origin === sessionRelayOrigin;
  } catch (e) { return false; }
}

// ---------- F-08：IPC sender 来源统一校验（GPT 第二轮审计 F-08，P2） ----------
// 此前 59 处 ipcMain.handle/on 只认 channel 名、不认 sender：任意拿到
// bridge 的渲染进程（控制台页 XSS、被导航到外站的视图、注入的 iframe）
// 都能调 qf-gate-claim / qf-license-bind / qf-admin-open 等敏感通道。
// 此后全部 IPC 注册走 trustedHandle/trustedOn（本文件再无裸 ipcMain.
// handle/on，见 test/ipc-sender-test.js 静态断言），逐条过
// ipc-trust.js 的 assertTrustedSender：sender 存活、主框架、sender URL
// 与能力表一致（本地页＝__dirname 下固定文件绝对路径；控制台页＝自家
// 服务源 https origin 精确集合）、sender 在现存窗口树内且宿主窗口存活。
// 任一不过即 fail-closed：handle 侧抛错（invoke rejected）、on 侧丢弃
// （并置 event.returnValue = undefined，防 sendSync 挂死），记一行
// bootLog('ipc-untrusted', channel)，绝不执行原 handler。校验与日志
// 本身包 try/catch：日志失败不能放行、不能崩溃。
// 附注（2026-11-14 实测结论）：
//  - 初始化顺序：除 toolbarView 是同 tick 内先 loadFile 后 addChildView
//   （loadFile 只发起异步加载，addChildView 紧随其后同步执行，渲染进程
//    在主进程让出当前任务前不可能发 IPC），其余视图一律先 addChildView
//    后加载；独立 BrowserWindow（about/lock/force）构造完成即进
//    getAllWindows。活窗口树检查没有误杀窗口；
//  - 校验在 IPC 分发任务内同步执行，不让出事件循环，导航不能插队改掉
//    正在校验的 frame.url；另有各视图 will-navigate 守门作纵深防御；
//  - 本地页无合法 iframe IPC（devices.html 静态断言无 iframe），
//    parent === null 的主框架要求不会误杀正常调用；
//  - webviewTag / nodeIntegration 全站未开启（默认 false），无通用
//    invoke(channel) 桥，各 preload 只暴露固定函数。
function trustedConsoleOrigins() {
  const origins = new Set();
  const add = (u) => { try { if (u) origins.add(new URL(u).origin); } catch (e) { /* ignore */ } };
  add(((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL))); add(((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.friendsUrl) ? isoBoot.friendsUrl : FRIENDS_URL))); add(((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.chatUrl) ? isoBoot.chatUrl : CHAT_URL))); add(FORUM_URL);
  try { add(svcUrls.extOrigin()); } catch (e) { /* ignore */ }
  try { add(svcUrls.get('friendsUrl')); } catch (e) { /* ignore */ }
  try { add(svcUrls.get('forumUrl')); } catch (e) { /* ignore */ }
  try { add(svcUrls.get('pointsUrl')); } catch (e) { /* ignore */ }
  if (FRIENDS_FALLBACK_URL) add(FRIENDS_FALLBACK_URL);
  return origins;
}
function ipcTrustCtx() {
  return {
    dirname: __dirname,
    platform: process.platform,
    trustedOrigins: trustedConsoleOrigins,
    allWindows: () => { try { return BaseWindow.getAllWindows() || []; } catch (e) { return []; } }
  };
}
function trustedHandle(channel, listener) {
  ipcMain.handle(channel, function (event, ...args) {
    let ok = false;
    try { ok = ipcTrust.assertTrustedIpcSender(event, channel, ipcTrustCtx()); } catch (e) { ok = false; }
    if (!ok) {
      try { bootLog('ipc-untrusted', channel); } catch (e) { /* ignore */ }
      throw new Error('untrusted IPC sender');
    }
    // S-020：高危 IPC 另过参数校验（类型／长度／枚举／路径／数字范围），
    // 不过即 fail-closed（handle 侧抛错），绝不执行原 handler；校验器
    // 本身抛错也按不过处理，绝不 fail-open。
    let argsOk = false;
    try { argsOk = ipcTrust.validateIpcArgs(channel, args).ok; } catch (e) { argsOk = false; }
    if (!argsOk) {
      try { bootLog('ipc-bad-args', channel); } catch (e) { /* ignore */ }
      throw new Error('invalid IPC args');
    }
    return listener.call(this, event, ...args);
  });
}
function trustedOn(channel, listener) {
  ipcMain.on(channel, function (event, ...args) {
    let ok = false;
    try { ok = ipcTrust.assertTrustedIpcSender(event, channel, ipcTrustCtx()); } catch (e) { ok = false; }
    if (!ok) {
      try { bootLog('ipc-untrusted', channel); } catch (e) { /* ignore */ }
      try { event.returnValue = undefined; } catch (e) { /* ignore */ }
      return;
    }
    // S-020：高危 IPC 另过参数校验，不过即丢弃（on 侧），不执行原 handler；
    // 校验器本身抛错也按不过处理，绝不 fail-open。
    let argsOk = false;
    try { argsOk = ipcTrust.validateIpcArgs(channel, args).ok; } catch (e) { argsOk = false; }
    if (!argsOk) {
      try { bootLog('ipc-bad-args', channel); } catch (e) { /* ignore */ }
      try { event.returnValue = undefined; } catch (e) { /* ignore */ }
      return;
    }
    return listener.call(this, event, ...args);
  });
}

// ---------- 诊断计数（轻量持久计数，进既有设置存储，供「复制诊断信息」用） ----------
function bumpStat(key) {
  if (!settings.stats || typeof settings.stats !== 'object') settings.stats = {};
  settings.stats[key] = (settings.stats[key] || 0) + 1;
  saveSettings();
}

let offlineDelay = { delay: 0, at: 0, reason: '' };
function showOfflinePage(rethemeOnly, reason = '') {
  offlineActive = true;
  if (!rethemeOnly) { failStreak++; bumpStat('offlineCount'); }
  // 退避：5s -> 10s -> 20s -> 30s 封顶，由断线页倒计时自动再试，用户也可立即重试
  let delay = Math.min(5 * Math.pow(2, Math.max(0, failStreak - 1)), 30);
  if (rethemeOnly && offlineDelay.at) {
    // W-32：主题切换重画断线页时把剩余秒数传回，不重置倒计时。
    const elapsed = Math.floor((Date.now() - offlineDelay.at) / 1000);
    delay = Math.max(1, offlineDelay.delay - elapsed);
  } else {
    offlineDelay = { delay, at: Date.now(), reason };
  }
  return view.webContents.loadFile(path.join(__dirname, 'offline.html'), {
    query: { u: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)), d: String(delay), try: String(failStreak), t: currentTheme(), reason: offlineDelay.reason }
  });
}

function attachViewEvents() {
  const wc = view.webContents;

  wc.setWindowOpenHandler(({ url }) => {
    const lt = licenseMod.licenseNavTarget(url, ALLOWED_HOST);
    if (lt) { openExtPage(lt).catch(() => {}); return { action: 'deny' }; }
    const wt = viewsMod.wrapperTarget(url);
    if (wt) { showView(wt); return { action: 'deny' }; }
    const k = viewsMod.classifyUrl(url, urlCtx());
    if (k && k !== 'console') { showView(k); return { action: 'deny' }; }
    if (isTargetUrl(url)) wc.loadURL(url);
    return { action: 'deny' };
  });
  // 登录页许可入口（16:37 定版）：服务端两行的相对 href 落在直连控制台
  // 源上不可用——拦截导航，改走扩展源壳内打开（与安卓接管点击同口径）。
  wc.on('will-navigate', (event, url) => {
    const lt = licenseMod.licenseNavTarget(url, ALLOWED_HOST);
    if (lt) { event.preventDefault(); openExtPage(lt).catch(() => {}); }
  });

  // 控制台页内点向好友/聊天/论坛的链接（控制台皮肤的「好友」入口等）：
  // 不把控制台视图导航走，改为切到对应的保活视图，控制台状态不丢。
  wc.on('will-navigate', (event, url) => {
    const wt = viewsMod.wrapperTarget(url);
    if (wt) { event.preventDefault(); showView(wt); return; }
    const k = viewsMod.classifyUrl(url, urlCtx());
    if (k && k !== 'console') { event.preventDefault(); showView(k); }
  });

  // 手动退出检测（第二路：页面导航）：跳向 /logout 即视为本人亲手退出
  wc.on('will-navigate', (event, url) => {
    if (autologinMod.isLogoutUrl(url)) handleManualLogout();
  });

  // 整页加载失败 -> 自家断线友好页（只拦主框架、只拦目标主机；
  // -3 是被新导航打断的正常中止，不算失败）
  wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (!isTargetUrl(validatedURL)) return;
    // 好友页打不开且有备选地址时试一次备选（地址备选，不是免密承诺）
    if (validatedURL.startsWith(((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.friendsUrl) ? isoBoot.friendsUrl : FRIENDS_URL))) && FRIENDS_FALLBACK_URL && !friendsFallbackTried) {
      if (typeof useIso !== 'undefined' && useIso && !baseUrls.approveNavigation(FRIENDS_FALLBACK_URL, isoBoot)) {
        showOfflinePage();
        return;
      }
      friendsFallbackTried = true;
      wc.loadURL(FRIENDS_FALLBACK_URL);
      return;
    }
    showOfflinePage();
  });

  wc.on('did-finish-load', () => {
    const url = wc.getURL();
    if (isTargetUrl(url)) {
      offlineActive = false;
      failStreak = 0;
      if (url.startsWith(((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)))) {
        consoleLoaded = true;
        friendsFallbackTried = false;
        checkAdminStatus();
      }
    }
    if (!mainShown && PREVIEW !== 'offline') scheduleShowMain();
    if (PREVIEW === 'offline' && url.startsWith('file:') && url.includes('offline.html')) {
      setTimeout(captureWindowPreview, 900);
    }
    // 自动重新登录/记住账号密码：每页加载完过一遍（函数内自判页面类型）
    processAuthPage().catch(() => {});
    // 聊天静默解锁：落在聊天页时过一遍（函数内自判地址与前置条件）
    maybeChatUnlock(url).catch(() => {});
  });
  // 聊天页保活期间的页内导航也重触发一次静默解锁（L 线补丁二.4）
  wc.on('did-navigate', () => {
    const u2 = wc.getURL();
    if (u2 && u2.startsWith(CHAT_URL_PREFIX)) maybeChatUnlock(u2, wc).catch(() => {});
  });
  // 应用内登录是 SPA 跳转（fetch /qf-login 成功后 location.hash='#home'，
  // 无整页加载）：did-finish-load 不触发，processAuthPage 永远看不到登录成功。
  // 3.0.0 首启触发器根因之二——页内导航（hash/history）也要过一遍检测，
  // 否则 maybeInstallSystemServices 永不跑，LEA 装不上。console 分支内各调用
  // 均有守门（licenseCheckedSession／leaLastNotifiedAccount／
  // systemServicesInstallTried＋每版本设置／devicesLanded），重复触发是廉价空转。
  wc.on('did-navigate-in-page', () => {
    processAuthPage().catch(() => {});
  });
}

// ---------- 缩放（阶梯式，带百分比广播与持久化） ----------
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.0;
function currentZoom() {
  const z = typeof settings.zoomFactor === 'number' ? settings.zoomFactor : 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
}
function broadcastZoom() {
  if (toolbarView) toolbarView.webContents.send('qf-zoom-state', Math.round(currentZoom() * 100));
}
function applyZoom() {
  if (!view) return;
  view.webContents.setZoomFactor(currentZoom());
  for (const k of Object.keys(socialViews)) {
    if (socialViews[k] && !socialViews[k].webContents.isDestroyed()) {
      try { socialViews[k].webContents.setZoomFactor(currentZoom()); } catch (e) { /* ignore */ }
    }
  }
  if (homeView && !homeView.webContents.isDestroyed()) {
    try { homeView.webContents.setZoomFactor(currentZoom()); } catch (e) { /* ignore */ }
  }
  if (devicesView && !devicesView.webContents.isDestroyed()) {
    try { devicesView.webContents.setZoomFactor(currentZoom()); } catch (e) { /* ignore */ }
  }
  if (sessionView && !sessionView.webContents.isDestroyed()) {
    try { sessionView.webContents.setZoomFactor(currentZoom()); } catch (e) { /* ignore */ }
  }
  broadcastZoom();
}
function zoomStep(action) {
  let z = currentZoom();
  if (action === 'in') z = Math.min(ZOOM_MAX, z * 1.1);
  else if (action === 'out') z = Math.max(ZOOM_MIN, z / 1.1);
  else if (action === 'reset') z = 1;
  settings.zoomFactor = Math.round(z * 1000) / 1000;
  saveSettings();
  applyZoom();
}

// ---------- 全屏 / 置顶 ----------
function broadcastFs() {
  if (!win || win.isDestroyed()) return;
  if (desktopFocus && !win.isFullScreen()) {
    exitDesktopFocus(false);
    refreshDesktopChrome();
  }
  if (toolbarView && !toolbarView.webContents.isDestroyed()) toolbarView.webContents.send('qf-fs-state', win.isFullScreen());
}
function toggleFullscreen() {
  if (!win || win.isDestroyed()) return;
  if (!desktopChromeActive()) { win.setFullScreen(!win.isFullScreen()); return; }
  if (desktopFocus) exitDesktopFocus();
  else {
    const ownsFullscreen = !win.isFullScreen();
    desktopFocus = { context: sessionCtx, ownsFullscreen };
    if (ownsFullscreen) {
      try { win.setFullScreen(true); } catch (e) { exitDesktopFocus(false); }
    }
  }
  refreshDesktopChrome();
  focusDesktopContent();
}
function broadcastTop() {
  if (toolbarView && win) toolbarView.webContents.send('qf-top-state', win.isAlwaysOnTop());
}
function toggleTop() {
  if (!win) return;
  const next = !win.isAlwaysOnTop();
  win.setAlwaysOnTop(next);
  settings.alwaysOnTop = next;
  saveSettings();
  broadcastTop();
}

// 快捷键（v1.0.3 补全，挂在内容与工具栏两处，焦点在哪都管用）：
//   F5 刷新页面 / F9 截图 / F10 窗口置顶 / F11 全屏 / Ctrl+加/减/0 缩放
// 选键原则：避开控制台内页（MeshCentral 远程桌面）常用组合——不用 Ctrl+R（远程程序常用）、
// 不用 Ctrl+Shift+S（浏览器截图类占用）、不用 Alt 系（远程窗口菜单键）；F 键排成一列好记。
function attachShortcuts(wc) {
  wc.on('before-input-event', (event, input) => {
    if (desktopWindow.key(wc, event, input)) return;
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') { if (!input.isAutoRepeat) toggleFullscreen(); event.preventDefault(); return; }
    // 只在用户主动进入专注时，本地 Esc 退出专注；普通会话和组合键不截取。
    if (input.key === 'Escape' && desktopFocus && sessionView && desktopChromeActive() &&
        !input.control && !input.meta && !input.alt && !input.shift &&
        (wc === sessionView.webContents || wc === toolbarView.webContents)) {
      event.preventDefault();
      if (!input.isAutoRepeat) toggleFullscreen();
      return;
    }
    if (input.key === 'F5') { const awc = activeWc(); if (awc) awc.reload(); event.preventDefault(); return; }
    if (input.key === 'F9') { doScreenshot(); event.preventDefault(); return; }
    if (input.key === 'F10') { toggleTop(); event.preventDefault(); return; }
    if (input.control || input.meta) {
      if (input.key === '=' || input.key === '+') { zoomStep('in'); event.preventDefault(); }
      else if (input.key === '-') { zoomStep('out'); event.preventDefault(); }
      else if (input.key === '0') { zoomStep('reset'); event.preventDefault(); }
    }
  });
}

function createWindow() {
  // W-03①：幂等——已有未销毁主窗时直接唤起并返回，不建第二个窗口。
  if (win && !win.isDestroyed()) {
    try {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      win.focus();
    } catch (e) { bootLog('createWindow.wake.throw', e && e.stack || String(e)); }
    return true;
  }
  bootLog('createWindow.begin');
  try {
  // These describe a particular window, not the process, after renderer recovery.
  mainShown = false;
  offlineActive = false;
  const saved = PREVIEW ? null : validBounds(settings.windowBounds);
  let bw = saved ? saved.width : 1280;
  let bh = saved ? saved.height : 820;
  let bx = saved ? saved.x : undefined;
  let by = saved ? saved.y : undefined;
  // 尺寸收进所在显示器的可用区、位置随之拉回区内：存档来自更大屏幕、
  // 或当前屏比默认尺寸还小时，窗口不再溢出屏幕（低于最小尺寸时以最小
  // 尺寸为准，那是无边框窗的硬下限，见 clamp 后 Math.max 一行）。
  try {
    const wa = (saved
      ? screen.getDisplayNearestPoint({ x: Math.round(saved.x + saved.width / 2), y: Math.round(saved.y + saved.height / 2) })
      : screen.getPrimaryDisplay()).workArea;
    bw = Math.max(900, Math.min(bw, wa.width));
    bh = Math.max(600, Math.min(bh, wa.height));
    if (bx !== undefined) bx = Math.min(Math.max(bx, wa.x), Math.max(wa.x, wa.x + wa.width - bw));
    if (by !== undefined) by = Math.min(Math.max(by, wa.y), Math.max(wa.y, wa.y + wa.height - bh));
  } catch (e) { /* 取不到显示器信息时按原尺寸/位置开窗 */ }
  win = new BaseWindow({
    width: bw,
    height: bh,
    x: bx,
    y: by,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    title: 'QFRemote',
    backgroundColor: windowBgColor(),
    backgroundMaterial: windowBackgroundMaterial(),
    icon: path.join(__dirname, 'build', 'icon.png'),
    show: false
  });
  if (saved && settings.windowMaximized) win.maximize();
  if (!PREVIEW && settings.alwaysOnTop) win.setAlwaysOnTop(true);

  toolbarView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'toolbar-preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  desktopToolbarReady = false;
  const chromeOwner = toolbarView;
  const windowOwner = win;
  // 仅向本窗的工具栏报告实测状态。启动可能已最大化，系统双击、贴靠和恢复也不经过按钮。
  function publishMaximized() {
    if (!desktopToolbarReady || win !== windowOwner || toolbarView !== chromeOwner ||
        windowOwner.isDestroyed() || chromeOwner.webContents.isDestroyed()) return;
    chromeOwner.webContents.send('qf-main-maximized', windowOwner.isMaximized());
  }
  for (const event of ['maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen']) {
    windowOwner.on(event, publishMaximized);
  }
  toolbarView.webContents.on('did-finish-load', () => {
    if (toolbarView !== chromeOwner) return;
    desktopToolbarReady = true;
    publishMaximized();
    broadcastAdmin();
    applyViewVisibility();
    broadcastViewState();
  });
  toolbarView.webContents.on('render-process-gone', () => {
    if (toolbarView !== chromeOwner) return;
    desktopToolbarReady = false;
    applyViewVisibility();
  });
  toolbarView.webContents.loadFile(path.join(__dirname, 'toolbar.html'), { query: { t: currentTheme() } });
  win.contentView.addChildView(toolbarView);
  viewRegistry.register('toolbar', toolbarView, { parent: win.contentView }); // S-001

  const ses = session.fromPartition(testPolicy.consolePartition());
  permissionPolicy.installPermissionPolicy(ses); // S-003：新 session 创建时自动安装
  consoleSes = ses;
  watchThemeSelection(ses);
  // 会话 cookie 有变动就及时刷盘：崩溃/强退也不丢登录态（自动恢复第一顺位）
  try { ses.cookies.on('changed', () => scheduleCookieFlush()); } catch (e) { /* ignore */ }
  // 手动退出检测（第一路：会话请求拦截，/logout 请求一出就记下）
  if (PREVIEW !== 'offline') {
    try {
      ses.webRequest.onBeforeRequest({ urls: ['*://' + ALLOWED_HOST + '/logout*'] }, (details, cb) => {
        handleManualLogout();
        cb({});
      });
    } catch (e) { /* ignore */ }
    // 登录成功检测（第三路：/qf-login 响应头一到就调度补跑）——见
    // shouldScheduleLoginNotifyCheck。页内导航登录不产生
    // did-navigate-in-page 时，此路兜底让 processAuthPage 看到登录。
    try {
      ses.webRequest.onHeadersReceived({ urls: ['*://' + ALLOWED_HOST + '/qf-login*'] }, (details, cb) => {
        // r8 登录 #1（2026-11-11）：任何 /qf-login POST 回包都意味着一次凭据提交，
        // 其响应头可能刚下发新会话 cookie——打戳供 processAuthPage 登录分支守门，
        // 500ms/2500ms/8000ms 补跑撞上登录进行中时不得清 cookie（见登录分支守门注释）。
        try { if (details && details.method === 'POST') { lastLoginPostAt = Date.now(); clearAccountPresentation(); stopDesktopWindow(); } } catch (e) { /* ignore */ }
        try { if (shouldScheduleLoginNotifyCheck(details)) scheduleLoginNotifyCheck(); } catch (e) { /* ignore */ }
        // 只观察不改头：原样透传响应头（部分 Electron 版本上 cb({}) 可能清空头）。
        cb({ responseHeaders: details.responseHeaders });
      });
    } catch (e) { /* ignore */ }
  }
  // 2.3.2 版本头（网页侧出口）：控制台/好友/聊天/扩展页等经本会话发往
  // 自家服务的页面请求统一带 x-qf-client-version。只认自家主机与
  // svc-urls 解析出的自家服务源，绝不给第三方地址带头。
  try {
    ses.webRequest.onBeforeSendHeaders({ urls: ['https://*/*'] }, (details, cb) => {
      try {
        const u = new URL(details.url);
        let self = false;
        if (typeof useIso !== 'undefined' && useIso) {
          self = baseUrls.approveNavigation(details.url, isoBoot) || baseUrls.approveServiceRequest(details.url, isoBoot);
        } else {
          self = (u.hostname === ALLOWED_HOST);
        if (!self) {
          const origins = new Set();
          try { origins.add(new URL(svcUrls.extOrigin()).origin); } catch (e) { /* ignore */ }
          try { origins.add(new URL(svcUrls.get('pointsUrl')).origin); } catch (e) { /* ignore */ }
          try { origins.add(new URL(svcUrls.get('forumUrl')).origin); } catch (e) { /* ignore */ }
          try { origins.add(new URL(svcUrls.get('friendsUrl')).origin); } catch (e) { /* ignore */ }
          self = origins.has(u.origin);
        }
        }
        if (self) {
          const h = Object.assign({}, details.requestHeaders);
          clientVersion.withClientVersion(h);
          cb({ requestHeaders: h });
          return;
        }
      } catch (e) { /* 解析失败照常放行、不带头 */ }
      cb({ requestHeaders: details.requestHeaders });
    });
  } catch (e) { /* ignore */ }
  // 仅预览自检用：本地拦截目标请求，人为制造整页加载失败，
  // 走真实的 did-fail-load -> 断线友好页路径出渲染图（生产环境无此逻辑）
  if (PREVIEW === 'offline') {
    ses.webRequest.onBeforeRequest({ urls: [((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)) + '*'] }, (details, cb) => cb({ cancel: true }));
  }
  view = new WebContentsView({
    webPreferences: { session: ses, contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  view.setBackgroundColor(contentBg()); // 内容还没画出来时先垫主题底色，杜绝白屏闪烁
  win.contentView.addChildView(view);
  viewRegistry.register('console', view, { parent: win.contentView }); // S-001

  view.webContents.on('render-process-gone', handleRenderProcessGone);
  attachViewEvents();
  attachShortcuts(view.webContents);
  attachShortcuts(toolbarView.webContents);
  applyZoom();

  win.on('resize', () => { layout(); persistBounds(); });
  win.on('move', persistBounds);
  win.on('hide', stopDesktopWindow);
  win.on('focus', () => { if (desktopChromeActive()) broadcastViewState(); });
  win.on('blur', () => { if (desktopChromeActive()) broadcastViewState(); });
  win.on('maximize', persistBounds);
  win.on('unmaximize', persistBounds);
  win.on('enter-full-screen', broadcastFs);
  win.on('leave-full-screen', broadcastFs);
  win.on('close', (event) => {
    if (!PREVIEW && win && !win.isDestroyed()) {
      settings.windowMaximized = win.isMaximized();
      if (!win.isMaximized() && !win.isFullScreen()) settings.windowBounds = win.getBounds();
      saveSettings();
    }
    // D-07：点 X 最小化到托盘（显式开关；未定过时首次弹一次明确选择，
    // 不学 Joplin 的不声不响默认进托盘）；真正退出（托盘“退出”/before-quit）
    // 时 appQuitting 为真，不再拦截。
    if (!PREVIEW && !appQuitting && win && !win.isDestroyed() && event) {
      const t = trayManager.traySettings(settings);
      if (t.closeToTray) { event.preventDefault(); win.hide(); return; }
      if (!t.closeToTrayDecided) {
        const choice = dialog.showMessageBoxSync({
          type: 'question', title: 'QFRemote',
          message: '关闭 QFRemote 时，是最小化到托盘、还是完全退出？',
          detail: '最小化到托盘后，程序仍在后台运行，可从托盘图标重新打开。',
          buttons: ['最小化到托盘', '完全退出'], defaultId: 0, cancelId: 1, noLink: true
        });
        settings.tray = Object.assign({}, settings.tray, { closeToTray: choice === 0, enabled: true });
        saveSettings();
        if (choice === 0) { ensureTray(); event.preventDefault(); win.hide(); }
      }
    }
  });
  win.on('closed', () => {
    clearAccountTheme();
    stopDesktopWindow();
    bootLog('mainWindow.closed');
    desktopToolbarReady = false;
    exitDesktopFocus(false);
    // W-22：主窗关闭后停掉看护/探活/积分心跳定时器，不空转；变量置空以便重建窗时重起。
    try { if (watchdog) { watchdog.stop(); watchdog = null; } } catch (e) { /* ignore */ }
    if (probeTimer) { clearInterval(probeTimer); probeTimer = null; }
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (preloadTimer) { clearTimeout(preloadTimer); preloadTimer = null; }
    // S-001：timer/watchers 已停，再逐个释放已登记视图（先 removeChildView
    // 再 webContents.close()），临时窗口走同一 disposer；失败只记日志。
    try { const r = viewRegistry.disposeAll(); bootLog('mainWindow.views-disposed', JSON.stringify(r)); } catch (e) { /* ignore */ }
    win = null; view = null; toolbarView = null; socialViews.friends = null; socialViews.chat = null; socialViews.forum = null; homeView = null; gateView = null; extBarView = null; devicesView = null; sessionView = null; sessionBarView = null;
  });

  if (PREVIEW === 'main' || PREVIEW === 'update') {
    view.webContents.loadFile(path.join(__dirname, 'loading.html'), { query: { t: currentTheme() } });
    win.show();
    mainShown = true;
    if (PREVIEW === 'update') {
      // 更新自测：等自动检查出结果 -> 开关于面板截图 -> 驱动点「下载更新」-> 下完核对后截图
      setTimeout(runUpdatePreviewFlow, 800);
    } else {
      let ready = 0;
      const onReady = () => { if (++ready >= 2) setTimeout(captureWindowPreview, 2600); }; // 等探活出结果再截，状态灯才是真实状态
      toolbarView.webContents.once('did-finish-load', onReady);
      view.webContents.once('did-finish-load', onReady);
      setTimeout(() => captureWindowPreview(), 6000); // 兜底
    }
  } else {
    if (PREVIEW !== 'offline') createSplash();
    else { win.show(); mainShown = true; }
    if (PREVIEW) setTimeout(() => { if (win === windowOwner) showMain(); }, INITIAL_CONSOLE_WAIT_MS);
    setTimeout(() => { if (PREVIEW === 'offline') { captureWindowPreview(); } }, 25000);
    if (!PREVIEW) {
      // D-08：界面先出、数据后到——控制台立即首载，启动恢复（探活持久
      // 会话/静默直提）在后台并行跑，不再串行堵住首载；启动画面盖住窗口，
      // 静默登录完成前登录页不会闪给用户（processAuthPage 仍会兜底裁定）。
      if (view && !view.webContents.isDestroyed()) {
        armInitialConsoleTimeout(windowOwner, view.webContents);
        if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(isoBoot.consoleUrl);
        else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(CONSOLE_URL);
      }
      if (!safeMode) startupAuthFlow().catch(() => {});
    } else {
      if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(isoBoot.consoleUrl);
      else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(CONSOLE_URL);
    }
  }

  layout();
  startWatchdog();
  // D-08：探活与积分心跳是 deferred 阶段，窗口建好 2 秒后再起，不在启动
  // 关键路径上发网络请求；安全模式下心跳停掉、探活保留（只做状态显示）。
  setTimeout(() => { startProbeLoop(); if (!safeMode) startPointsHeartbeat(); }, 2000);
  bootLog('createWindow.done');
  return true;
  } catch (e) {
    bootLog('createWindow.throw', e && e.stack || String(e));
    win = null; view = null; toolbarView = null;
    return false;
  }
}

// RC-04：重连状态广播——工具栏状态行与托盘菜单首行共用同一 payload
// { state, attempt, maxAttempts }；旧版只认字符串的接收方仍兼容（见
// toolbar.html onStatus：字符串与对象都接受）。
function broadcastConnStatus(state, info) {
  const payload = Object.assign({ state: state }, info || {});
  if (toolbarView && !toolbarView.webContents.isDestroyed()) {
    // 到顶事件本身不带次数。只取同一时刻已停止、未取消且确已用满的只读计数。
    if (state === 'reconnect-failed' && !info) {
      try {
        const snap = watchdog && watchdog.getAttemptInfo();
        if (snap && snap.stopped === true && snap.cancelled === false &&
            Number.isSafeInteger(snap.attempt) && snap.attempt > 0 && snap.attempt === snap.maxAttempts) {
          payload.attempt = snap.attempt;
          payload.maxAttempts = snap.maxAttempts;
        }
      } catch (_) { /* 即便计数不可用，仍广播失败状态。 */ }
    }
    toolbarView.webContents.send('qf-conn-status', payload);
  }
}

// D-07 托盘接线（tray-manager.js）：回调与创建。ensureTray 幂等：
// 已有 live 实例时只刷新状态，不重建（图标不闪）；实例被销毁
// （如 Explorer 重启）时才重建，保证图标唯一。
function trayCallbacks() {
  return {
    onShow: () => {
      suppressShowMain = false;
      try {
        if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
        else createWindow();
      } catch (e) { /* ignore */ }
    },
    onReconnect: () => {
      try {
        if (view && !view.webContents.isDestroyed()) {
          if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(isoBoot.consoleUrl);
          else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(CONSOLE_URL);
        }
      } catch (e) { /* ignore */ }
    },
    onOpenLog: () => { try { shell.openPath(bootLogPath()); } catch (e) { /* ignore */ } },
    onCheckUpdate: () => { runUpdateCheck(5000).catch(() => {}); },
    onAbout: () => { try { openAbout(); } catch (e) { /* ignore */ } },
    onQuit: () => { appQuitting = true; try { app.quit(); } catch (e) { /* ignore */ } }
  };
}
function ensureTray() {
  const t = trayManager.traySettings(settings);
  if (!t.enabled && !t.closeToTray && !t.minimizeToTray) return false;
  if (!trayMgr) trayMgr = trayManager.createTrayManager(require('electron'), { iconPath: path.join(__dirname, 'build', 'icon.png') });
  // setStatus 在没有 live 图标时也保留最新文案，首次创建和重建不会闪出旧状态。
  syncTrayStatus();
  if (trayMgr.isAlive()) return true;
  const r = trayMgr.ensureTray(trayCallbacks());
  if (r.created) bootLog('tray.created', r.reason);
  else bootLog('tray.create-failed', r.reason);
  return r.created;
}
let lastTrayEvent = '';
function syncTrayStatus(state) {
  try {
    if (state) lastTrayEvent = state;
    if (!trayMgr) return;
    // 普通服务器检测不能证明重连成功。看护可在一次停止后静默清零，
    // 因而以当前轮次为准，只用最后一次事件区分次数耗尽和主动停手。
    const attempt = watchdog?.getAttemptInfo();
    let label = trayManager.probeLabel(lastProbe);
    if (watchdog?.isReconnecting()) label = '重连中';
    else if (attempt?.stopped) {
      label = attempt.cancelled ? '重连已取消'
        : lastTrayEvent === 'reconnect-failed' ? '重连失败' : '重连已停';
    }
    trayMgr.setStatus(label, trayCallbacks());
  } catch (e) { /* ignore */ }
}

// RC-04 票据恢复层（L1 票据规范 v1）：票据只存本模块内存（见
// reconnect-ticket.js），不落盘、不进设置、不进日志（日志只记
// resume 前 8 位与 Key id）。request 走 extRequest（带控制台会话
// cookie，/issue 接受控制台会话鉴权；/resume 以票据本身为 bearer）。
// 服务端 /reconnect/* 端点尚未实现（规范 §7 后续项）时 issue/resume
// 一律 404 → unavailable，票据层静默退回点击重连，不阻塞、不报错。
const reconnectTicketStore = reconnectTicketMod.createReconnectTicketStore({
  baseUrl: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)),
  request: (method, url, body) => extRequest(method, url, body),
  log: (msg) => bootLog(msg)
});

// RC-03/07/08/09/10 画面与传输协议客户端（QF-VIDEO/RELAY/STREAM/
// QUALITY/REC-1 规范 v1）：登录成功后创建，会话级实例；request 走
// extRequest（带控制台会话 cookie），下载走 extRequestRaw（原始字节）。
// 创建时不发任何网络请求、不启动任何定时器；探针与录制不自动启动
//（测量值与事件捕获埋点不在壳内，须会话层显式传入）；会话绑定在
// openSession、解绑在 closeSession/登出（见 qf-protocol.js 文件头）。
const qfProtocol = qfProtocolMod.createQfProtocolClients({
  baseUrl: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)),
  request: (method, url, body) => extRequest(method, url, body),
  requestRaw: (method, url, headers) => extRequestRaw(method, url, headers),
  log: (msg) => bootLog(msg)
});

// 会话层接线（2026-12-13 补做⑧）：中继选路定会话基址、画质探针真实
// 测量采样（对自家源 release.json 计时，retries=0 不重试掩盖丢包）、
// 录像 start/按键与 frame-marker 埋点。启停在 openSession/closeSession。
const sessionWiring = sessionWiringMod.createSessionWiring({
  qfProtocol,
  probeUrl: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)) + 'release.json',
  request: (method, url, body) => extRequest(method, url, body, { retries: 0 }),
  log: (msg) => bootLog(msg)
});

// 登录成功后申领一张重连票据（best-effort，不阻塞登录）：无会话 id
// 时先开新会话（session_id 由客户端生成，规范 §1）；无本机设备 id
// 时跳过（不编假 id 上报）。失败只记 bootLog，票据缺失不影响使用。
async function refreshReconnectTicketAfterLogin() {
  try {
    if (!reconnectTicketStore.getSessionId()) reconnectTicketStore.startSession();
    let deviceId = null;
    try { deviceId = await resolveOwnNodeId(); } catch (e) { deviceId = null; }
    if (!deviceId) { bootLog('ticket.issue-skip', 'no-device-id'); return; }
    const r = await reconnectTicketStore.ensureTicket({ deviceId });
    bootLog('ticket.issue', r.ok ? 'ok ' + reconnectTicketStore.describeForLog()
      : 'fail kind=' + r.kind + ' code=' + (r.code || ''));
  } catch (e) { bootLog('ticket.issue-throw', e && e.message || String(e)); }
}

// watchdog 每次点击“连接”前的票据恢复尝试：已有可用票据时直接 resume，
// 无票据时先试领一张再 resume。凭据类（吊销/过期/重放/换绑/授权撤销）
// 即停（{ stop:true }，watchdog 报 reconnect-stopped，不再点按钮）；
// 其余（成功／无票据／网络失败／端点未实现）一律继续点按钮——票据层
// 是加法，不阻塞原有重连路径。resolveOwnNodeId 只在无可用票据时跑
// （有票据时不为领票多做一次设备模型探针）。
async function ticketResumeBeforeReconnect() {
  try {
    if (reconnectTicketStore.hasUsableTicket()) {
      const r = await reconnectTicketStore.attemptResume({});
      if (r.ok) { bootLog('ticket.resume-ok', reconnectTicketStore.describeForLog()); return { proceed: true, resumed: true }; }
      if (r.kind === 'credential') {
        stopDesktopWindow();
        bootLog('ticket.resume-credential-stop', r.code || '');
        return { stop: true, kind: 'credential', code: r.code || 'QFR_API_KEY_REVOKED', reason: 'ticket-credential' };
      }
      return { proceed: true };
    }
    let deviceId = null;
    try { deviceId = await resolveOwnNodeId(); } catch (e) { deviceId = null; }
    const r = await reconnectTicketStore.attemptResume(deviceId ? { deviceId } : {});
    if (r.ok) { bootLog('ticket.resume-ok', reconnectTicketStore.describeForLog()); return { proceed: true, resumed: true }; }
    if (r.kind === 'credential') {
      stopDesktopWindow();
      bootLog('ticket.resume-credential-stop', r.code || '');
      return { stop: true, kind: 'credential', code: r.code || 'QFR_API_KEY_REVOKED', reason: 'ticket-credential' };
    }
    return { proceed: true };
  } catch (e) { return { proceed: true }; }
}

// 重连恢复后：工具栏 Toast“已恢复连接”（规范 §5.2），并为同一会话
// 续领一张新票据（resume 成功时旧票据已消费；纯点击恢复时复用旧票据）。
function ticketRecoveredToastAndReissue() {
  try {
    if (toolbarView && !toolbarView.webContents.isDestroyed()) {
      toolbarView.webContents.send('qf-shot-feedback', { ok: true, text: '已恢复连接' });
    }
  } catch (e) { /* ignore */ }
  refreshReconnectTicketAfterLogin().catch(() => {});
}

function startWatchdog() {
  if (PREVIEW || watchdog) return;
  // W-17：看护盯「当前活动视图」（控制台/会话），会话视图断线同样自动重连。
  watchdog = createWatchdog(() => activeWc(), {
    enabled: () => !!activeWc() && !offlineActive && (activeKey() === 'session' || activeKey() === 'console'),
    maxAttempts: 5,
    onStatus: (state, info) => { broadcastConnStatus(state, info); syncTrayStatus(state); },
    onAttempt: (info) => { broadcastConnStatus('reconnecting', info); },
    onReconnect: () => bumpStat('watchdogReconnectCount'),
    onBeforeReconnect: () => ticketResumeBeforeReconnect(),
    onRecovered: () => ticketRecoveredToastAndReissue(),
    log: (msg) => { if (process.env.QFREMOTE_DEBUG) console.log('[watchdog]', msg); }
  });
  watchdog.start();
}

// RC-04：工具栏“取消重连”按钮（qf-reconnect-cancel，toolbar.html 状态行）。
trustedOn('qf-reconnect-cancel', () => {
  try { if (watchdog) watchdog.cancel(); } catch (e) { /* ignore */ }
});

// ---------- 服务器探活（工具栏状态灯与关于面板的数据来源） ----------
// 只做一件事：定时向自家正式域名源发一个不带任何凭据的 HTTPS GET，看它
// 回不回、回什么状态码。2026-10-29 发版前审计 J-2 定案：探活改走正式域名
// 源（app.qfremote.top 的 release.json，Let's Encrypt 正规证书、Node 默认
// 校验），不再对自签直连源关闭证书校验——探活不发送数据、不参与任何信任
// 决策；真正的控制台页面始终走外壳顶部的证书校验（只认 ALLOWED_HOST 的
// ALLOWED_PORTS 两个自家地址）。
let lastProbe = { state: 'checking', ok: null, at: null, detail: '尚未检测', ms: null };
let probeTimer = null;
let probeInFlight = false;
function broadcastProbe() {
  if (toolbarView && !toolbarView.webContents.isDestroyed()) {
    toolbarView.webContents.send('qf-probe-state', lastProbe);
  }
  // 托盘与菜单使用同一状态投影；设备会话状态不由服务器探活推断。
  syncTrayStatus();
}
function runProbe() {
  if (probeInFlight) return Promise.resolve(lastProbe);
  probeInFlight = true;
  const prev = lastProbe;
  lastProbe = { state: 'checking', ok: prev.ok, at: prev.at, detail: '检测中…', ms: null };
  broadcastProbe();
  const started = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok, detail) => {
      if (done) return;
      done = true;
      probeInFlight = false;
      lastProbe = { state: ok ? 'ok' : 'bad', ok, at: new Date().toISOString(), detail, ms: Date.now() - started };
      broadcastProbe();
      resolve(lastProbe);
    };
    try {
      const probeTarget = ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.probeUrl) ? isoBoot.probeUrl : PROBE_URL));
      if (!probeTarget) { finish(false, '隔离配置不可用，已停止启动'); return; }
      const probeOrigin = new URL(probeTarget).origin;
      const doGet = (url, followed) => {
        const req = https.get(url, { timeout: 6000, headers: clientVersion.clientVersionHeaders() }, (res) => {
          // W-25：只有 200 才算正常；3xx 跟随一次（限可信 origin）后再判；
          // 4xx/5xx 均算 bad 并把状态码写进 detail。
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && !followed) {
            let next = null;
            try { next = new URL(res.headers.location, url); } catch (e) { next = null; }
            res.resume();
            if (next && next.origin === probeOrigin) { doGet(next.toString(), true); return; }
            finish(false, '服务器异常（HTTP ' + res.statusCode + '）');
            return;
          }
          res.resume();
          if (res.statusCode === 200) finish(true, '服务器响应正常（HTTP 200）');
          else finish(false, '服务器异常（HTTP ' + res.statusCode + '）');
        });
        req.on('timeout', () => req.destroy(new Error('连接超时')));
        req.on('error', (e) => finish(false, '无法连接：' + (e.code || e.message)));
      };
      doGet(probeTarget, false);
    } catch (e) { finish(false, '无法连接：' + e.message); }
  });
}
function startProbeLoop() {
  if (probeTimer) return;
  runProbe();
  probeTimer = setInterval(runProbe, 60000);
}

// ---------- 扩展服务（积分 / 站长管理，v2.2.0） ----------
// 会话 cookie 取自控制台所在的 persist 会话分区（控制台页就跑在这个分区里）；
// 请求只发往 svc-urls 解析出的自家服务地址，失败一律安静忽略，不弹窗不打断。
function consoleSession() { const s = session.fromPartition(testPolicy.consolePartition()); permissionPolicy.installPermissionPolicy(s); return s; }
// DS-4（M-C 中组，DS-REVIEW §3.4）：只发目标 URL 域/路径下有效的 cookie——
// 整罐不分域发给白名单子域会绕过同源边界。过滤逻辑在 svc-urls.js
// （filterCookiesForUrl，纯函数可单测），此处只传目标地址。
async function getConsoleCookieHeader(urlStr) {
  try {
    const cookies = await consoleSession().cookies.get({});
    return svcUrlsMod.cookiesHeaderForUrl(cookies, urlStr);
  } catch (e) { return ''; }
}
async function extRequest(method, urlStr, bodyObj, opts) {
  // opts.noCookie：不附会话 cookie（许可领取的无会话核验入口专用——体里
  // 带账号＋密码只核验不签发登录态，契约 §7.5.3；其余调用口径不变）。
  // opts.retries：显式重试次数（见 ext-retry.js；GET 默认 1、POST 默认 0）。
  const cookie = (opts && opts.noCookie) ? '' : await getConsoleCookieHeader(urlStr);
  let u;
  try { u = new URL(urlStr); } catch (e) { return { status: 0, json: null, text: '' }; }
  // 2026-10-29 审计 J-2 定案：本通道承载会话 Cookie 与密钥领取核验，只许
  // https 且走 Node 默认证书校验，不再关闭校验、不接受 http 目标。
  if (u.protocol !== 'https:') { return { status: 0, json: null, text: '' }; }
  // 隔离包按获准的完整 HTTPS 源（协议、域名、端口）拒绝；正式包仍只走原主机白名单。
  // 证书仍用 Node 默认校验，不在这里放行。
  if (typeof isolationBootStop !== 'undefined' && isolationBootStop) { return { status: 0, json: null, text: '' }; }
  if (typeof useIso !== 'undefined' && useIso) {
    if (!svcUrlsMod.isAllowedSvcOrigin(urlStr, isoBoot.approvedServiceOrigins)) {
      try { bootLog('extRequest.rejected-origin', u.origin); } catch (e) { /* ignore */ }
      return { status: 0, json: null, text: '' };
    }
  } else if (!svcUrlsMod.isAllowedSvcHost(urlStr)) {
    bootLog('extRequest.rejected-host', u.hostname);
    return { status: 0, json: null, text: '' };
  }
  const lib = u.protocol === 'https:' ? https : http;
  const body = bodyObj ? JSON.stringify(bodyObj) : null;
  // 2.3.2：自家服务统一版本头（许可/积分/站长/论坛 SSO/子服务登出全走此出口）
  const headers = clientVersion.clientVersionHeaders();
  if (cookie) headers.Cookie = cookie;
  if (body) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(body); }
  // DS-8（低）：单次请求仍是 8 秒超时；无 HTTP 响应（超时/断网）时由
  // ext-retry.js 做有界重试（GET 默认补 1 次、POST 默认不补、调用方
  // 按幂等性显式 opt-in）；收到任何 HTTP 状态码即服务器已回答，不重试。
  const requestOnce = () => new Promise((resolve) => {
    let timedOut = false;
    const req = lib.request(u, { method, headers, timeout: 8000 }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* ignore */ }
        resolve({ status: res.statusCode, json, text });
      });
      res.on('error', () => resolve({ status: 0, json: null, text: '', timeout: timedOut }));
    });
    req.on('timeout', () => { timedOut = true; req.destroy(); });
    req.on('error', () => resolve({ status: 0, json: null, text: '', timeout: timedOut }));
    if (body) req.write(body);
    req.end();
  });
  return extRetryMod.requestWithRetry(requestOnce, opts, method);
}
// 原始字节请求（extRequest 的二进制版，供文件/录像下载用）：extRequest
// 只回 utf8 文本，二进制经它会损坏。与 extRequest 同口径——只许 https、
// 主机白名单、附控制台会话 cookie、Node 默认证书校验；8 秒超时、无重试
//（续传由调用方经 Range/分片状态机做，不在传输层重试）。返回
// { status, headers, body: Buffer }；失败返回 { status: 0, headers: {}, body: Buffer.alloc(0) }。
async function extRequestRaw(method, urlStr, headers) {
  const cookie = await getConsoleCookieHeader(urlStr);
  let u;
  try { u = new URL(urlStr); } catch (e) { return { status: 0, headers: {}, body: Buffer.alloc(0) }; }
  if (u.protocol !== 'https:') { return { status: 0, headers: {}, body: Buffer.alloc(0) }; }
  if (typeof isolationBootStop !== 'undefined' && isolationBootStop) { return { status: 0, headers: {}, body: Buffer.alloc(0) }; }
  if (typeof useIso !== 'undefined' && useIso) {
    if (!svcUrlsMod.isAllowedSvcOrigin(urlStr, isoBoot.approvedServiceOrigins)) {
      try { bootLog('extRequest.rejected-origin', u.origin); } catch (e) { /* ignore */ }
      return { status: 0, headers: {}, body: Buffer.alloc(0) };
    }
  } else if (!svcUrlsMod.isAllowedSvcHost(urlStr)) {
    bootLog('extRequest.rejected-host', u.hostname);
    return { status: 0, headers: {}, body: Buffer.alloc(0) };
  }
  const reqHeaders = clientVersion.clientVersionHeaders();
  if (cookie) reqHeaders.Cookie = cookie;
  if (headers && typeof headers === 'object') {
    for (const k of Object.keys(headers)) reqHeaders[k] = headers[k];
  }
  return new Promise((resolve) => {
    const req = https.request(u, { method, headers: reqHeaders, timeout: 8000 }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers || {}, body: Buffer.concat(chunks) }));
      res.on('error', () => resolve({ status: 0, headers: {}, body: Buffer.alloc(0) }));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ status: 0, headers: {}, body: Buffer.alloc(0) }));
    req.end();
  });
}
// 积分心跳：每 60 秒一次，只在主窗口在、控制台已加载时发。
// 2.3.1：心跳响应带 forceLogout 信号（契约 §7.5.7，转赠领取后原主人
// 即时强制下线）时立即执行登出＋落 G1 拦截，不许延迟到下次冷启动。
let heartbeatTimer = null;
function startPointsHeartbeat() {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(async () => {
    try {
      if (!win || win.isDestroyed() || !view || view.webContents.isDestroyed()) return;
      if (!consoleLoaded || !isTargetUrl(view.webContents.getURL())) return;
      const r = await extRequest('POST', svcUrls.pointsApi('heartbeat'), { client: 'win' }, { retries: 1 });
      if (r && r.json && r.json.forceLogout) {
        await handleForceLogoutSignal(typeof r.json.gateCode === 'string' && r.json.gateCode ? r.json.gateCode : 'G1');
      }
    } catch (e) { /* 安静忽略 */ }
  }, 60000);
}
function formatDaysUsed(d) {
  const days = Math.max(0, Math.floor(Number(d) || 0));
  if (days < 365) return days + ' 天';
  const y = Math.floor(days / 365);
  const rest = days - y * 365;
  return y + ' 年 ' + String(rest).padStart(2, '0') + ' 天';
}
// 关于页两行数据：GET <points>/api/me；取不到返回 null，页面显示「—」
async function fetchMyPoints() {
  const r = await extRequest('GET', svcUrls.pointsApi('me'), null);
  if (!r || r.status !== 200 || !r.json) return null;
  const j = r.json;
  // 只读展示：先核对业务回执，再投影两项。拒绝旧值不触发退出或改变心跳。
  if (j.ok !== true || j.error || j.forceLogout || j.stale ||
      (j.persisted !== undefined && j.persisted !== true)) return null;
  const raw = j.points === undefined ? j.score : j.points;
  const points = Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  let displayText = null;
  if (typeof j.displayText === 'string' && j.displayText) displayText = j.displayText;
  else if (typeof j.durationText === 'string' && j.durationText) displayText = j.durationText;
  else if (Number.isSafeInteger(j.daysUsed) && j.daysUsed >= 0) displayText = formatDaysUsed(j.daysUsed);
  else if (Number.isSafeInteger(j.totalSeconds) && j.totalSeconds >= 0) displayText = formatDaysUsed(j.totalSeconds / 86400);
  if (points === null && displayText === null) return null;
  return { points, displayText };
}
trustedHandle('qf-points-me', async () => {
  try { return await fetchMyPoints(); } catch (e) { return null; }
});

// ---------- 许可全链（2.3.1 阶段 E，契约 §3/§7.5/§7.6，与安卓阶段 D 同口径） ----------
// 鉴权与积分同路：extRequest 转发控制台会话 cookie。所有接口失败一律
// 返回 null——调用方必须落诚实错误态，不许拿假数据冒充许可状态。
function licenseToast(text) {
  if (toolbarView && !toolbarView.webContents.isDestroyed()) {
    toolbarView.webContents.send('qf-shot-feedback', { ok: false, text });
  }
}
async function fetchLicenseMeRaw() {
  const r = await extRequest('GET', svcUrls.licenseApi('me'), null);
  if (!r || r.status !== 200 || !r.json) return null;
  return licenseMod.parseMe(r.json);
}
// 取 /me 并顺带执行其顶层 forceLogout 信号（§7.5.7 三通道之一）
async function fetchLicenseMe() {
  const me = await fetchLicenseMeRaw();
  if (me && me.forceLogout) await handleForceLogoutSignal(me.gateCode || 'G1');
  return me;
}
async function reportDevice() {
  const code = deviceCodeStore.ensure();
  if (!code) return null;
  const r = await extRequest('POST', svcUrls.licenseApi('device-report'), { deviceCode: code, platform: 'pc' }, { retries: 1 });
  if (!r || r.status !== 200 || !r.json) return null;
  return licenseMod.parseDeviceReport(r.json);
}
async function bindLicenseKey(key) {
  const code = deviceCodeStore.ensure();
  if (!code) return null;
  const r = await extRequest('POST', svcUrls.licenseApi('bind'), { key: String(key).trim(), deviceCode: code, platform: 'pc' });
  if (!r) return null;
  return licenseMod.parseOpResult(r.json);
}
// 粘贴领取转赠密钥（契约 §7.5.3 唯一领取端点）：有本次登录的内存凭据
// （或保险箱凭据）时带账号＋密码走无会话核验入口（只核验不签发），
// 否则走已登录入口（会话 cookie）。凭据只进本次请求体，不落盘不进日志。
async function claimLicenseKey(key) {
  // DS-8（低）：领取是非幂等写操作，不加 retries——服务端可能已落单、
  // 只是响应丢了，盲目重发会把成功翻成“已领取”失败；丢响应后的
  // 正确做法是调用方查许可状态对账（另立项），不在此重发。
  const creds = gateCredsMemory || (credStore.has() ? credStore.load() : null);
  let r = null;
  if (creds && creds.username && creds.password) {
    r = await extRequest('POST', svcUrls.licenseApi('transfer/claim'),
      { username: creds.username, password: creds.password, key: String(key).trim() }, { noCookie: true });
  } else {
    r = await extRequest('POST', svcUrls.licenseApi('transfer/claim'), { key: String(key).trim() });
  }
  if (!r) return null;
  return licenseMod.parseOpResult(r.json);
}
function currentGateUsername() {
  if (gateUsername) return gateUsername;
  if (gateCredsMemory && gateCredsMemory.username) return gateCredsMemory.username;
  const c = credStore.has() ? credStore.load() : null;
  return (c && c.username) || '';
}
function gateStatePayload() {
  const copy = (gateDecision && licenseMod.gateCopyFor(gateDecision)) || licenseMod.FALLBACK_GATE_COPY;
  return { username: currentGateUsername(), copy, guideText: licenseMod.TRANSFER_GUIDE_TEXT, decision: gateDecision };
}
function sendGateState() {
  if (gateView && !gateView.webContents.isDestroyed()) {
    gateView.webContents.send('qf-gate-state', gateStatePayload());
  }
}
function ensureGateView() {
  if (gateView && !gateView.webContents.isDestroyed()) return gateView;
  if (!win || win.isDestroyed() || !consoleSes) return null;
  gateView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'license-gate-preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  win.contentView.addChildView(gateView);
  viewRegistry.register('gate', gateView, { parent: win.contentView }); // S-001
  gateView.webContents.loadFile(path.join(__dirname, 'license-gate.html'), { query: { t: currentTheme() } });
  gateView.webContents.on('did-finish-load', () => sendGateState());
  attachShortcuts(gateView.webContents);
  layout();
  applyViewVisibility();
  return gateView;
}
function showGate(decision, forced) {
  gateDecision = decision;
  clearAccountPresentation();
  stopDesktopWindow();
  gateForced = !!forced;
  ensureGateView();
  applyViewVisibility();
  layout();
  sendGateState();
  if (win && !win.isDestroyed()) { if (!win.isVisible()) win.show(); win.focus(); }
}
function hideGate() {
  gateDecision = null;
  gateForced = false;
  applyViewVisibility();
}
// 会话终止（强制下线/待审共用）：保存内存核验凭据 → 走既有手动退出
// machinery 清会话/保险箱/标记 → 恢复内存凭据 → 立即清控制台会话并回
// 登录页。不是用户手动退出，但同样停掉自动恢复，免得刚下线又被静默
// 登录拉回（与安卓 _noteManualLogout 后果同口径）。
async function gateTerminateSession() {
  const keep = gateCredsMemory || (credStore.has() ? credStore.load() : null);
  handleManualLogout();
  gateCredsMemory = keep;
  try {
    if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) await autologinMod.clearConsoleSession(authSession(), isoBoot.consoleUrl);
    else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) await autologinMod.clearConsoleSession(authSession(), CONSOLE_URL);
  } catch (e) { /* ignore */ }
  flushConsoleCookies();
  if (view && !view.webContents.isDestroyed()) {
    try {
      if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(isoBoot.consoleUrl);
      else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(CONSOLE_URL);
    } catch (e) { /* ignore */ }
  }
}
// forceLogout 即时执行（契约 §7.5.7）：立即登出本机会话并落 G1 拦截面，
// 不许延迟到下次冷启动。已在强制下线拦截态时不重复执行。
async function handleForceLogoutSignal(gateCode) {
  if (gateDecision && gateDecision.forceLogout) return;
  const code = (typeof gateCode === 'string' && gateCode) ? gateCode : 'G1';
  await gateTerminateSession();
  showGate({ allow: false, code, shadow: false, enforce: true, forceLogout: true, endsAtMs: null, trialExpiresMs: null, banCode: null }, true);
}
// 执行门裁决。返回 true＝已落拦截/登出态，调用方到此为止。
async function applyGateAction(action) {
  if (!action || action.kind === 'none') return false;
  if (action.kind === 'showGate') { showGate(action.decision, false); return true; }
  if (action.kind === 'deviceReview') {
    // §7.6：待审期间强制登出该设备会话＋落「设备异常登录」面
    await gateTerminateSession();
    showGate(action.decision || { allow: false, code: 'DEVICE_REVIEW', shadow: false, enforce: true, forceLogout: false, endsAtMs: null, trialExpiresMs: null, banCode: null }, true);
    return true;
  }
  if (action.kind === 'forceLogoutToGate') {
    await handleForceLogoutSignal(action.decision ? action.decision.code : 'G1');
    return true;
  }
  return false;
}
// 许可门检查（契约 §3 写死时机：控制台会话建立成功后立即执行，先于
// 任何设备连接动作）：上报设备码 → 读许可判定 → 按裁决落原生拦截面。
// 每会话只跑一次；接口失败不拦人，只给一次诚实提示（不许拿假状态冒充）。
async function runLicenseGateCheck() {
  if (licenseCheckedSession || licenseCheckBusy) return;
  licenseCheckedSession = true;
  licenseCheckBusy = true;
  try {
    const report = await reportDevice();
    if (report) {
      const action = licenseMod.resolveGateAction({
        decision: report.decision || (report.reviewPending
          ? { allow: false, code: 'DEVICE_REVIEW', shadow: false, enforce: false, forceLogout: false, endsAtMs: null, trialExpiresMs: null, banCode: null }
          : null),
        fromDeviceReport: true,
        reviewPending: report.reviewPending,
        // 待审与转赠门同走 forceLogout 字段：待审优先落 DEVICE_REVIEW 面
        forceLogoutSignal: report.deviceForceLogout && !report.reviewPending
      });
      if (await applyGateAction(action)) return;
    }
    const me = await fetchLicenseMeRaw();
    if (me) {
      if (me.username && me.username !== gateUsername) { clearAccountPresentation(); stopDesktopWindow(); gateUsername = me.username; }
      const action = licenseMod.resolveGateAction({
        decision: me.decision,
        forceLogoutSignal: me.forceLogout,
        forceLogoutGateCode: me.gateCode
      });
      if (await applyGateAction(action)) return;
      if (me.username && me.username === gateUsername) void refreshAccountTheme();
    }
    if (!report && !me && !licenseErrorToastShown) {
      licenseErrorToastShown = true;
      licenseToast('许可信息读取失败，请检查网络后重试。');
    }
  } catch (e) {
    // 许可检查本身失败不锁死使用：口径同上，只提示不拦截
    if (!licenseErrorToastShown) {
      licenseErrorToastShown = true;
      licenseToast('许可信息读取失败，请检查网络后重试。');
    }
  } finally {
    licenseCheckBusy = false;
  }
}
// 拦截面「重新检查」/购买返回后复查：判定放行（或影子只记录）即消解
// 拦截；仍是 enforce 的未允许判定则换上最新拦截面。
async function recheckLicense() {
  const me = await fetchLicenseMeRaw();
  if (!me) return { ok: false, error: '许可信息读取失败，请检查网络后重试。' };
  if (me.username && me.username !== gateUsername) { clearAccountPresentation(); stopDesktopWindow(); gateUsername = me.username; }
  const action = licenseMod.resolveGateAction({
    decision: me.decision,
    forceLogoutSignal: me.forceLogout,
    forceLogoutGateCode: me.gateCode
  });
  if (action.kind === 'none') {
    hideGate();
    if (me.username && me.username === gateUsername) void refreshAccountTheme();
    licenseCheckedSession = false;
    return { ok: true };
  }
  if (action.kind === 'showGate') { showGate(action.decision, false); return { ok: true }; }
  if (action.kind === 'forceLogoutToGate') {
    await handleForceLogoutSignal(action.decision ? action.decision.code : 'G1');
    return { ok: true };
  }
  return { ok: true };
}
// 领取成功后的落点（gate 与关于页共用）：会话已被终止的拦截（强制
// 下线/待审）→ 消解拦截并回登录页重新登录（新会话重新跑门检查）；
// 会话在位的拦截 → 复查 /me，放行即消解。
async function afterClaimSuccess() {
  if (gateForced) {
    hideGate();
    licenseCheckedSession = false;
    if (view && !view.webContents.isDestroyed()) {
      try {
        if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(isoBoot.consoleUrl);
        else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(CONSOLE_URL);
      } catch (e) { /* ignore */ }
    }
    try { showView('console'); } catch (e) { /* ignore */ }
    return;
  }
  if (gateDecision) await recheckLicense();
}
trustedHandle('qf-gate-get', () => gateStatePayload());
trustedHandle('qf-gate-claim', async (event, key) => {
  const input = String(key == null ? '' : key);
  if (!licenseMod.isKeyFormatValid(input)) {
    return { ok: false, display: licenseMod.claimDisplayText(input, null) };
  }
  const result = await claimLicenseKey(input.trim());
  const display = licenseMod.claimDisplayText(input, result);
  if (result && result.ok) await afterClaimSuccess();
  return { ok: !!(result && result.ok), display };
});
trustedOn('qf-gate-open', (event, target) => { openExtPage(target).catch(() => {}); });
trustedHandle('qf-gate-recheck', async () => {
  try { return await recheckLicense(); } catch (e) { return { ok: false, error: '许可信息读取失败，请检查网络后重试。' }; }
});
// 拦截面「退出账号」：与正式退出登录（qf-logout-request）同一段口径——
// 原生确认（同文案）-> 级联终止 -> handleManualLogout（内含许可门复位）
// -> 控制台回登录页；取消则什么都不发生。
trustedHandle('qf-gate-logout', async () => {
  const owner = (aboutWin && !aboutWin.isDestroyed()) ? aboutWin : win;
  let r = null;
  try {
    r = await dialog.showMessageBox(owner, {
      type: 'question', title: 'QFRemote',
      message: '退出后将清除本机保存的登录信息，下次使用需重新登录。是否继续？',
      buttons: ['退出登录', '取消'], defaultId: 1, cancelId: 1, noLink: true
    });
  } catch (e) { /* ignore */ }
  if (!r || r.response !== 0) return { ok: false, cancelled: true };
  await terminateSubSessions().catch(() => {});
  handleManualLogout();
  // P1-4a（2026-11-11 第三轮）：登出清 cookie 须在回登录页之前完成。
  // handleManualLogout 内是 fire-and-forget，loadURL 立即走会与重载后
  // 页面的 checkSession /me 竞速；cookie 未清净时 /me 仍回 200，
  // checkSession 把 S.auth 翻回 'in'、出登录态首页（r6 真机实测），
  // 之后心跳 401 才落 BanLock 插页，表单迟迟不出。主进程登出路径不走
  // webapp doLogout、不置 S._manualLogout/持久标记，checkSession 守门
  // 对此路径无效，唯一确定性保障就是清净再 load。此处按
  // gateTerminateSession 同款口径先等清净再 loadURL。
  // clearConsoleSession 为本机 Electron cookies 操作、无网络 I/O，
  // 正常毫秒级完成，不会久挂登出。
  try {
    if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) await autologinMod.clearConsoleSession(authSession(), isoBoot.consoleUrl);
    else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) await autologinMod.clearConsoleSession(authSession(), CONSOLE_URL);
  } catch (e) { /* ignore */ }
  try { flushConsoleCookies(); } catch (e) { /* ignore */ }
  try {
    if (view && !view.webContents.isDestroyed()) {
      if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(isoBoot.consoleUrl + 'logout');
      else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(CONSOLE_URL + 'logout');
    }
  } catch (e) { /* ignore */ }
  try { showView('console'); } catch (e) { /* ignore */ }
  try { if (aboutWin && !aboutWin.isDestroyed()) aboutWin.close(); } catch (e) { /* ignore */ }
  return { ok: true };
});
// Only the existing About license refresh can trigger this optional, public read.
// No new renderer request capability and no link carrying an authenticated session.
let aboutActivitySeq = 0;
function clearAccountPresentation() {
  clearAccountTheme();
  clearAboutActivity();
}
function clearAboutActivity() {
  const seq = ++aboutActivitySeq;
  try {
    if (aboutWin && !aboutWin.isDestroyed()) aboutWin.webContents.send('qf-about-activity', null);
  } catch (_) { /* About may be closing */ }
  return seq;
}
async function publishAboutActivity(sender, me, seq) {
  const d = me && me.decision;
  if (!d || d.allow !== true || d.code !== 'OK' || d.banCode || d.forceLogout || me.forceLogout ||
      me.displayStatus !== '正常' || !me.username) return;
  const cutoff = Date.parse('2030-01-02T00:00:00+08:00');
  if (me.hasKey && me.keyLifecycle !== 'activated') return;
  const memberUntil = me.hasKey ? (me.keyPlan === 'permanent' ? cutoff : me.keyExpiresMs) : me.trialExpiresMs;
  if (!Number.isFinite(memberUntil)) return;
  // The owner may close the public activity before the published end date.
  // Start the one-minute freshness bound before the GET, not after the response.
  const until = Math.min(cutoff, memberUntil, Date.now() + 60000);
  const current = () => seq === aboutActivitySeq && !IS_TEST && !PREVIEW && !appQuitting &&
    !!aboutWin && !aboutWin.isDestroyed() && aboutWin.webContents === sender && !sender.isDestroyed() &&
    viewMgr.state().loggedIn && !settings.auth.manualLogout && !gateDecision && !gateForced &&
    me.username === gateUsername && Date.now() < until &&
    ipcTrust.fileUrlMatchesPath(sender.getURL(), path.join(__dirname, 'about.html'), process.platform);
  if (!current()) return;
  const r = await extRequest('GET', new URL('/growth/api/activity', ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL))).href, null, { noCookie: true, retries: 0 });
  const j = r && r.json;
  if (!current() || !r || r.status !== 200 || !j || j.ok !== true || j.state !== 'open' ||
      j.entranceVisible !== true || j.endInclusive !== '2030-01-01' ||
      j.automaticExtension !== false || j.directAccessText !== null) return;
  // No user, server copy or URL is forwarded. The local panel has no claim/bind action.
  sender.send('qf-about-activity', until);
}

// 关于页「付费与激活」区（与 /license/api/me 同源数据；取不到回 null，
// 页面显示诚实错误态，不填假状态）
trustedHandle('qf-license-me', async (event) => {
  const seq = clearAboutActivity();
  try {
    const me = await fetchLicenseMe();
    if (!me) return null;
    // Public status must not delay, replace or mutate the license result.
    publishAboutActivity(event.sender, me, seq).catch(() => {});
    const now = Date.now();
    return Object.assign({}, me, {
      trialText: licenseMod.trialBarText(me, now),
      remainText: licenseMod.licenseRemainText(me, now),
      entryMode: licenseMod.licenseEntryMode(me)
    });
  } catch (e) { return null; }
});
trustedHandle('qf-license-bind', async (event, key) => {
  const input = String(key == null ? '' : key);
  if (!licenseMod.isKeyFormatValid(input)) return { ok: false, display: '密钥格式不正确，请检查后重新输入。' };
  const result = await bindLicenseKey(input.trim());
  if (!result) return { ok: false, display: '网络异常，请稍后再试。' };
  return { ok: result.ok, display: result.msg ? result.msg : (result.ok ? '绑定成功。' : '绑定未成功，请核对后重试。') };
});
trustedHandle('qf-license-claim', async (event, key) => {
  const input = String(key == null ? '' : key);
  if (!licenseMod.isKeyFormatValid(input)) {
    return { ok: false, display: licenseMod.claimDisplayText(input, null) };
  }
  const result = await claimLicenseKey(input.trim());
  const display = licenseMod.claimDisplayText(input, result);
  if (result && result.ok) await afterClaimSuccess();
  return { ok: !!(result && result.ok), display };
});
trustedOn('qf-license-open', (event, target) => {
  openExtPage(target).catch(() => {});
  if (aboutWin && !aboutWin.isDestroyed()) aboutWin.close();
});
// 站长判定：/points/api/me 有用户 + /admin/api/users 回 200 才算站长（以扩展服务为准）
let isAdminUser = false;
let lastAdminCheckAt = 0;
function broadcastAdmin() {
  if (toolbarView && !toolbarView.webContents.isDestroyed()) {
    toolbarView.webContents.send('qf-admin-state', isAdminUser);
  }
}
async function checkAdminStatus() {
  const now = Date.now();
  if (now - lastAdminCheckAt < 30000) return;
  lastAdminCheckAt = now;
  try {
    const me = await extRequest('GET', svcUrls.pointsApi('me'), null);
    let admin = false;
    if (me.status === 200 && me.json && (me.json.user || me.json.username || me.json.account)) {
      const users = await extRequest('GET', svcUrls.adminApi('users'), null);
      admin = users.status === 200;
    }
    if (admin !== isAdminUser) { isAdminUser = admin; }
    broadcastAdmin();
  } catch (e) { /* 安静忽略 */ }
}
trustedOn('qf-admin-open', async () => {
  if (!view || view.webContents.isDestroyed()) return;
  showView('console');
  try {
    const r = await extRequest('POST', svcUrls.pointsApi('sso-token'), {});
    const token = r.json && (r.json.token || r.json.ssoToken);
    if (r.status === 200 && token) { view.webContents.loadURL(svcUrls.adminLoginUrl(token)); return; }
  } catch (e) { /* 落到直开管理页 */ }
  view.webContents.loadURL(ADMIN_URL);
});

// ---------- 持久视图：创建 / 加载 / 切换 / 预加载（2.3.0 M 线） ----------
// 归类切换落点（2.3.2 收编）：社交/首页视图里指向控制台源的链接，已登录
// 时落新版设备页——原生控制台的用户可见内容就是设备列表，其收编替代
// 即设备页，不许把原生页从壳里翻出来；未登录时照旧落控制台（登录引导）。
function showClassified(k, fromKey) {
  if (k === 'console' && viewMgr.state().loggedIn) { showView('devices'); return; }
  showView(k);
}

function createSocialView(key) {
  if (socialViews[key] || !win || !consoleSes) return socialViews[key];
  const v = new WebContentsView({
    webPreferences: { session: consoleSes, contextIsolation: true, sandbox: true, backgroundThrottling: false,
      preload: path.join(__dirname, 'console-preload.js') }
  });
  v.setBackgroundColor(contentBg()); // 未加载完先垫主题底色，不露白屏
  win.contentView.addChildView(v);
  socialViews[key] = v;
  viewRegistry.register('social:' + key, v, { parent: win.contentView }); // S-001
  viewMgr.markCreated(key);
  const wc = v.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    const k = viewsMod.classifyUrl(url, urlCtx());
    if (k && k !== key) showClassified(k, key);
    else if (k === key) wc.loadURL(url);
    return { action: 'deny' };
  });
  // 视图内跨页链接（好友页顶栏的「聊天/论坛」、论坛页顶栏的「好友/聊天」等）：
  // 归到别的视图就切视图，不把当前视图导航走，各页状态各自保活。
  wc.on('will-navigate', (event, url) => {
    if (viewsMod.isForumSsoTransit(url, urlCtx())) return; // 论坛令牌中转是自家首载流程，放行
    const wt = viewsMod.wrapperTarget(url);
    if (wt && wt !== key) { event.preventDefault(); showView(wt); return; }
    const k = viewsMod.classifyUrl(url, urlCtx());
    if (k && k !== key) { event.preventDefault(); showClassified(k, key); }
  });
  wc.on('did-navigate', (event, url) => viewMgr.noteNavigate(key, url));
  wc.on('did-finish-load', () => {
    viewMgr.markLoaded(key);
    const url = wc.getURL();
    if (key === 'chat') maybeChatUnlock(url, wc).catch(() => {});
  });
  wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    viewMgr.markUnloaded(key);
    // 好友页打不开且有备选地址时试一次备选（与原单视图口径一致）
    if (key === 'friends' && validatedURL.startsWith(((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.friendsUrl) ? isoBoot.friendsUrl : FRIENDS_URL))) && FRIENDS_FALLBACK_URL && !friendsFallbackTried) {
      if (typeof useIso !== 'undefined' && useIso && !baseUrls.approveNavigation(FRIENDS_FALLBACK_URL, isoBoot)) return;
      friendsFallbackTried = true;
      wc.loadURL(FRIENDS_FALLBACK_URL);
    }
  });
  attachShortcuts(wc);
  try { wc.setZoomFactor(currentZoom()); } catch (e) { /* ignore */ }
  layout();
  applyViewVisibility();
  return v;
}

// ---------- 首页视图与壳内网页（2.3.1 阶段 E） ----------
// 把控制台会话 cookie 移植到扩展服务源：电脑端登录发生在直连控制台，
// cookie 只在直连源上；扩展服务（新首页/购买/许可页）与积分同口径认
// xid——先把同一组 cookie 种到扩展源，视图打开这些页时即同源带上，
// 不再被要求二次登录（与安卓 _transplantSessionToExt 同手法同名单）。
async function transplantSessionToExt() {
  try {
    const origin = svcUrls.extOrigin();
    if (!origin) return;
    const cookies = await authSession().cookies.get({ url: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)) });
    for (const c of cookies) {
      if (['xid', 'xid.sig', 'qfrem'].indexOf(c.name) < 0 || !c.value) continue;
      const detail = { url: origin + '/', name: c.name, value: c.value, path: '/' };
      if (c.expirationDate) detail.expirationDate = c.expirationDate;
      try { await authSession().cookies.set(detail); } catch (e) { /* ignore */ }
    }
  } catch (e) { /* 移植失败不挡路：页面打开后由服务端自行走登录/核验 */ }
}

function createHomeView() {
  if (homeView || !win || !consoleSes) return homeView;
  const v = new WebContentsView({
    webPreferences: { session: consoleSes, contextIsolation: true, sandbox: true, backgroundThrottling: false,
      preload: path.join(__dirname, 'console-preload.js') }
  });
  v.setBackgroundColor(contentBg());
  win.contentView.addChildView(v);
  homeView = v;
  viewRegistry.register('home', v, { parent: win.contentView }); // S-001
  viewMgr.markCreated('home');
  const wc = v.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    const lt = licenseMod.licenseNavTarget(url, ALLOWED_HOST);
    if (lt) { openExtPage(lt).catch(() => {}); return { action: 'deny' }; }
    const k = viewsMod.classifyUrl(url, urlCtx());
    if (k && k !== 'home') showClassified(k, 'home');
    else if (k === 'home') wc.loadURL(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, url) => {
    if (viewsMod.isForumSsoTransit(url, urlCtx())) return;
    const wt = viewsMod.wrapperTarget(url);
    if (wt && wt !== 'home') { event.preventDefault(); showView(wt); return; }
    const k = viewsMod.classifyUrl(url, urlCtx());
    if (k && k !== 'home') { event.preventDefault(); showClassified(k, 'home'); }
  });
  wc.on('did-navigate', (event, url) => viewMgr.noteNavigate('home', url));
  wc.on('did-finish-load', () => viewMgr.markLoaded('home'));
  wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    viewMgr.markUnloaded('home');
  });
  attachShortcuts(wc);
  try { wc.setZoomFactor(currentZoom()); } catch (e) { /* ignore */ }
  layout();
  applyViewVisibility();
  return v;
}

async function loadHomeView(url) {
  const v = homeView;
  if (!v || v.webContents.isDestroyed()) return;
  await transplantSessionToExt();
  if (!v.webContents.isDestroyed()) {
    try { v.webContents.loadURL(url || svcUrls.homeUrl()); } catch (e) { /* ignore */ }
  }
}

function ensureExtBarView(title) {
  if (extBarView && !extBarView.webContents.isDestroyed()) {
    extBarView.webContents.send('qf-extbar-state', { title });
    return extBarView;
  }
  if (!win || win.isDestroyed()) return null;
  extBarView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'ext-bar-preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  win.contentView.addChildView(extBarView);
  viewRegistry.register('extBar', extBarView, { parent: win.contentView }); // S-001
  extBarView.webContents.loadFile(path.join(__dirname, 'ext-bar.html'), { query: { t: currentTheme(), title } });
  layout();
  return extBarView;
}

// 壳内打开自有网页（购买/查询/申诉/客服）：首页视图承载＋顶部原生返回
// 栏（与安卓 ShellWebPage 同口径），不整页外跳、不跳系统浏览器。
// 返回落点：有拦截面时回拦截面（购买返回顺带复查许可），否则回控制台。
const EXT_PAGE_DEFS = {
  purchase: () => ({ title: '购买密钥', url: svcUrls.purchaseUrl() }),
  status: () => ({ title: '查询密钥', url: svcUrls.licenseStatusUrl() }),
  // 换绑申诉（§11.9）：打开表单时由壳自动带入本机设备码，用户不手填
  rebind: () => ({ title: '申诉换绑设备', url: svcUrls.rebindUrl() + '?dc=' + encodeURIComponent(deviceCodeStore.ensure() || '') + '&platform=pc&ch=windows' }),
  appeal: () => ({ title: '提交申诉', url: svcUrls.appealUrl() + (gateUsername ? '?u=' + encodeURIComponent(gateUsername) : '') }),
  support: () => ({ title: '智能客服', url: svcUrls.supportUrl() })
};
async function openExtPage(target) {
  const def = EXT_PAGE_DEFS[target];
  if (!def) return;
  if (!win || win.isDestroyed()) return;
  if (!homeView) createHomeView();
  if (!homeView) return;
  extReturnGate = !!gateDecision;
  extReturnRecheck = target === 'purchase';
  browsingExt = true;
  ensureExtBarView(def().title);
  applyViewVisibility();
  layout();
  await loadHomeView(def().url);
  if (win && !win.isDestroyed()) { if (!win.isVisible()) win.show(); win.focus(); }
}
trustedOn('qf-extbar-back', async () => {
  const toGate = extReturnGate && !!gateDecision;
  const recheck = extReturnRecheck;
  browsingExt = false;
  extReturnGate = false;
  extReturnRecheck = false;
  applyViewVisibility();
  layout();
  if (toGate) {
    sendGateState();
    if (recheck) { try { await recheckLicense(); } catch (e) { /* ignore */ } }
  }
});

async function loadForumView() {
  const v = socialViews.forum;
  if (!v || v.webContents.isDestroyed()) return;
  try {
    const r = await extRequest('POST', svcUrls.forumApi('sso-token'), {});
    const token = r.json && r.json.token;
    if (r.status === 200 && token) { v.webContents.loadURL(svcUrls.forumSsoLoginUrl(token)); return; }
  } catch (e) { /* 落到直开论坛页 */ }
  if (!v.webContents.isDestroyed()) v.webContents.loadURL(FORUM_URL);
}

// 切视图：唯一的切换入口。已加载的视图切入时零导航（views.js 的
// loadPlan 保证），论坛首载/重登后的令牌交接在后台完成。
function showView(key) {
  if (!viewMgr.state().views[key]) return;
  // 用户主动切视图即退出「壳内网页」模式（返回栏口径由返回键走完）
  if (browsingExt) { browsingExt = false; extReturnGate = false; extReturnRecheck = false; }
  if (key === 'devices') {
    createDevicesView();
    viewMgr.switchTo('devices');
    applyViewVisibility();
    layout();
    broadcastViewState();
    return;
  }
  if (key === 'session') return; // 会话视图只经 openSession 进入，不作普通切换目标
  if (key === 'home') {
    const plan = viewMgr.loadPlan('home', socialUrls());
    if (plan.action === 'create-and-load') {
      createHomeView();
      loadHomeView(plan.url).catch(() => {});
    }
    viewMgr.switchTo('home');
    applyViewVisibility();
    layout();
    broadcastViewState();
    return;
  }
  const plan = viewMgr.loadPlan(key, socialUrls());
  if (plan.action === 'create-and-load') {
    createSocialView(key);
    const v = socialViews[key];
    if (v && !v.webContents.isDestroyed()) {
      if (key === 'forum') loadForumView().catch(() => {});
      else v.webContents.loadURL(plan.url);
    }
  } else if (plan.action === 'wait' && key === 'forum' && !viewMgr.state().views.forum.loaded) {
    // 已创建但首载未完成（多为预加载进行中）：不重复发导航，保持等待
  }
  viewMgr.switchTo(key);
  applyViewVisibility();
  layout();
  broadcastViewState();
}

// ---------- 收编设备页与会话视图实现（2.3.2 收编 Windows 线） ----------
// 设备页是本地页（新版设计令牌），与社交视图同级保活、切入零重载；
// 它经所在分区会话直连控制通道读设备清单（单点登录的既有会话，不产生
// 第二次登录）。会话视图复用既有会话通道：控制台源深链（抢修定版形态）
// 装进壳内独立视图，顶配壳内会话栏；断开＝卸载会话页（relay 真断）。
function createDevicesView() {
  if (devicesView || !win || !consoleSes) return devicesView;
  const v = new WebContentsView({
    webPreferences: {
      session: consoleSes,
      preload: path.join(__dirname, 'devices-preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  v.setBackgroundColor(themeBg());
  win.contentView.addChildView(v);
  devicesView = v;
  viewRegistry.register('devices', v, { parent: win.contentView }); // S-001
  viewMgr.markCreated('devices');
  const wc = v.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' })); // 本地页不许开新窗
  wc.on('will-navigate', (event, url) => {
    if (!String(url).startsWith('file:')) event.preventDefault(); // 本地页不许被导航走
  });
  wc.on('did-navigate', (event, url) => viewMgr.noteNavigate('devices', url));
  wc.on('did-finish-load', () => { viewMgr.markLoaded('devices'); sendDeviceTheme(); });
  attachShortcuts(wc);
  try { wc.setZoomFactor(currentZoom()); } catch (e) { /* ignore */ }
  wc.loadFile(path.join(__dirname, 'devices.html'), { query: { t: currentTheme() } });
  layout();
  applyViewVisibility();
  return v;
}

function createSessionView() {
  if (sessionView || !win || !consoleSes) return sessionView;
  const v = new WebContentsView({
    webPreferences: { session: consoleSes, contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  v.setBackgroundColor(contentBg());
  win.contentView.addChildView(v);
  sessionView = v;
  viewRegistry.register('session', v, { parent: win.contentView }); // S-001
  // 仅显示本机焦点，不监听/转发远端内容，也不抢回用户已经移出的焦点。
  const syncDesktopFocus = () => {
    if (sessionView === v && desktopChromeActive()) broadcastViewState();
  };
  v.webContents.on('focus', syncDesktopFocus);
  v.webContents.on('blur', syncDesktopFocus);
  viewMgr.markCreated('session');
  const wc = v.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    if (isTargetUrl(url)) wc.loadURL(url); // 只许自家源在会话视图内打开
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, url) => {
    if (url === 'about:blank') return; // 断开卸载是自家动作
    if (!isTargetUrl(url)) event.preventDefault(); // 会话页不许导航去外站/旧入口
  });
  wc.on('did-navigate', (event, url) => viewMgr.noteNavigate('session', url));
  wc.on('did-start-loading', () => { if (sessionCtx) setSessionState('connecting'); });
  wc.on('render-process-gone', () => { if (sessionCtx) setSessionState('lost'); });
  wc.on('did-finish-load', () => {
    viewMgr.markLoaded('session');
    // 载入完成不是远控已连：桌面保持 connecting 等严格探针 ok，
    // 非桌面只报中性 loaded，offline 页报 lost（session-state.js）。
    if (sessionCtx) setSessionState(sessionStateMod.stateOnPageEvent({ mode: sessionCtx.mode, event: 'finish-load', url: wc.getURL() }));
    // 录像埋点：会话页加载完成记一条 frame-marker（录制中才发）。
    try { sessionWiring.reportFrameMarker(); } catch (e) { /* ignore */ }
  });
  // 录像埋点：会话页按键（只记按键名，单字符归一 Char 不记内容；
  // 录制中才上报，见 session-wiring.js）。不拦截、不改输入行为。
  wc.on('before-input-event', (event, input) => {
    if (input && input.type === 'keyDown' && input.key) {
      try { sessionWiring.reportKey(input.key); } catch (e) { /* ignore */ }
    }
  });
  wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (sessionCtx) setSessionState('failed');
    viewMgr.markUnloaded('session');
    // W-21：会话视图整页失败时载入本地断线友好页（带「立即重试」，
    // 顶栏仍可点返回回设备列表），不再留空白死页。
    try {
      const back = (sessionCtx && sessionCtx.url) ? sessionCtx.url : ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL));
      wc.loadFile(path.join(__dirname, 'offline.html'), {
        query: { u: back, d: '10', try: '1', t: currentTheme() }
      });
    } catch (e) { /* ignore */ }
  });
  attachShortcuts(wc);
  try { wc.setZoomFactor(currentZoom()); } catch (e) { /* ignore */ }
  layout();
  applyViewVisibility();
  return v;
}

function sendSessionBarState() {
  if (!sessionBarView || sessionBarView.webContents.isDestroyed() || !sessionCtx) return;
  sessionBarView.webContents.send('qf-sessionbar-state', {
    title: sessionCtx.name || '远程会话',
    mode: sessionCtx.modeLabel || '',
    state: sessionCtx.state || 'connecting'
  });
}
function setSessionState(state) {
  if (!sessionCtx || !state) return;
  if (state === 'connecting' && sessionCtx.state !== 'connecting') {
    sessionCtx.connectingSince = Date.now();
    sessionCtx.badStreak = 0;
  }
  if (state === 'connected') sessionCtx.badStreak = 0;
  sessionCtx.state = state;
  sendSessionBarState();
}
// 会话期真值轮询：每 2 秒在会话页跑严格探针（watchdog 同判据＋页面
// node），经 session-state 判定后才翻 connected/降级/超时 failed。
// 独立窗口透传同一 sessionCtx.state，自动跟随真值。
let sessionStateTimer = null;
function stopSessionStatePoll() {
  if (sessionStateTimer) { clearInterval(sessionStateTimer); sessionStateTimer = null; }
}
function startSessionStatePoll(ctx) {
  stopSessionStatePoll();
  sessionStateTimer = setInterval(async () => {
    if (!ctx || sessionCtx !== ctx || !sessionView || sessionView.webContents.isDestroyed()) {
      if (sessionCtx !== ctx) stopSessionStatePoll();
      return;
    }
    let probe = null;
    try { probe = await sessionView.webContents.executeJavaScript(SESSION_DETECT_JS, true); } catch (e) { probe = null; }
    if (sessionCtx !== ctx) return; // 异步期间会话已换/已关，旧拍作废
    const next = sessionStateMod.nextSessionState({
      mode: ctx.mode, current: ctx.state,
      detect: probe && probe.state, pageNodeId: probe && probe.nodeId,
      expectedNodeId: ctx.nodeId, badStreak: ctx.badStreak || 0,
      connectingSince: ctx.connectingSince || 0, now: Date.now()
    });
    ctx.badStreak = next.badStreak;
    if (next.state !== ctx.state) setSessionState(next.state);
  }, 2000);
  if (sessionStateTimer.unref) sessionStateTimer.unref();
}
function ensureSessionBarView(title, modeLabel) {
  if (sessionBarView && !sessionBarView.webContents.isDestroyed()) {
    sessionBarView.webContents.send('qf-sessionbar-state', { title, mode: modeLabel, state: sessionCtx && sessionCtx.state ? sessionCtx.state : 'connecting' });
    return sessionBarView;
  }
  if (!win || win.isDestroyed()) return null;
  sessionBarView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'session-bar-preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  win.contentView.addChildView(sessionBarView);
  viewRegistry.register('sessionBar', sessionBarView, { parent: win.contentView }); // S-001
  sessionBarView.webContents.loadFile(path.join(__dirname, 'session-bar.html'), {
    query: { t: currentTheme(), title: title || '', mode: modeLabel || '' }
  });
  sessionBarView.webContents.once('did-finish-load', () => sendSessionBarState());
  layout();
  return sessionBarView;
}

// 打开会话：设备页「连接/文件管理/终端」统一入口。地址由 devices.js
// 生成（裸 id＋viewmode，永不生成 gotonode 冷链）；会话只在本视图内
// 打开，不整页跳、不新开窗口。拨号基址走 qf-relay 选路（2026-12-13
// 补做⑧）：宣告列表→白名单→三级回退，选中 relay.url 拼深链；选路
// 降级（列表空/失败/耗尽）按 QF-RELAY-1 §2.3 不新开会话、提示重试，
// 不硬编码兜底。选路是异步的，openSeq 防连点/过期结果覆盖新会话。
let openSessionSeq = 0;
async function openSession(nodeId, name, mode) {
  if (!win || win.isDestroyed()) return;
  if (desktopWindow.active()) {
    toolbarView.webContents.send('qf-shot-feedback', { ok: false, text: '请先断开独立窗口中的会话' });
    desktopWindow.focus();
    return;
  }
  const seq = ++openSessionSeq;
  let base = null;
  try {
    const sel = await sessionWiring.resolveSessionBase();
    if (seq !== openSessionSeq || !win || win.isDestroyed()) return; // 已被更新的开会话取代
    if (!sel.ok) {
      bootLog('openSession.relay-degraded', sel.kind + ' ' + sel.reason);
      try {
        if (toolbarView && !toolbarView.webContents.isDestroyed()) {
          toolbarView.webContents.send('qf-shot-feedback', { ok: false, text: sel.message + '，请稍后重试' });
        }
      } catch (e) { /* ignore */ }
      return;
    }
    base = sel.baseUrl;
    try { sessionRelayOrigin = new URL(base).origin; } catch (e) { sessionRelayOrigin = ''; }
  } catch (e) {
    bootLog('openSession.relay-throw', e && e.message || String(e));
    return;
  }
  const url = devicesMod.sessionUrl(base, nodeId, mode);
  if (!url) return;
  if (browsingExt) { browsingExt = false; extReturnGate = false; extReturnRecheck = false; }
  sessionCtx = { nodeId: devicesMod.bareNodeId(nodeId), name: String(name || ''), mode, modeLabel: devicesMod.MODE_LABELS[mode] || '', url, state: 'connecting', connectingSince: Date.now(), badStreak: 0 };
  // RC-03/07/08/09/10：会话绑定（sessionId 取票据会话 id，agentId 取
  // 被控端节点 id）；绑定失败只记 bootLog，不阻塞开会话。绑定后启动
  // 会话层接线：画质探针测量采样＋录像 start（策略 off 不录）。
  try {
    const sid = reconnectTicketStore.getSessionId();
    if (sid) {
      qfProtocol.bindSession({ sessionId: sid, agentId: sessionCtx.nodeId, deviceId: sessionCtx.nodeId });
      sessionWiring.start({ sessionId: sid, deviceId: sessionCtx.nodeId });
    } else bootLog('qfprotocol.bind-skip', 'no-session-id');
  } catch (e) { bootLog('qfprotocol.bind-throw', e && e.message || String(e)); }
  createSessionView();
  if (typeof startSessionStatePoll === 'function') startSessionStatePoll(sessionCtx);
  ensureSessionBarView(sessionCtx.name || '远程会话', devicesMod.MODE_LABELS[mode] || '');
  viewMgr.switchTo('session');
  applyViewVisibility();
  layout();
  broadcastViewState();
  if (sessionView && !sessionView.webContents.isDestroyed()) {
    try { sessionView.webContents.loadURL(url); } catch (e) { /* ignore */ }
  }
  if (!win.isVisible()) win.show();
  win.focus();
  focusDesktopContent();
}

// 断开会话并返回：卸载会话页（relay 随页关闭真正断开），回设备页。
function closeSession({ stay = false } = {}) {
  const detached = desktopWindow.active();
  const returnFocus = detached ? desktopWindow.focused() : desktopChromeActive() && win.isFocused();
  openSessionSeq++; // 作废在途选路结果，防关会话后又被打开
  // 会话层接线停采样；探针停＋录制 end 由 unbindSession 做。
  try { sessionWiring.stop(); } catch (e) { /* ignore */ }
  sessionRelayOrigin = '';
  // RC-03/07/08/09/10：会话解绑（停探针、尝试结束录制 best-effort、清绑定）。
  try { qfProtocol.unbindSession('session-close'); } catch (e) { /* ignore */ }
  if (typeof stopSessionStatePoll === 'function') stopSessionStatePoll();
  setSessionState('lost');
  sessionCtx = null;
  if (detached) disposeDesktopWindow();
  if (sessionView && !sessionView.webContents.isDestroyed()) {
    try { sessionView.webContents.loadURL('about:blank'); } catch (e) { /* ignore */ }
  }
  viewMgr.markUnloaded('session');
  if (stay || !win || win.isDestroyed()) return;
  if (detached && returnFocus) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  if (detached && activeKey() !== 'devices' && activeKey() !== 'session') return; // preserve host tab
  if (viewMgr.state().loggedIn) showView('devices');
  else showView('console');
  if (returnFocus && activeKey() === 'devices' && !gateDecision && !browsingExt &&
      devicesView && !devicesView.webContents.isDestroyed()) {
    try { devicesView.webContents.focus(); } catch (e) { /* 视图正在关闭 */ }
  }
}

// 设备清单：探针在控制台视图的同源上下文里执行（自带登录会话，与网页
// 版控制台发探针同一条路），应答回主进程归一后下发设备页。本地页直连
// WS 带不上会话 cookie 会被服务端以 noauth 关闭（真环境实测），故不走
// 页面直连。视图不在/未登录/探针失败一律如实回 ok:false，设备页给重
// 试态，绝不冒充空列表。
async function fetchDevicesModel() {
  // r12②：三路早退各记一行 bootLog——r11 误诊为“探针重试未生效”，实为
  // 失败的 load() 在此早退、从未进入探针；下次同类问题凭日志直接定性。
  // 调用方只有设备页 load()（创建/reset/刷新点击）与自愈 resolveOwnNodeId
  // （启动＋手动重试），无高频源，不刷屏。
  if (!view || view.webContents.isDestroyed()) { bootLog('devicesModel.early-fail', 'no-console-view'); return { ok: false, reason: 'no-console-view' }; }
  if (!viewMgr.state().loggedIn) { bootLog('devicesModel.early-fail', 'not-logged-in'); return { ok: false, reason: 'not-logged-in' }; }
  let wsUrl = '';
  try {
    const u = new URL(((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)));
    wsUrl = (u.protocol === 'https:' ? 'wss://' : 'ws://') + u.host + devicesMod.CONTROL_WS_PATH;
  } catch (e) { bootLog('devicesModel.early-fail', 'bad-console-url'); return { ok: false, reason: 'bad-console-url' }; }
  let raw = null;
  // r11②：首刷竞速重试——登录后控制台视图未必已就绪，单次探针失败
  // 不再直接报“没能读取”，先在主进程侧自动重试（最多 3 次、间隔
  // 1 秒），仍无应答才回 ok:false 让设备页给重试态。首试探针超时
  // 6s、后试 4s；执行抛错（视图已销毁等）与无应答分开归因。
  try {
    const r = await devicesMod.probeWithRetry(async (attempt) => {
      return await view.webContents.executeJavaScript(
        devicesMod.buildProbeCall(wsUrl, attempt === 1 ? 6000 : 4000), true);
    }, 3, 1000);
    raw = r.value;
    if (r.attempts > 1) bootLog('devicesModel.probe-retry', 'attempts=' + r.attempts);
    if (!raw || typeof raw !== 'object') return { ok: false, reason: r.threw ? 'probe-exec-failed' : 'probe-timeout' };
  } catch (e) { return { ok: false, reason: 'probe-exec-failed' }; }
  return { ok: true, model: devicesMod.normalizeNodes(raw.nodes, raw.meshes) };
}
trustedHandle('qf-devices-list', () => fetchDevicesModel());
trustedOn('qf-devices-open', (event, payload) => {
  if (!payload || !payload.nodeId) return;
  openSession(payload.nodeId, payload.name, payload.mode);
});
trustedOn('qf-sessionbar-back', (event) => {
  if (sessionBarView && event.sender === sessionBarView.webContents && sessionCtx &&
      (desktopWindow.active() || activeKey() === 'session')) closeSession();
});
trustedOn('qf-sessionbar-window', (event, action) => desktopWindow.command(event.sender, action));

// 预加载：登录成功后空闲分批创建（步间 1200ms），只建不切，
// 用户点击时多半已是加载完成的登录态页面。
function schedulePreload() {
  // D-06 安全模式：不预加载社交视图（好友/聊天/论坛）。
  if (safeMode) return;
  if (PREVIEW || preloadTimer) return;
  const step = () => {
    preloadTimer = null;
    if (!win || win.isDestroyed()) return;
    const key = viewMgr.nextPreload();
    if (!key) {
      // 社交视图预加载收尾后单独预加载首页视图（2.3.1）：创建前要先做
      // 会话 cookie 移植（跨源），故不进 views.js 的社交调度序列。
      if (!homePreloaded) {
        homePreloaded = true;
        createHomeView();
        loadHomeView().catch(() => {});
      }
      return;
    }
    createSocialView(key);
    const v = socialViews[key];
    if (v && !v.webContents.isDestroyed()) {
      if (key === 'forum') loadForumView().catch(() => {});
      else v.webContents.loadURL(socialUrls()[key]);
    }
    preloadTimer = setTimeout(step, 1200);
  };
  preloadTimer = setTimeout(step, 1200);
}

// ---------- 论坛入口令牌交接（2.3.0 H 线） ----------
// 论坛在隧道源、控制台在直连源，跨源时控制台 cookie 不跟随，照管理页
// 的模式交接：主进程拿分区里的控制台会话向论坛换一次性令牌（60 秒
// 单次），再让视图打开换发地址落论坛本站会话，全程不出现第二次登录。
// 换不到令牌（没登录/已手动退出论坛）就直开论坛页：同源场景页面自己
// 会再试单点登录，实在不行才落到论坛自己的登录框（独立网页口径）。
async function openForum() { showView('forum'); }

// ---------- 聊天静默解锁（2.3.0 H 线） ----------
// 聊天页（与好友同在域名聚合源）加载完后轮询页面状态：单点登录已落定且钥匙
// 还锁着、保险箱里有记住的登录密码、非手动退出 → 把密码递进页面调
// qfShellUnlock 静默解开。页面已无解锁框：没记住密码或解不开即停手，
// 页面显示不可用提示。只试一轮，不重试。
const CHAT_URL_PREFIX = ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.friendsUrl) ? isoBoot.friendsUrl : FRIENDS_URL)).replace(/\/friends$/, '/chat');
let chatUnlockBusy = false;
async function maybeChatUnlock(url, wcOverride) {
  if (PREVIEW || chatUnlockBusy) return;
  if (!url || !url.startsWith(CHAT_URL_PREFIX)) return;
  if (settings.auth.manualLogout) return;
  // 凭据只决定「密码路径」是否可用，不再整体早退；设备路径独立判断（L 线）
  const creds = credStore.has() ? credStore.load() : null;
  const wc = wcOverride || (view && !view.webContents.isDestroyed() ? view.webContents : null);
  if (!wc || wc.isDestroyed()) return;
  chatUnlockBusy = true;
  try {
    for (let i = 0; i < 40; i++) {
      if (wc.isDestroyed() || !wc.getURL().startsWith(CHAT_URL_PREFIX)) return;
      let st = null;
      try { st = await wc.executeJavaScript("typeof window.qfChatState === 'function' ? window.qfChatState() : null", true); } catch (e) { /* 页面未就绪 */ }
      if (st) {
        // —— 设备静默解锁（L 线）：与密码路径并行、互不依赖，置于密码路径之前 ——
        const devDecision = autologinMod.planChatDevice({
          manualLogout: false, hasToken: !!st.hasToken,
          locked: !!st.locked, unlocked: !!st.unlocked,
          hasShellDeviceCopy: !!st.hasShellDeviceCopy
        });
        if (devDecision.action === 'device-unlock' || devDecision.action === 'device-enroll') {
          const keyB64 = deviceKeyStore.ensure();
          if (keyB64) {
            try {
              await wc.executeJavaScript(devDecision.action === 'device-unlock'
                ? autologinMod.buildChatDeviceUnlockScript(keyB64)
                : autologinMod.buildChatDeviceEnrollScript(keyB64), true);
            } catch (e) { /* ignore */ }
            if (devDecision.action === 'device-unlock') return; // 已递入，等页面自行进入会话
            // enroll 为后台动作，递入后继续本轮既有逻辑即可
          }
        }
        const decision = autologinMod.planChatUnlock({
          hasCreds: !!creds, manualLogout: false,
          hasToken: !!st.hasToken, locked: !!st.locked, unlocked: !!st.unlocked
        });
        if (decision.action === 'silent-unlock') {
          try { await wc.executeJavaScript(autologinMod.buildChatUnlockScript(creds.password), true); } catch (e) { /* ignore */ }
          return;
        }
        if (decision.reason === 'already-unlocked') return;
        // no-chat-session / not-locked：等单点登录落定后再判，继续轮询
      }
      await new Promise(r => setTimeout(r, 250));
    }
  } finally { chatUnlockBusy = false; }
}

// ---------- 关于窗口（单例，按当前主题打开） ----------
let aboutWin = null;
function openAbout() {
  if (aboutWin && !aboutWin.isDestroyed()) { aboutWin.focus(); return; }
  const aboutSize = clampSizeToWorkArea(480, 780);
  aboutWin = new BrowserWindow({
    width: aboutSize.width,
    height: aboutSize.height,
    frame: false,
    resizable: false,
    center: true,
    title: '关于 QFRemote',
    backgroundColor: windowBgColor(),
    backgroundMaterial: windowBackgroundMaterial(),
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'about-preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  aboutWin.loadFile(path.join(__dirname, 'about.html'), {
    query: { v: app.getVersion(), d: BUILD_INFO.buildDate || '—', u: ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)), t: currentTheme() }
  });
  viewRegistry.register('about', aboutWin, { kind: 'window' }); // S-001
  aboutWin.on('closed', () => { viewRegistry.unregister('about'); aboutWin = null; });
}

// ---------- 预览截图（开发自检用，产物由外部脚本拼版） ----------
let captured = false;
async function captureWindowPreview() {
  if (captured || !PREVIEW_DIR) return;
  captured = true;
  try {
    const t = await toolbarView.webContents.capturePage();
    fs.writeFileSync(path.join(PREVIEW_DIR, '_pv_toolbar.png'), t.toPNG());
    const c = await view.webContents.capturePage();
    fs.writeFileSync(path.join(PREVIEW_DIR, '_pv_content.png'), c.toPNG());
  } catch (e) { /* ignore */ }
  app.exit(0);
}
// 更新自测流程（仅 QFREMOTE_PREVIEW=update 时走，配合 QFREMOTE_RELEASE_URL 假清单）：
// 轮询等自动检查出「有新版」-> 打开关于面板，先截一轮（徽标+关于）->
// 在关于页点「下载更新」按钮走真实下载路径 -> 轮询到 phase=downloaded 再截一轮 -> 退出。
async function captureAboutPreview(name) {
  if (!PREVIEW_DIR || !aboutWin || aboutWin.isDestroyed()) return;
  try {
    const img = await aboutWin.webContents.capturePage();
    fs.writeFileSync(path.join(PREVIEW_DIR, name), img.toPNG());
  } catch (e) { /* ignore */ }
}
async function captureToolbarContent(namePrefix) {
  if (!PREVIEW_DIR) return;
  try {
    const t = await toolbarView.webContents.capturePage();
    fs.writeFileSync(path.join(PREVIEW_DIR, namePrefix + '_toolbar.png'), t.toPNG());
    const c = await view.webContents.capturePage();
    fs.writeFileSync(path.join(PREVIEW_DIR, namePrefix + '_content.png'), c.toPNG());
  } catch (e) { /* ignore */ }
}
async function runUpdatePreviewFlow() {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  try {
    for (let i = 0; i < 60 && updateState.phase !== 'available'; i++) await sleep(500);
    openAbout();
    await sleep(1500);
    await captureToolbarContent('_pv_upd1');
    await captureAboutPreview('_pv_about1.png');
    if (aboutWin && !aboutWin.isDestroyed()) {
      await aboutWin.webContents.executeJavaScript("document.getElementById('dlUpdate').click()");
    }
    // 演练专用（QFREMOTE_PREVIEW_PROGRESS_SHOTS=1）：下载途中定时截关于窗，留进度推进证据
    let progN = 0;
    for (let i = 0; i < 240 && updateState.phase !== 'downloaded' && updateState.phase !== 'download-failed'; i++) {
      await sleep(500);
      if (process.env.QFREMOTE_PREVIEW_PROGRESS_SHOTS === '1' && i % 8 === 4 && progN < 6) { progN++; await captureAboutPreview('_pv_about_prog' + progN + '.png'); }
    }
    await sleep(800);
    await captureToolbarContent('_pv_upd2');
    await captureAboutPreview('_pv_about2.png');
    // 演练专用（QFREMOTE_PREVIEW_UPDATE_INSTALL=1）：继续点「安装更新并重启」走完交接
    if (process.env.QFREMOTE_PREVIEW_UPDATE_INSTALL === '1' && updateState.phase === 'downloaded' && aboutWin && !aboutWin.isDestroyed()) {
      await aboutWin.webContents.executeJavaScript("document.getElementById('openInst').click()");
      await sleep(3000); // 安装拉起后主进程会自行 app.quit；走到这里说明未退出，结果照写
    }
    try {
      fs.writeFileSync(path.join(PREVIEW_DIR, '_pv_update_result.json'), JSON.stringify({
        phase: updateState.phase,
        availableVersion: updateState.manifest ? updateState.manifest.version : null,
        download: updateState.download,
        error: updateState.error
      }, null, 2));
    } catch (e) { /* ignore */ }
  } catch (e) { /* ignore */ }
  app.exit(0);
}

async function captureSplashPreview() {
  if (captured || !PREVIEW_DIR || !splash) return;
  captured = true;
  try {
    const img = await splash.webContents.capturePage();
    fs.writeFileSync(path.join(PREVIEW_DIR, '_pv_splash.png'), img.toPNG());
  } catch (e) { /* ignore */ }
  app.exit(0);
}

// ---------- 工具栏 IPC ----------
trustedOn('qf-nav', (event, action) => {
  if (!view) return;
  const wc = activeWc() || view.webContents;
  switch (action) {
    case 'popout-desktop':
      if (toolbarView && event.sender === toolbarView.webContents) openDesktopWindow();
      break;
    case 'back': if (wc.canGoBack()) wc.goBack(); break;
    case 'forward': if (wc.canGoForward()) wc.goForward(); break;
    case 'refresh': wc.reload(); break;
    // 主页 = 回设备列表（控制台视图）：在别的视图时只切回、状态在位；
    // 已在控制台时保持原口径，重新加载控制台首页。
    case 'home':
      // 主页＝回设备列表（2.3.2 收编）：会话中先断开回列表；已登录落
      // 新版设备页；未登录维持控制台原口径（登录引导面在控制台视图）。
      if (activeKey() === 'session') closeSession();
      else if (viewMgr.state().loggedIn) showView('devices');
      else if (activeKey() !== 'console') showView('console');
      else if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(isoBoot.consoleUrl);
      else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(CONSOLE_URL);
      break;
    case 'friends': showView('friends'); break;
    case 'chat': showView('chat'); break;
    case 'forum': showView('forum'); break;
    case 'home-page': showView('home'); break;
    case 'register': showView('console'); view.webContents.loadURL(REGISTER_URL); break;
  }
});

trustedOn('qf-win', (event, action) => {
  if (!win) return;
  if (action === 'min') win.minimize();
  else if (action === 'max') { win.isMaximized() ? win.unmaximize() : win.maximize(); }
  else if (action === 'close') win.close();
});

trustedHandle('qf-autolaunch-get', () => {
  if (IS_TEST) return false; // TEST 隔离：不注册 Windows 自启动。
  try { return app.getLoginItemSettings().openAtLogin; } catch (e) { return false; }
});
trustedOn('qf-autolaunch-set', (event, on) => {
  if (IS_TEST) return; // TEST 隔离：不注册 Windows 自启动。
  try { app.setLoginItemSettings({ openAtLogin: !!on }); } catch (e) { bootLog('autolaunch.set-failed', e && e.message || String(e)); }
});

trustedHandle('qf-version', () => app.getVersion());
trustedHandle('qf-ui-state', () => ({
  zoomPercent: Math.round(currentZoom() * 100),
  fullScreen: win ? win.isFullScreen() : false,
  alwaysOnTop: win ? win.isAlwaysOnTop() : false,
  theme: currentTheme(),
  // W1：工具栏冷启动要一次拿到 mode＋resolved，不能只靠 ?t=（只含 resolved）。
  themeMode: currentThemeMode(),
  themeResolved: currentTheme(),
  probe: lastProbe
}));
// P0-2：控制台页初次加载同步主题（只读：mode＋resolved，无任何设置写操作）。
trustedHandle('qf-theme-state-get', () => ({ mode: currentThemeMode(), resolved: currentTheme() }));
trustedOn('qf-zoom', (event, action) => zoomStep(action));
trustedOn('qf-fs-toggle', () => toggleFullscreen());
trustedOn('qf-top-toggle', () => toggleTop());

// ---------- 主题切换（三态：跟随系统 → 浅色 → 深色 → 跟随系统，W1 定夺） ----------
// applyThemeBroadcast：重算解析主题后统一落地——全部 BrowserWindow 改底色
// （W9 开关打开时走透明底）、全部 WebContentsView 改底色、向全部 webContents
// 发 resolved（qf-theme-state，内容页只认识 dark/light）＋向工具栏发 mode
// （qf-theme-mode {mode, resolved}，工具栏三态按钮要区分“跟随系统且深色”
// 与“手动深色”）。广播走 webContents.getAllWebContents() 去重，不再手写
// 视图清单（旧清单会漏 about/lock 独立窗口与 splash 存活态）。
function applyThemeBroadcast() {
  const resolved = currentTheme();
  const mode = currentThemeMode();
  if (win && !win.isDestroyed()) win.setBackgroundColor(windowBgColor());
  for (const w of BrowserWindow.getAllWindows()) {
    try { if (!w.isDestroyed()) w.setBackgroundColor(windowBgColor()); } catch (e) { /* ignore */ }
  }
  // W-32：全部 WebContentsView 统一改底色，不只发状态等各页自己换肤。
  const allViews = [];
  if (view) allViews.push(view);
  for (const k of Object.keys(socialViews)) if (socialViews[k]) allViews.push(socialViews[k]);
  if (homeView) allViews.push(homeView);
  if (devicesView) allViews.push(devicesView);
  if (sessionView) allViews.push(sessionView);
  if (gateView) allViews.push(gateView);
  if (sessionBarView) allViews.push(sessionBarView);
  if (extBarView) allViews.push(extBarView);
  for (const v of allViews) {
    try { v.setBackgroundColor(contentBg()); } catch (e) { /* ignore */ }
  }
  const seen = new Set();
  for (const wc of webContents.getAllWebContents()) {
    try {
      if (!wc || wc.isDestroyed() || seen.has(wc.id)) continue;
      seen.add(wc.id);
      if (devicesView && wc === devicesView.webContents) sendDeviceTheme();
      else wc.send('qf-theme-state', resolved);
      wc.send('qf-theme-mode', { mode, resolved });
    } catch (e) { /* ignore */ }
  }
  // 正停在断线页的话，立刻按新主题重画（不增加失败计数）
  if (offlineActive && view) showOfflinePage(true);
}
function cycleThemeMode() {
  const mode = currentThemeMode();
  const nextMode = mode === 'system' ? 'light' : mode === 'light' ? 'dark' : 'system';
  settings.theme = nextMode;
  saveSettings();
  applyThemeBroadcast();
}
trustedOn('qf-theme-toggle', () => cycleThemeMode());
// 主题选择只由 Web 选择器提交；主进程在已登录的当前窗口只读固定的 /me。
// 不接受渲染器 ID/颜色/URL，不覆盖用户的三态选择，不把账号外观存入全局设置。
let accountThemeSeq = 0, accountTheme = null, accountThemeTimer = null;
function accountThemeOwner() {
  if (IS_TEST || PREVIEW || appQuitting || !win || win.isDestroyed() || !viewMgr.state().loggedIn ||
      settings.auth.manualLogout || gateDecision || gateForced) return '';
  return typeof gateUsername === 'string' ? gateUsername : '';
}
function deviceThemeAccent() {
  const a = accountTheme;
  if (!a || a.owner !== accountThemeOwner() || Date.now() >= a.until) return null;
  return { mode: a.theme.mode, accent: a.theme.accent };
}
function sendDeviceTheme() {
  try {
    const wc = devicesView && devicesView.webContents;
    if (wc && !wc.isDestroyed()) wc.send('qf-theme-state', currentTheme(), deviceThemeAccent());
  } catch (_) { /* 视图可能正在重建 */ }
}
function publishAccountTheme() {
  sendDeviceTheme();
  try {
    const id = deviceThemeAccent() ? accountTheme.theme.id : 'classic';
    if (win && !win.isDestroyed()) win.setIcon(path.join(__dirname, 'build', themeCatalog.iconFileForTheme(id)));
  } catch (_) { /* 当前窗口可能已关闭 */ }
}
function clearAccountTheme() {
  ++accountThemeSeq;
  if (accountThemeTimer) clearTimeout(accountThemeTimer);
  accountThemeTimer = null;
  if (accountTheme) { accountTheme = null; publishAccountTheme(); }
}
async function refreshAccountTheme() {
  const owner = accountThemeOwner();
  if (!owner) return clearAccountTheme();
  if (accountTheme && accountTheme.owner !== owner) clearAccountTheme();
  const n = ++accountThemeSeq;
  // 有限权益按更早到期时刻收回；最长 60 秒，超时先清再读，断网不续。
  let deadline = Date.now() + 60000;
  let r;
  try { r = await extRequest('GET', new URL('/theme/api/me', ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL))).href, null, { retries: 0 }); }
  catch (_) { /* 读取失败不冒充已同步 */ }
  if (n !== accountThemeSeq) return;
  const j = r && r.json;
  const theme = j && themeCatalog.THEME_CATALOG.find(t => t.id === j.selected);
  if (theme && theme.tier === 'pro' && j.proUntil != null) {
    if (!Number.isFinite(j.proUntil)) return clearAccountTheme();
    deadline = Math.min(deadline, j.proUntil);
  }
  // 换号时本地标签可能滞后；必须由当前 /me 的服务端本人字段再次确认。
  if (owner !== accountThemeOwner() || Date.now() >= deadline || !r || r.status !== 200 ||
      !j || j.ok !== true || j.username !== owner.toLowerCase() || j.storageUnavailable ||
      !theme || !j.theme || j.theme.id !== theme.id ||
      j.theme.tier !== theme.tier || j.theme.mode !== theme.mode ||
      (theme.tier === 'pro' && j.proActive !== true)) return clearAccountTheme();
  if (accountThemeTimer) clearTimeout(accountThemeTimer);
  accountThemeTimer = null;
  accountTheme = { owner, theme, until: theme.tier === 'pro' ? deadline : Infinity };
  if (theme.tier === 'pro') {
    const lease = accountTheme;
    accountThemeTimer = setTimeout(() => {
      if (accountTheme !== lease) return;
      clearAccountTheme();
      if (accountThemeOwner() === owner) void refreshAccountTheme();
    }, Math.max(0, deadline - Date.now()));
  }
  publishAccountTheme();
}
function watchThemeSelection(ses) {
  if (IS_TEST || PREVIEW) return;
  // 仅以现有选择器的请求完成为刷新信号，不读其内容；/me 不在过滤器内。
  const origin = new URL(((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL))).origin;
  const urls = ['list', 'select', 'custom'].map(name => origin + '/theme/api/' + name + '*');
  ses.webRequest.onCompleted({ urls }, d => {
    if (d.statusCode !== 200 || ![view, homeView].some(v => v && !v.webContents.isDestroyed() &&
        v.webContents.id === d.webContentsId)) return;
    let url;
    try { url = new URL(d.url); } catch (_) { return; }
    if (url.origin !== origin) return;
    if ((d.method === 'GET' && url.pathname === '/theme/api/list') ||
        (d.method === 'POST' && ['/theme/api/select', '/theme/api/custom'].includes(url.pathname))) {
      void refreshAccountTheme();
    }
  });
}
// 系统深浅变化时，只有 mode 为 system（或无键）才跟随；手动 light/dark 不动。
// 注册一次（app ready 后），退出时移除，防热重载重复注册。
let themeUpdatedRegistered = false;
function registerThemeUpdatedListener() {
  if (themeUpdatedRegistered) return;
  themeUpdatedRegistered = true;
  nativeTheme.on('updated', () => {
    if (currentThemeMode() !== 'system') return;
    applyThemeBroadcast();
  });
  app.once('will-quit', () => {
    try { nativeTheme.removeAllListeners('updated'); } catch (e) { /* ignore */ }
    themeUpdatedRegistered = false;
  });
}

// ---------- 工具栏溢出菜单（W2 定夺＋死区定夺 A，2026-11-14，大肥鱼） ----------
// DOM 下拉菜单在 52px 工具栏视图里会被裁掉（视图本身只有 52px 高，且 body
// overflow:hidden），故溢出菜单走原生 Electron Menu（主进程建菜单、按钮位置
// 弹出；键盘导航／Escape／点外部关闭均为原生行为）。渲染端（toolbar.html）
// 量测溢出后决定进菜单的控件集合，点“更多”时把 id 清单＋按钮位置发过来；
// 主进程只认白名单 id，标签与动作一律由主进程定，不信任渲染端传来的文案。
// 菜单项顺序＝移入优先级（关于→论坛→注册→还原→截图→隐私锁→主题）。
const OVERFLOW_MENU_ITEMS = {
  aboutBtn: { label: '关于 QFRemote', run: () => openAbout() },
  navForum: { label: '论坛', run: () => { if (view) showView('forum'); } },
  registerBtn: { label: '注册新账号', run: () => { if (view) { showView('console'); view.webContents.loadURL(REGISTER_URL); } } },
  zoomReset: { label: '重置缩放（100%）', run: () => zoomStep('reset') },
  shotBtn: { label: '截图', run: () => doScreenshot() },
  lockBtn: { label: '隐私锁', run: () => openLockWindow() }
};
trustedOn('qf-overflow-menu', (event, payload) => {
  if (!win || win.isDestroyed()) return;
  const p = payload || {};
  const ids = Array.isArray(p.items)
    ? p.items.filter((id) => id === 'themeBtn' || Object.prototype.hasOwnProperty.call(OVERFLOW_MENU_ITEMS, id))
    : [];
  if (ids.length === 0) return;
  // 主题项标签按当前档动态化（写下一档动作）：跟随系统→切浅色，浅色→切深色，深色→切跟随系统。
  const mode = currentThemeMode();
  const themeLabel = mode === 'system' ? '切换主题：切到浅色' : mode === 'light' ? '切换主题：切到深色' : '切换主题：切到跟随系统';
  const template = ids.map((id) => {
    if (id === 'themeBtn') return { label: themeLabel, click: () => cycleThemeMode() };
    return { label: OVERFLOW_MENU_ITEMS[id].label, click: () => OVERFLOW_MENU_ITEMS[id].run() };
  });
  const menu = Menu.buildFromTemplate(template);
  const x = Number(p.x), y = Number(p.y);
  // x/y 是工具栏视图内的按钮位置（视图在窗口 (0,0)，即窗口客户区坐标）；
  // Menu.popup 有 window 时按窗口坐标定位（官方 Context Menu 指南同款写法）；
  // A1 真机须核对菜单落在按钮正下方。
  if (Number.isFinite(x) && Number.isFinite(y)) menu.popup({ window: win, x: Math.round(x), y: Math.round(y) });
  else menu.popup({ window: win });
});

// ---------- 探活 ----------
trustedHandle('qf-probe-get', () => lastProbe);
trustedHandle('qf-probe-now', async () => runProbe());

// ---------- 一键截图：当前控制台画面存到下载文件夹（工具栏按钮与 F9 共用） ----------
async function doScreenshot() {
  const feedback = (ok, text) => {
    if (toolbarView && !toolbarView.webContents.isDestroyed()) {
      toolbarView.webContents.send('qf-shot-feedback', { ok, text });
    }
  };
  const awc = activeWc();
  if (!awc) { feedback(false, '截图失败：页面未就绪，请稍后再试。'); return; }
  try {
    const img = await awc.capturePage();
    if (img.isEmpty()) { feedback(false, '截图失败：画面为空，请稍后再试。'); return; }
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = 'QFRemote-' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) +
      '-' + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds()) + '.png';
    fs.writeFileSync(path.join(app.getPath('downloads'), name), img.toPNG());
    feedback(true, '截图已保存到下载文件夹：' + name);
  } catch (e) {
    feedback(false, '截图失败：' + e.message);
  }
}
trustedOn('qf-screenshot', () => doScreenshot());

// ---------- 软件内更新（v1.0.3，机制在 update.js） ----------
// 启动自动查一次 + 关于面板手动查；失败一律安静（只记状态，不弹任何框）。
// v1.0.4 更新政策（用户 09:43 亲定）：运行中发现新版只提醒不强制——工具栏徽标
// + 关于面板说明，一次会话只提醒一次；待更新状态落盘进 qf-settings（退出也留着）；
// 下次启动先过一道「启动门」（见文件下方 startupUpdateGate）：待更还在且能连上
// 服务器 -> 先出强制更新页再进控制台；连不上 -> 放行，强制只在启动那一下执行。
let updateState = { phase: 'idle', available: false, checkedAt: null, manifest: null, error: null, download: null };
let updateChecking = false;
let updateDownloading = false;
// D-04/D-05：本机安装方式（启动时判定一次）：installed=安装版，portable=便携版
// （install-mode.txt；无标记即老版本安装版）。便携版只提示＋下 ZIP，不走
// 安装包、不进启动强更门、不转安装版。
const updateInstallMode = updater.detectInstallMode(path.dirname(process.execPath));
// D-05：更新设置（qf-settings.update）：enabled 总开关（默认开；只关自动
// 检查，手动检查仍可用）、askBeforeDownload 下载前先问（默认关；开时下载
// 须经一次显式确认）。集中管理环境变量 QFREMOTE_DISABLE_UPDATE=1 关全部
// 检查（含手动），见 update.js。
function updateSettings() {
  const u = (settings && settings.update && typeof settings.update === 'object') ? settings.update : {};
  return { enabled: u.enabled !== false, askBeforeDownload: u.askBeforeDownload === true };
}
// D-03：有无进行中的远程会话（sessionCtx 非空即会话中）。更新检查/下载/
// 安装三道门共用这一判定。
function hasActiveSession() { return !!sessionCtx; }
let updateFailures = 0; // 连续自动检查失败次数（D-03 退避用；成功或手动检查清零）
let updateRetryTimer = null;
function scheduleAutoUpdateCheck(delayMs) {
  if (updateRetryTimer) clearTimeout(updateRetryTimer);
  if (!delayMs || delayMs <= 0) return;
  updateRetryTimer = setTimeout(() => { updateRetryTimer = null; runUpdateCheck(5000, { auto: true }).catch(() => {}); }, delayMs);
}
// 待更新落盘：只存清单要点 + 发现时的本机版本，够启动门复核与强更页展示用
function persistPendingUpdate(manifest) {
  if (!manifest || !manifest.version) return;
  settings.pendingUpdate = {
    version: manifest.version,
    notes: manifest.notes || '',
    url: manifest.url,
    sha256: manifest.sha256,
    size: manifest.size,
    fromVersion: app.getVersion(),
    foundAt: new Date().toISOString()
  };
  saveSettings();
}
function clearPendingUpdate() {
  if (settings.pendingUpdate) { delete settings.pendingUpdate; saveSettings(); }
}
// 待更版本已不比本机新（典型场景：新版装好了）-> 自动清除标记
function dropStalePending() {
  const p = settings.pendingUpdate;
  if (p && p.version && updater.compareVersions(p.version, app.getVersion()) <= 0) clearPendingUpdate();
}
// 启动时若已有落盘待更，先把它摆进更新状态：工具栏徽标与关于说明立刻有数，
// 不等本会话第一次检查（离线打开软件时也提醒得到）。
function seedUpdateStateFromPending() {
  const p = settings.pendingUpdate;
  if (p && p.version && updater.compareVersions(p.version, app.getVersion()) > 0) {
    updateState = {
      phase: 'available', available: true, checkedAt: p.foundAt || null,
      manifest: { version: p.version, notes: p.notes || '', url: p.url, sha256: p.sha256, size: p.size },
      error: null, download: null
    };
  }
}
function broadcastUpdate() {
  if (toolbarView && !toolbarView.webContents.isDestroyed()) {
    toolbarView.webContents.send('qf-update-state', updateState);
  }
  if (aboutWin && !aboutWin.isDestroyed()) {
    aboutWin.webContents.send('qf-update-state', updateState);
  }
}
let forceSnoozed = false; // W-12③：强更放行后，本会话内不再重复弹强更提醒
async function runUpdateCheck(timeoutMs, opts) {
  if (IS_TEST) return updateState; // TEST 隔离：禁用实际更新检查。
  // 检查不得在下载或安装交接中途替换清单，避免旧包显示成新版本。
  if (updateChecking || updateDownloading || installerLaunchPending) return updateState;
  if (forceSnoozed) return updateState;
  const auto = !!(opts && opts.auto);
  // 定时检查不能打断已确认的重试入口；手动重查才开启新的清单周期。
  if (auto && ['downloaded', 'confirm-download'].includes(updateState.phase)) return updateState;
  updateChecking = true;
  updateState = Object.assign({}, updateState, { phase: 'checking', error: null, download: null });
  broadcastUpdate();
  // D-03/D-05：自动检查走三道跳过门（总开关关／会话中／计费连接），跳过不记
  // 错误、不弹提醒，按退避间隔再约；手动检查（关于面板）只查清单，不下载，
  // 跳过会话与计费两道门。
  const r = await updater.checkForUpdate(app.getVersion(), timeoutMs, {
    manual: !auto,
    hasActiveSession: hasActiveSession,
    updateEnabled: updateSettings().enabled
  });
  updateChecking = false;
  if (r.skipped) {
    updateState = Object.assign({}, updateState, { phase: 'skipped', available: false, error: null, skipped: r.skipped });
    broadcastUpdate();
    // 总开关关闭时不再约（等用户手动开）；其余跳过按退避间隔再约。
    if (auto && r.skipped !== 'disabled') {
      scheduleAutoUpdateCheck(updater.nextRetryDelayMs({ activeSession: r.skipped === 'active-session', metered: r.skipped === 'metered', consecutiveFailures: 0 }));
    }
    return updateState;
  }
  updateState = {
    phase: r.error ? 'error' : (r.available ? 'available' : 'latest'),
    available: r.available,
    checkedAt: new Date().toISOString(),
    manifest: r.manifest,
    error: r.error,
    download: null
  };
  // 落盘口径：查到有新版就记下待更；查实已是最新（没报错且不比本机新）就把过期待更清掉。
  // 本会话内查到新版也只落盘 + 提醒，绝不在运行中转强制——强制只在启动门执行。
  if (r.available && r.manifest) persistPendingUpdate(r.manifest);
  else if (!r.error) dropStalePending();
  // D-03：失败退避——自动检查连续失败时 30 分钟后再约，不立即反复查；
  // 成功或手动检查清零。
  if (r.error) {
    updateFailures++;
    if (auto) scheduleAutoUpdateCheck(updater.nextRetryDelayMs({ consecutiveFailures: updateFailures }));
  } else updateFailures = 0;
  broadcastUpdate();
  return updateState;
}
trustedHandle('qf-update-get', () => Object.assign({}, updateState, { installMode: updateInstallMode, updateSettings: updateSettings() }));
trustedHandle('qf-update-check', async () => runUpdateCheck(8000));
trustedHandle('qf-update-settings-get', () => ({ installMode: updateInstallMode, policy: updater.getUpdatePolicy(updateInstallMode, updateSettings()), settings: updateSettings() }));
trustedHandle('qf-update-settings-set', (event, patch) => {
  const p = (patch && typeof patch === 'object') ? patch : {};
  if (!settings.update || typeof settings.update !== 'object') settings.update = {};
  if (typeof p.enabled === 'boolean') settings.update.enabled = p.enabled;
  if (typeof p.askBeforeDownload === 'boolean') settings.update.askBeforeDownload = p.askBeforeDownload;
  saveSettings();
  return updateSettings();
});
trustedOn('qf-update-download', async (event, opts) => {
  if (IS_TEST) return; // TEST 隔离：禁用实际下载。
  if (updateChecking || updateDownloading || installerLaunchPending || !updateState.manifest) return;
  if (!['available', 'confirm-download', 'download-failed'].includes(updateState.phase)) return;
  updateDownloading = true;
  // D-03：会话中不下载（update.js downloadUpdate 里另有同一道门）。
  if (hasActiveSession()) {
    updateDownloading = false;
    updateState = Object.assign({}, updateState, { phase: 'download-failed', error: '有进行中的远程会话，暂不下载更新。请先结束会话再下载。' });
    broadcastUpdate();
    return;
  }
  // D-05：下载前先问——开时第一次点只进确认态，等用户再点一次确认才真下。
  const policy = updater.getUpdatePolicy(updateInstallMode, updateSettings());
  if (policy.askBeforeDownload && !(updateState.phase === 'confirm-download' && opts && opts.confirmed)) {
    updateDownloading = false;
    updateState = Object.assign({}, updateState, { phase: 'confirm-download', error: null });
    broadcastUpdate();
    return;
  }
  // 下载中显式置 downloading 阶段并广播：关于窗据此禁用按钮、显示进度条与百分比，
  // 不再只靠 progress 事件刷文本（无事件间隙时界面像卡住）。
  updateState = Object.assign({}, updateState, { phase: 'downloading', error: null, percent: 0 });
  broadcastUpdate();
  const sendProgress = (p) => {
    updateState = Object.assign({}, updateState, { percent: p.percent });
    if (aboutWin && !aboutWin.isDestroyed()) aboutWin.webContents.send('qf-update-progress', p);
  };
  try {
    // D-04/D-05：便携版下 ZIP（kind='portable'），安装版下安装包。
    const r = await updater.downloadUpdate(updateState.manifest, app.getPath('downloads'), sendProgress, { kind: policy.downloadKind === 'portable-zip' ? 'portable' : 'installer', hasActiveSession: hasActiveSession() });
    updateState = Object.assign({}, updateState, {
      phase: 'downloaded',
      download: { file: r.file, name: path.basename(r.file), sha256: r.sha256, size: r.size, kind: policy.downloadKind }
    });
  } catch (e) {
    updateState = Object.assign({}, updateState, { phase: 'download-failed', error: e.message });
  }
  updateDownloading = false;
  broadcastUpdate();
});
// 软件内更新拉起安装包（软更新与强更共用这一条路，v2.3.0）：
// 静默直装回当前文件夹——不弹向导、不出现目录页（站长 2026-10-25 10:16 口径，
// 细节见 installer-launch.js 文件头）。只有网页下载的安装包双击时才走向导。
let installerLaunchPending = false;
function launchDownloadedInstaller(file) {
  if (IS_TEST) return false; // TEST 隔离：禁用安装器执行。
  return installerLaunch.launchInstallerSilent(file, { execPath: process.execPath });
}
// W-27：更新交接退出——先销毁窗口再立即 app.exit(0)，不再用 800ms 拍脑袋
// 的定时退出；安装器侧在解压前循环等 QFRemote.exe 退出（最多 10 秒）。
function quitForInstaller() {
  try { if (forceWin && !forceWin.isDestroyed()) forceWin.destroy(); } catch (e) { /* ignore */ }
  try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) { /* ignore */ }
  try { app.exit(0); } catch (e) { try { app.quit(); } catch (e2) { /* ignore */ } }
}
trustedOn('qf-update-open', async () => {
  if (IS_TEST) return; // TEST 隔离：禁用更新安装。
  if (!updateState.download || !updateState.download.file) return;
  // D-03：会话中不安装（装了要退应用，会断会话）。
  if (hasActiveSession()) {
    // 下载已校验，阻止的是安装而非下载。保留原件和重试入口。
    updateState = Object.assign({}, updateState, { phase: 'downloaded', error: '远程会话进行中，请先结束会话，随后可直接重试，无需重新下载。' });
    broadcastUpdate();
    return;
  }
  // D-04：便携版下的 ZIP 不安装，只打开所在文件夹，用户自行解压覆盖。
  if (updateInstallMode === 'portable' || (updateState.download.kind && updateState.download.kind === 'portable-zip')) {
    try { shell.showItemInFolder(updateState.download.file); } catch (e) { /* ignore */ }
    return;
  }
  if (installerLaunchPending) return;
  installerLaunchPending = true;
  try {
    if (!await launchDownloadedInstaller(updateState.download.file)) { installerLaunchPending = false; return; }
  } catch (e) {
    installerLaunchPending = false;
    updateState = Object.assign({}, updateState, { phase: 'downloaded', error: '安装程序未启动。请确认文件仍可用，然后重新点「安装更新并重启」。' });
    broadcastUpdate();
    return;
  }
  // 静默安装要替换本应用文件，应用不退会锁文件：先给用户一句话，再同强更口径退出交接。
  updateState = Object.assign({}, updateState, { phase: 'installing', error: null });
  broadcastUpdate();
  quitForInstaller();
});

// ---------- v1.0.4 启动强制更新门 ----------
// 规矩（用户 09:43 亲定）：强制只在「退出后重新进入」这一下发生。
// 启动流程（只判一次）：先清过期待更（新版装好了的）-> 还剩待更 -> 取一次清单：
//   - 取不到（断网/服务器没回应）-> 放行进软件，待更留着，本次启动不再转强制；
//   - 取到了但清单已不比本机新 -> 清掉待更，放行；
//   - 取到了且确实有新版 -> 先出强制更新页，进不了控制台。
// 强更页：没有关闭、没有跳过；下载带进度、下完验 SHA256，验过点「安装更新并重启」
// 静默装回当前文件夹（不弹向导），交接给安装程序后本应用退出——是交接，不是闪退。装完的新版首启会在上面第一步
// 把待更标记自动清掉。
let forceWin = null;
let forceState = { manifest: null, phase: 'ready', percent: null, error: null, download: null };
let forceDownloading = false;
function sendForceState() {
  if (forceWin && !forceWin.isDestroyed()) forceWin.webContents.send('qf-force-state', forceState);
}
let forceReleasing = false; // qf-force-release 主动关闭时不触发 close→release 二次处理
// W-02：openForceWindow 返回 boolean——建窗与 loadFile 成功才 true，
// 失败返回 false 并记 bootLog，调用方放行进主窗，绝不以无窗口为代价强更。
function openForceWindow(manifest) {
  stopDesktopWindow();
  bootLog('openForceWindow.begin', 'to=' + (manifest && manifest.version));
  try {
    forceState = { manifest, phase: 'ready', percent: null, error: null, download: null };
    const forceSize = clampSizeToWorkArea(560, 660);
    forceWin = new BrowserWindow({
      width: forceSize.width,
      height: forceSize.height,
      frame: false,
      resizable: false,
      center: true,
      title: 'QFRemote 更新',
      backgroundColor: windowBgColor(),
      backgroundMaterial: windowBackgroundMaterial(),
      icon: path.join(__dirname, 'build', 'icon.png'),
      webPreferences: {
        preload: path.join(__dirname, 'force-preload.js'),
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false
      }
    });
    forceWin.loadFile(path.join(__dirname, 'force-update.html'), {
      query: {
        from: app.getVersion(), to: manifest.version,
        notes: manifest.notes || '', size: manifest.size ? String(manifest.size) : '',
        t: currentTheme()
      }
    });
    viewRegistry.register('force', forceWin, { kind: 'window' }); // S-001
    forceWin.on('closed', () => { viewRegistry.unregister('force'); forceWin = null; });
    // W-12④：强更窗 Alt+F4/任务栏关闭视为放行（phase 未到 downloaded/
    // installing 时），绝不直接 app.quit() 把人锁在窗外。
    forceWin.on('close', () => {
      if (forceReleasing) return;
      if (forceState.phase !== 'downloaded' && forceState.phase !== 'installing') {
        bootLog('forceWindow.close-as-release', 'phase=' + forceState.phase);
        setImmediate(() => releaseForceWindow());
      }
    });
    if (PREVIEW === 'force') {
      forceWin.webContents.once('did-finish-load', () => setTimeout(runForcePreviewFlow, 600));
    }
    return true;
  } catch (e) {
    bootLog('openForceWindow.throw', e && e.stack || String(e));
    try { if (forceWin && !forceWin.isDestroyed()) forceWin.destroy(); } catch (err) { /* ignore */ }
    forceWin = null;
    return false;
  }
}
// 强更放行共用逻辑（按钮放行与关窗放行同一条路）
function releaseForceWindow() {
  if (forceDownloading) return;
  forceReleasing = true;
  const w = forceWin;
  forceState = { manifest: null, phase: 'ready', percent: null, error: null, download: null };
  forceSnoozed = true; // 本会话不再重复拦截，只保留工具栏徽标（待更仍落盘）
  if (w && !w.isDestroyed()) w.close();
  forceReleasing = false;
  if (!win || win.isDestroyed()) createWindow();
  else { try { if (win.isMinimized()) win.restore(); if (!win.isVisible()) win.show(); win.focus(); } catch (e) { /* ignore */ } }
}
trustedHandle('qf-force-get', () => forceState);
trustedOn('qf-force-download', async () => {
  if (IS_TEST) return; // TEST 隔离：禁用强制更新下载。
  if (forceDownloading || !forceState.manifest) return;
  forceDownloading = true;
  forceState = Object.assign({}, forceState, { phase: 'downloading', error: null, percent: 0 });
  sendForceState();
  try {
    const r = await updater.downloadUpdate(forceState.manifest, app.getPath('downloads'), (p) => {
      forceState.percent = p.percent;
      if (forceWin && !forceWin.isDestroyed()) forceWin.webContents.send('qf-force-progress', p);
    });
    forceState = Object.assign({}, forceState, {
      phase: 'downloaded',
      download: { file: r.file, name: path.basename(r.file), sha256: r.sha256, size: r.size }
    });
  } catch (e) {
    forceState = Object.assign({}, forceState, { phase: 'failed', error: e.message });
  }
  forceDownloading = false;
  sendForceState();
});
trustedOn('qf-force-open', async () => {
  if (forceState.download && forceState.download.file) {
    if (installerLaunchPending) return;
    installerLaunchPending = true;
    try {
      if (!await launchDownloadedInstaller(forceState.download.file)) { installerLaunchPending = false; return; }
    } catch (e) {
      installerLaunchPending = false;
      forceState = Object.assign({}, forceState, { phase: 'downloaded', error: '安装程序未启动。请确认文件仍可用，然后重新点「安装更新并重启」。' });
      sendForceState();
      return;
    }
    forceState = Object.assign({}, forceState, { phase: 'installing' });
    sendForceState();
    // 安装程序接手后本应用退出，为的是让安装顺利替换文件——交接，不是闪退
    quitForInstaller();
  }
});
// 强更失败放行（M2 线追加，站长 2026-10-25 13:06 令）：强更下载失败时用户可点
// 「先进入软件」——关掉强更窗、按正常流程建主窗口，不许把人锁死在更新窗里。
// pendingUpdate 不清（下次启动仍走启动门再提醒），本会话不再重复拦截。
trustedOn('qf-force-release', () => { releaseForceWindow(); });
// 启动门：返回 true 表示强更页已接管（不要再建主窗口）
async function startupUpdateGate() {
  if (IS_TEST) { bootLog('startupUpdateGate.test-skip'); return false; } // TEST 隔离：禁用强制更新门。
  bootLog('startupUpdateGate.begin');
  dropStalePending(); // 新版装好后首启：待更版本已 <= 本机版本，自动清除
  // （须在 D-05 跳过之前：清过期待更只是本地状态清理，不取清单、不检查。）
  // D-05：总开关关时启动门不取清单（总开关=不检查）；便携版不进启动强更门
  // （便携版只提示＋下 ZIP，永不静默装、不转安装版）。
  if (!updateSettings().enabled || process.env.QFREMOTE_DISABLE_UPDATE === '1') { bootLog('startupUpdateGate.disabled'); return false; }
  if (updateInstallMode === 'portable') { bootLog('startupUpdateGate.portable-skip'); return false; }
  let manifest = null;
  try {
    // W-02③：fetchManifest 外再包一层 Promise.race 硬超时——内部 Promise
    // 永不 settle（如代理黑洞）时也不卡住启动。有待更 10s、无待更 4s。
    const hardMs = settings.pendingUpdate ? 10000 : 4000;
    manifest = await Promise.race([
      updater.fetchManifest(settings.pendingUpdate ? 8000 : 2500),
      new Promise((_, reject) => setTimeout(() => reject(new Error('startup gate timeout')), hardMs))
    ]);
  } catch (e) {
    bootLog('startupUpdateGate.fetchManifest.fail', e && e.message || String(e));
    return false; // 连不上/超时：放行
  }
  if (updater.compareVersions(manifest.version, app.getVersion()) <= 0) {
    clearPendingUpdate();
    return false;
  }
  // 强更线（2026-11-07 站长令）：清单 minUsable 高于本机版本时，即使没有落盘
  // 待更，本次启动也强制更新——旧版自愈不再依赖「先开一次落盘、再开一次强更」。
  const belowMinUsable = !!(manifest.minUsable &&
    updater.compareVersions(app.getVersion(), manifest.minUsable) < 0);
  if (!settings.pendingUpdate && !belowMinUsable) return false;
  persistPendingUpdate(manifest); // 以服务器最新清单刷新待更（说明/地址/校验以清单为准）
  // W-02②：强更窗建失败即清待更、放行进主窗，绝不以无窗口为代价强更。
  let opened = false;
  try { opened = openForceWindow(manifest); } catch (e) { bootLog('startupUpdateGate.openForceWindow.throw', e && e.stack || String(e)); opened = false; }
  if (!opened) {
    bootLog('startupUpdateGate.openForceWindow.false');
    clearPendingUpdate();
    return false;
  }
  return true;
}
// ---------- 本机 agent 自愈 · 启动兜底（2.4.4） ----------
// 2.4.3 只在安装器装后段做自愈；站长笔记本上升 2.4.3 后仍离线，
// 且 %TEMP% 里没有 qf-agent-heal.log——PS1 根本没被拉起执行，
// 安装器预检悄悄跳过。启动兜底是第二道防线：每次启动异步自检，
// 发现地址过期／服务停着／文件比进程新时提权修复（弹一次 UAC），
// 失败留痕（本地日志＋更新检查回带）＋人话提示，不拦启动、不报错码。
// ---------- 本机 agent 自愈 · 启动兜底（2.4.5，阶梯判官） ----------
// 2.4.4 只在安装器装后段做自愈；2.4.5 改走 agent-heal.js 的 runHealLadder：
// 本地四查 → DNS → TCP(:8443) → TLS(8443) → 服务端 presence 确认，
// 每动一次修复回问服务端，最多 3 轮。already_correct 只有服务端确认
// 在线（code:ONLINE 且 fresh:true）才允许，否则报 unverified。
// 提权优先走 SYSTEM helper（QFSysHelper 命名管道，零 UAC），helper
// 不可用时回落 runas UAC。opts.manual=true 时绕过每日 3 次封顶
// （关于面板/锁面板的手动「重新尝试修复」，W-14）。
async function runStartupAgentHeal(opts) {
  if (IS_TEST) return { outcome: 'skipped', code: 'test-mode-denied', rounds: 0 }; // TEST 隔离：禁用实际生产 agent 自愈。
  if (process.platform !== 'win32') return { outcome: 'skipped', code: 'non-windows', rounds: 0 };
  const manual = !!(opts && opts.manual);
  try {
    bootLog('agentHeal.begin', manual ? 'manual' : 'startup');
    // 进行中守卫：安装器刚拉起 PS1（120 秒内有启动行且无 RESULT）时，
    // 别跟着再弹一次 UAC；等下次启动再看结果。
    if (agentHeal.isHealInProgress(agentHeal.readHealLogText(), new Date())) {
      agentHeal.appendHealLog('startup check: heal already in progress, skip');
      bootLog('agentHeal.skip', 'in-progress');
      return { outcome: 'skipped', code: 'in-progress', rounds: 0 };
    }
    const ps1 = agentHeal.resolveHealScriptPath({
      resourcesPath: (process.resourcesPath || ''),
      dirname: __dirname,
      tempDir: os.tmpdir()
    });
    if (!ps1) {
      // W-15：包内脚本优先；三处都找不到时记 bootLog 静默跳过——
      // 缺脚本不是用户能修的故障，不弹框吓人。
      bootLog('agentHeal.heal-script-missing');
      agentHeal.appendHealLog('heal script not found, outcome=unknown');
      return { outcome: 'unknown', code: 'script-missing', rounds: 0 };
    }
    // 提权修复（含每日封顶记账）：helper 优先，失败回落 runas。
    const runRepair = async (code) => {
      const now = new Date();
      const st = (settings.agentHeal && typeof settings.agentHeal === 'object') ? settings.agentHeal : {};
      if (!manual && !agentHeal.shouldAttempt(st, now, app.getVersion())) {
        agentHeal.appendHealLog('startup check: skip attempts-exhausted code=' + code);
        bootLog('agentHeal.skip', 'attempts-exhausted');
        return { outcome: 'unknown', denied: false, skipped: true };
      }
      const today = now.toDateString();
      const lastDay = st.lastAttemptISO ? new Date(st.lastAttemptISO).toDateString() : null;
      const attemptsToday = (lastDay === today) ? (st.attemptsToday || 0) + 1 : 1;
      settings.agentHeal = {
        lastAttemptISO: now.toISOString(),
        attemptsToday,
        lastOutcome: st.lastOutcome || null,
        lastVersion: app.getVersion(),
        consecutiveFailures: st.consecutiveFailures || 0
      };
      saveSettings();
      agentHeal.appendHealLog('repair attempt code=' + code);
      // 1) SYSTEM helper（零 UAC）：命名管道固定命令 heal-agent，
      //    path 只是定位符，服务端执行前必验 SHA-256 白名单。
      try {
        const hr = await sysHelper.callHelper('heal-agent', null, { path: ps1 });
        if (hr && hr.ok) {
          const tail = agentHeal.readHealLogText();
          const r = agentHeal.parseHealLog(tail);
          if (r) return { outcome: r, denied: false };
          return { outcome: 'unknown', denied: false };
        }
        bootLog('agentHeal.helper-unavailable', (hr && hr.code) || 'unknown');
      } catch (e) { bootLog('agentHeal.helper-throw', e && e.message || String(e)); }
      // 2) 回落 runas UAC。W-15：拉起前先用 whitelist.json 验
      // qf-agent-heal.ps1 的 SHA-256（复用 sys-helper.js 的
      // loadWhitelist/verifyFileHash，与 maybeInstallSystemServices
      // 同一套校验逻辑，不另写一套）。校验不过（hash 不符，或白名单
      // 读不到/无此条目——verifyFileHash 此时返 false）记 bootLog＋
      // heal 日志并跳过拉起，绝不拉起被改过的脚本；helper 路不受影响
      //（helper 服务端执行前自验白名单，见 sys-helper.js）。
      try {
        const wl = sysHelper.loadWhitelist({ resourcesPath: process.resourcesPath || '', dirname: path.join(__dirname, 'syshelper') });
        if (!sysHelper.verifyFileHash(ps1, wl)) {
          bootLog('agentHeal.heal-script-hash-mismatch', path.basename(ps1));
          agentHeal.appendHealLog('heal script hash mismatch, skip runas code=' + code);
          return { outcome: 'unknown', denied: false, skipped: true };
        }
      } catch (e) {
        bootLog('agentHeal.heal-script-hash-throw', e && e.message || String(e));
        return { outcome: 'unknown', denied: false, skipped: true };
      }
      const res = await agentHeal.runHealElevated(ps1, {});
      return res;
    };
    const result = await agentHeal.runHealLadder({
      checkState: () => agentHeal.checkAgentState(),
      probeConnectivity: () => agentHeal.probeConnectivity(),
      queryPresence: () => queryOwnPresence(),
      runRepair,
      log: (line) => { agentHeal.appendHealLog(line); bootLog('agentHeal.' + line.split(' ')[0], line); },
      maxRounds: 3
    });
    const outcome = (result && result.outcome) || 'unknown';
    const prev = settings.agentHeal || {};
    const okOutcomes = ['fixed', 'already_correct', 'service_started', 'service_restarted', 'restarted_stale_config', 'no_agent'];
    settings.agentHeal = Object.assign({}, prev, {
      lastOutcome: outcome,
      lastHealCode: result.code || null,
      consecutiveFailures: okOutcomes.includes(outcome) ? 0 : (prev.consecutiveFailures || 0) + 1
    });
    saveSettings();
    agentHeal.appendHealLog('outcome=' + outcome + ' code=' + (result.code || '') + ' rounds=' + (result.rounds || 0));
    bootLog('agentHeal.done', 'outcome=' + outcome + ' code=' + (result.code || '') + ' rounds=' + (result.rounds || 0));
    recordHealOutcome(outcome, result);
    return result;
  } catch (e) {
    bootLog('agentHeal.throw', e && e.stack || String(e));
    return { outcome: 'unknown', code: 'throw', rounds: 0 };
  }
}

// 本机 nodeid 解析：设备清单里按主机名唯一匹配（host/name === os.hostname()）。
// 找不到/多台同名时返回 null（presence 问不了，不冒充本机）。
async function resolveOwnNodeId() {
  try {
    const m = await fetchDevicesModel();
    if (!m.ok || !m.model) return null;
    const host = os.hostname().toLowerCase();
    const hits = [];
    for (const g of (m.model.groups || [])) {
      for (const d of (g.devices || [])) {
        if ((d.host && String(d.host).toLowerCase() === host) ||
            (d.name && String(d.name).toLowerCase() === host)) hits.push(d.id);
      }
    }
    return hits.length === 1 ? hits[0] : null;
  } catch (e) { return null; }
}

// 服务端 presence 查询（唯一判官口径）：GET /api/device/presence?nodeid=。
// 未登录/无本机 nodeid/请求失败时返回 null（ladder 判 server-unconfirmed）。
async function queryOwnPresence() {
  try {
    const nodeId = await resolveOwnNodeId();
    if (!nodeId) return null;
    const url = ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.serviceOrigin) ? isoBoot.serviceOrigin : 'https://app.qfremote.top')) + '/api/device/presence?nodeid=' + encodeURIComponent(nodeId);
    const r = await extRequest('GET', url, null);
    if (!r || r.status !== 200 || !r.json) return null;
    return agentHeal.parsePresenceResponse(r.json);
  } catch (e) { return null; }
}

// 自愈结果处理：白名单内的结果走更新检查回带（下次取清单时 ?heal=，
// 进 Caddy 访问日志，服务端可查）；失败时人话提示（成功／无需修复
// 不打扰；UAC 被拒第 2 次连续失败起才提示；没动手修过就不打扰）。
function recordHealOutcome(outcome, detail) {
  try {
    if (agentHeal.REPORTABLE.includes(outcome)) {
      updater.setHealReport(outcome);
      updater.fetchManifest(8000).catch(() => {});
    }
  } catch (e) { /* ignore */ }
  const msg = agentHeal.healOutcomeMessage(outcome, detail && detail.code);
  if (!msg) return;
  const st = settings.agentHeal || {};
  if (outcome === 'denied' && (st.consecutiveFailures || 0) < 2) return;
  if (outcome === 'unverified' && detail && (detail.rounds || 0) === 0 &&
      (detail.code === 'server-unconfirmed' || detail.code === 'not-found')) return;
  // r11①：同一会话内同一失败（outcome+code）只提醒一次——dismiss 后
  // 不再重弹；重复触发只说明根因未除，不应拿弹窗刷用户。须放在上面
  // 两条抑制之后：被抑制掉的那次不算“已提醒”。只“检查”去重键，
  // 不在这里写键：键在弹窗真正打开时才由 showHealFailure 写（DS 复
  // 核：先写键后弹框会在叠框守卫挡掉第二次提醒时把那次提醒永久丢掉）。
  const shownKey = outcome + ':' + (detail && detail.code || '');
  if (lastHealShownKey === shownKey) return;
  showHealFailure(msg, shownKey);
}

// ---------- 锁组件与 SYSTEM helper 首装（W-11，2.4.5） ----------
// 首次运行一次 UAC：以提权安装三件系统级活——
//   ① QFLockSvc 锁服务（调锁组件 install.ps1，-Owner 必填，从登录账号自动填）；
//   ② QFSysHelper 服务（SYSTEM helper，最小安全版，见 syshelper/）。
//   ③ QFRLEA 本地代理（B-LEA 升级补装：锁已装但 LEA 缺失／降级时，升级首启
//      一次 UAC 补装；LEA 齐全时不重复拉起）。
// 三件都由 install-system-services.ps1 一次完成；脚本 SHA-256 先按
// whitelist.json 校验，校验不过绝不拉起。每版本只尝试一次，失败留痕
// 不反复弹 UAC；后续缺失改走 helper 管道（零 UAC）或手动重试，LEA 缺失
// 在下个版本首启再补一次；owner 同步 UAC 在飞时本轮 defer（不叠加第二
// 个 UAC），下次登录再补。补装拉起后的成败见拉起块既有日志（launched／
// install-failed／install-timeout／launch-failed），与 lea-missing 行
// 按序可对上；白名单拦下时另记 lea-backfill-failed。
let systemServicesInstallTried = false;
function lockComponentSourceDir() {
  if (app.isPackaged) {
    try { return path.join(path.dirname(process.execPath), 'Lock'); } catch (e) { /* fallthrough */ }
  }
  return path.join(__dirname, 'privacy-lock');
}
function lockServiceInstalled() {
  if (IS_TEST) return false; // TEST 隔离：TEST 下不认生产锁组件（锁组件根本不存在）。
  try {
    const pf = process.env.ProgramFiles || '';
    if (pf && fs.existsSync(path.join(pf, 'QFRemote', 'Lock', 'device.json'))) return true;
  } catch (e) { /* ignore */ }
  try {
    if (fs.existsSync(path.join(lockComponentSourceDir(), 'device.json'))) return true;
  } catch (e) { /* ignore */ }
  return false;
}
// 打包形态 asar 解包映射（F1，深查发现）：electron-builder 默认把
// build.files 打进 resources/app.asar；第一方文件不参与 smartUnpack
// （只对 node_modules 内二进制生效，见 app-builder-lib 26.18.0
// unpackDetector.js／AppFileWalker.js），package.json 的 asarUnpack 把
// 三件原生消费文件（QFSysHelper.exe、install-system-services.ps1、
// qf-agent-heal.ps1）解到 resources/app.asar.unpacked/（同相对路径）。
// __dirname 在打包形态下指向 app.asar 内；Electron 的 fs 读得到 asar 内
// 文件，但原生进程（PowerShell、Copy-Item、sc）读不到 asar 路径，故原生
// 消费前一律走 preferUnpackedPath() 换到解包路径；开发态无解包目录，
// 原样返回。纯字符串变换＋existsSync 探针，可单测。
function unpackedAppPath(p) {
  if (typeof p !== 'string' || !p) return p;
  // 两种分隔符都切：Windows 上也可能拿到正斜杠路径（配置/URL 派生），
  // 只按 path.sep 切会漏映射、原生进程读 asar 路径失败。
  const sep = p.includes('\\') ? '\\' : '/';
  const parts = p.split(/[\\/]/);
  const i = parts.indexOf('app.asar');
  if (i < 0) return p;
  parts[i] = 'app.asar.unpacked';
  return parts.join(sep);
}
function preferUnpackedPath(p) {
  try {
    const u = unpackedAppPath(p);
    if (u !== p && fs.existsSync(u)) return u;
  } catch (e) { /* ignore */ }
  return p;
}
// r12（修复线 B）：随包 LEA 载荷路径。打包态为 process.execPath 旁的
// LEA/（与 maybeInstallSystemServices 的 packagedLeaDir 同源——SEC_LEA
// 把 QFRLEA.exe／QFUserHelper.exe 都装到 $INSTDIR\LEA）；开发态为
// windows/lea/（QFRLEA.exe）与 windows/ush/（QFUserHelper.exe）。
function leaPayloadPath(name) {
  try {
    if (app && app.isPackaged && process.execPath) return path.join(path.dirname(process.execPath), 'LEA', name);
    return path.join(__dirname, name === 'QFUserHelper.exe' ? 'ush' : 'lea', name);
  } catch (e) { return ''; }
}
// r12（修复线 B）：随包 LEA 载荷签名——在位且可读的载荷件哈希拼接；
// 全部缺失／全部读失败即 ''。与 leaServiceInstalled 的逐项跳过语义
// 一致（DS diff 复核问题 B）：缺一件只跳过该件，不让部分缺失把整个
// 签名打回 ''、使守门退回只比版本；三件齐全时签名即全量签名。
// 开发态／旧包无载荷时 ''，守门退回只比版本（旧行为）。
function leaPayloadSignature() {
  try {
    const parts = [];
    for (const name of ['QFRLEA.exe', 'qf-lea-client.exe', 'QFUserHelper.exe']) {
      const p = leaPayloadPath(name);
      if (!p || !fs.existsSync(p)) continue;
      const h = sha256File(p);
      if (!h) continue;
      parts.push(h);
    }
    return parts.length ? parts.join(':') : '';
  } catch (e) { return ''; }
}
// r12（修复线 B）：文件 SHA-256，读失败返回 ''（调用方按未装处理）。
// crypto 内联 require（与 leaServiceInstalled 内联 child_process 同款）。
function sha256File(p) {
  try {
    const crypto = require('crypto');
    return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  } catch (e) { return ''; }
}
// B-LEA：LEA 已装判据（偏保守：宁可多弹一次 UAC，不可静默跳过补装）。
// 检查项：%ProgramFiles%\QFR\LEA\ 下 QFRLEA.exe（服务本体）＋
// qf-lea-client.exe（客户端，与服务本体同在 install-lea.ps1 ②步拷入）＋
// version.json（⑥版本绑定）齐全；无 LEA_DEGRADED 标记（install-lea.ps1
// 失败时写该标记，有标记说明上次装过但没装成）；且 QFRLEA 服务已注册
// （sc.exe query 只读、无需提权——文件齐全≠服务在，卸载残留／中途失败
// 都可能只剩文件，查不到／查失败一律按未装）。
// 不检查项：服务是否 Running（起停由 install-lea 自检与自愈管，注册即算
// 已装）；USH 计划任务（任务缺失时 UI 命令 fail-closed；主程序兜底拉起
// 尚未实现——F1 深查发现，见发版后续清单，不在此处谎称已兜底）。
// 注意：不设开发态目录回退——windows/lea/QFRLEA.exe 本就随包在仓内，
// 回退会让开发机永远判已装，升级补装分支测不到。
// r12（修复线 B）：同版号不同载荷即判未装——live 三件（QFRLEA.exe／
// qf-lea-client.exe／QFUserHelper.exe，三件在 install-lea.ps1 里本就
// 是同一组件集、同一期望哈希门）的 SHA-256 须与随包载荷一致（r10 与
// r11 同为应用版本 3.0.0，光比版本号触发不了升级；install-lea.ps1 的
// 载荷期望哈希门与白名单校验仍在，backfill 复用其停服／换件／重启逻辑）。
// 随包载荷缺失（开发态未编／旧包无 LEA）时无法比对，按旧判据放行，
// 不误触发补装；live 文件缺失按未装；live 存在但读失败（杀毒瞬锁等）
// 单记 lea-hash-read-error 行、仍按未装（保守方向：误判代价是一次可
// 恢复的 backfill，漏判代价是永不升级；运行中 exe 在 Windows 下通常
// 可读）；live 比随包新（用户降级应用）同样判未装——与运行中的应用
// 版本对齐是正确行为（强制对齐：旧应用未必理解新 LEA 协议）。
// 三文件约 600KB 级，哈希毫秒级，每启一次不构成负担。LEA_DEGRADED
// 标记与服务注册检查保留不动。
// ---------- TEST 专用 LEA 检查（A16-S2，GPT 2026-11-18 定夺 §1） ----------
// 与生产版一一对应，但全部指向 TEST 身份（QFRLEA-TEST 服务、
// C:\QFRLEA-TEST\LEA、%ProgramData%\QFR\LEA-TEST、TEST 注册表键）。
// 关键差异：TEST 注册表很可能没有 version（服务经 sc.exe 创建、未跑
// --install-service 写注册表），故注册表版本只作信息记录、绝不作通过
// 条件；TEST 客户端 SHA 必须等于构建期期望值，否则判未装。
function testLeaRegistryValue(name) {
  try {
    const cp = require('child_process');
    const r = cp.spawnSync(sysPrograms.regPath(), ['query', testPolicy.testRegKey(), '/v', name], { windowsHide: true, cwd: sysPrograms.safeCwd(), timeout: 10000, encoding: 'utf8' });
    if (!r || r.status !== 0 || !r.stdout) return '';
    const m = String(r.stdout).match(/REG_SZ\s+(.+?)\s*$/m);
    return m ? m[1].trim() : '';
  } catch (e) { return ''; }
}
function testLeaServiceState() {
  try {
    const cp = require('child_process');
    const r = cp.spawnSync(sysPrograms.scPath(), ['query', testPolicy.testServiceName()], { windowsHide: true, cwd: sysPrograms.safeCwd(), timeout: 10000, encoding: 'utf8' });
    if (!r || r.status !== 0 || !r.stdout) return '';
    const m = String(r.stdout).match(/STATE\s*:\s*\d+\s+(\w+)/);
    return m ? m[1] : '';
  } catch (e) { return ''; }
}
function testLeaServiceInstalled(quiet) {
  try {
    const dir = testPolicy.testLeaDir();
    for (const name of ['QFRLEA.exe', 'qf-lea-client.exe', 'version.json']) {
      if (!fs.existsSync(path.join(dir, name))) {
        if (!quiet) bootLog('test-lea.missing', name);
        return false;
      }
    }
    const pd = process.env.ProgramData || '';
    if (pd && fs.existsSync(path.join(pd, 'QFR', testPolicy.testDataLeaf(), 'LEA_DEGRADED'))) return false;
    try {
      const cp = require('child_process');
      const r = cp.spawnSync(sysPrograms.scPath(), ['query', testPolicy.testServiceName()], { windowsHide: true, cwd: sysPrograms.safeCwd(), timeout: 10000, encoding: 'utf8' });
      if (!r || r.status !== 0) return false;
    } catch (e) { return false; }
    if (!testPolicy.testClientShaOk()) {
      if (!quiet) bootLog('test-lea.client-sha-mismatch', '');
      return false;
    }
    return true;
  } catch (e) { return false; }
}
function testLeaHealthCheck() {
  const reasons = [];
  let registryVersion = '';
  let packagedVersion = '';
  try {
    registryVersion = testLeaRegistryValue('version');
    const installState = testLeaRegistryValue('installState');
    if (installState === 'PendingRepair') reasons.push('pending-repair');
    const pd = process.env.ProgramData || '';
    if (pd && fs.existsSync(path.join(pd, 'QFR', testPolicy.testDataLeaf(), 'LEA_DEGRADED'))) reasons.push('degraded-marker');
    const state = testLeaServiceState();
    if (!state) reasons.push('service-not-registered');
    else if (state !== 'RUNNING') reasons.push('service-not-running:' + state);
    try {
      const raw = String(fs.readFileSync(path.join(testPolicy.testLeaDir(), 'version.json'), 'utf8'));
      try { const vj = JSON.parse(raw); packagedVersion = (vj && typeof vj.version === 'string') ? vj.version : raw.split(/\r?\n/)[0].trim(); }
      catch (e) { packagedVersion = raw.split(/\r?\n/)[0].trim(); }
    } catch (e) { packagedVersion = ''; }
    // TEST 注册表无 version 是已知常态（见本节文件头），只记信息行、不判错。
    if (!registryVersion) bootLog('test-lea-health.reg-version-missing', 'info-only');
    if (!testLeaServiceInstalled(true)) reasons.push('files-or-registration');
  } catch (e) { reasons.push('check-throw:' + (e && e.message || String(e))); }
  return {
    healthy: reasons.length === 0,
    pendingRepair: reasons.indexOf('pending-repair') >= 0 || reasons.indexOf('degraded-marker') >= 0,
    reasons, registryVersion, packagedVersion
  };
}
function leaServiceInstalled(quiet) {
  if (IS_TEST) return testLeaServiceInstalled(quiet); // TEST 隔离：不查生产安装目录／生产服务。
  try {
    const pf = process.env.ProgramFiles || '';
    if (!pf) return false;
    const dir = path.join(pf, 'QFR', 'LEA');
    if (!fs.existsSync(path.join(dir, 'QFRLEA.exe'))) return false;
    if (!fs.existsSync(path.join(dir, 'qf-lea-client.exe'))) return false;
    if (!fs.existsSync(path.join(dir, 'version.json'))) return false;
    const pd = process.env.ProgramData || '';
    if (pd && fs.existsSync(path.join(pd, 'QFR', 'LEA', 'LEA_DEGRADED'))) return false;
    try {
      const cp = require('child_process');
      const r = cp.spawnSync(sysPrograms.scPath(), ['query', 'QFRLEA'], { windowsHide: true, cwd: sysPrograms.safeCwd(), timeout: 10000, encoding: 'utf8' });
      if (!r || r.status !== 0) return false;
    } catch (e) { return false; }
    for (const name of ['QFRLEA.exe', 'qf-lea-client.exe', 'QFUserHelper.exe']) {
      const pkg = leaPayloadPath(name);
      if (!pkg || !fs.existsSync(pkg)) continue;
      const live = path.join(dir, name);
      const liveHash = sha256File(live);
      if (!liveHash) {
        // r13 minor ①：quiet 轮询时不记行（见 scheduleLeaBackfillRecheck）。
        if (!quiet) {
          if (fs.existsSync(live)) bootLog('system-services.lea-hash-read-error', name);
          else bootLog('system-services.lea-hash-mismatch', name);
        }
        return false;
      }
      // DS diff 复核问题 A：随包载荷存在但读失败（杀毒瞬锁等）时 sha256File
      // 返 ''，若直接比对会误报 mismatch 并触发补装；单记一行并跳过该件
      // （与载荷缺失同口径），其余件照常比对。
      const pkgHash = sha256File(pkg);
      if (!pkgHash) { if (!quiet) bootLog('system-services.lea-pkg-hash-read-error', name); continue; }
      if (liveHash !== pkgHash) { if (!quiet) bootLog('system-services.lea-hash-mismatch', name); return false; }
    }
    return true;
  } catch (e) { return false; }
}
// ---------- A1：LEA 健康检查（登录时） ----------
// 首装由安装器完成（QFRLEA.exe --install-service）；登录只做健康检查，
// 不再每版本弹 UAC 装 LEA。健康＝服务已注册且 RUNNING、注册表版本＝包内
// version.txt、关键文件哈希与随包载荷一致、无 PendingRepair／LEA_DEGRADED。
// 读注册表用 reg.exe query（只读、无需提权）；服务状态用 sc.exe query。
function leaRegistryValue(name) {
  try {
    const cp = require('child_process');
    const r = cp.spawnSync(sysPrograms.regPath(), ['query', 'HKLM\\SOFTWARE\\QFR\\LEA', '/v', name], { windowsHide: true, cwd: sysPrograms.safeCwd(), timeout: 10000, encoding: 'utf8' });
    if (!r || r.status !== 0 || !r.stdout) return '';
    const m = String(r.stdout).match(/REG_SZ\s+(.+?)\s*$/m);
    return m ? m[1].trim() : '';
  } catch (e) { return ''; }
}
function leaServiceState() {
  try {
    const cp = require('child_process');
    const r = cp.spawnSync(sysPrograms.scPath(), ['query', 'QFRLEA'], { windowsHide: true, cwd: sysPrograms.safeCwd(), timeout: 10000, encoding: 'utf8' });
    if (!r || r.status !== 0 || !r.stdout) return '';
    const m = String(r.stdout).match(/STATE\s*:\s*\d+\s+(\w+)/);
    return m ? m[1] : '';
  } catch (e) { return ''; }
}
function leaHealthCheck() {
  const reasons = [];
  let registryVersion = '';
  let packagedVersion = '';
  try {
    registryVersion = leaRegistryValue('version');
    const installState = leaRegistryValue('installState');
    if (installState === 'PendingRepair') reasons.push('pending-repair');
    const pd = process.env.ProgramData || '';
    if (pd && fs.existsSync(path.join(pd, 'QFR', 'LEA', 'LEA_DEGRADED'))) reasons.push('degraded-marker');
    const state = leaServiceState();
    if (!state) reasons.push('service-not-registered');
    else if (state !== 'RUNNING') reasons.push('service-not-running:' + state);
    const vf = leaPayloadPath('version.txt');
    if (vf && fs.existsSync(vf)) {
      try { packagedVersion = String(fs.readFileSync(vf, 'utf8')).split(/\r?\n/)[0].trim(); } catch (e) { packagedVersion = ''; }
    }
    if (packagedVersion && registryVersion && packagedVersion !== registryVersion) reasons.push('version-mismatch:reg=' + registryVersion + ',pkg=' + packagedVersion);
    if (!registryVersion) reasons.push('registry-version-missing');
    // 关键文件哈希与注册检查（与 leaServiceInstalled 同款；随包载荷缺失时跳过）。
    if (!leaServiceInstalled(true)) reasons.push('files-or-registration');
  } catch (e) { reasons.push('check-throw:' + (e && e.message || String(e))); }
  return {
    healthy: reasons.length === 0,
    pendingRepair: reasons.indexOf('pending-repair') >= 0 || reasons.indexOf('degraded-marker') >= 0,
    reasons, registryVersion, packagedVersion
  };
}
// A1 登录修复：仅不健康时触发。
// 顺序：① SYSTEM helper 命名管道（零 UAC）——现 helper 只有 heal-agent／
// install-lock 两个命令、无 LEA 修复命令，故本步目前恒为 unavailable，
// 直接记日志走 ②（helper 补 repair-lea 命令＋QFRLEA.exe 路径规则后此处
// 自动生效；补命令是特权服务端改动，须另行评审，不在本轮改 helper）；
// ② 一次 UAC 调 QFRLEA.exe --install-service --repair（先验白名单哈希，
// 校验不过绝不拉起）；失败则 UI 可见提示＋60 秒后自动重试一次；仍失败
// 留 PendingRepair，下次登录再试。
let leaRepairRunning = false;
let leaRepairRetried = false;
async function showLeaRepairFailure() {
  const shownKey = 'lea-repair-failed';
  if (lastHealShownKey === shownKey) return;
  showHealFailure('本地代理服务修复失败：请重新运行安装包，或稍后重试；远程控制暂不可用。', shownKey);
}
async function repairLeaService() {
  if (IS_TEST) { bootLog('lea-repair.test-denied', ''); return { ok: false, reason: 'test-mode-denied' }; } // TEST 隔离：禁用修复行为（不健康只记日志，永不修复）。
  if (process.platform !== 'win32') return { ok: false, reason: 'non-windows' };
  if (leaRepairRunning) return { ok: false, reason: 'already-running' };
  leaRepairRunning = true;
  try {
    const leaExe = leaPayloadPath('QFRLEA.exe');
    if (!leaExe || !fs.existsSync(leaExe)) { bootLog('lea-repair.no-payload', ''); return { ok: false, reason: 'no-payload' }; }
    // ① helper（零 UAC）：无 repair-lea 命令即 unavailable，不阻塞。
    if (sysHelper.COMMANDS.indexOf('repair-lea') < 0) {
      bootLog('lea-repair.helper-unavailable', 'no-repair-lea-command');
    } else {
      try {
        const hr = await sysHelper.callHelper('repair-lea', null, { path: leaExe });
        if (hr && hr.ok) {
          const h = leaHealthCheck();
          if (h.healthy) { bootLog('lea-repair.helper-ok', ''); return { ok: true, reason: 'helper' }; }
        }
        bootLog('lea-repair.helper-failed', (hr && hr.code) || 'unknown');
      } catch (e) { bootLog('lea-repair.helper-throw', e && e.message || String(e)); }
    }
    // ② 一次 UAC：先验白名单哈希，校验不过绝不拉起。
    try {
      const wl = sysHelper.loadWhitelist({ resourcesPath: process.resourcesPath || '', dirname: path.join(__dirname, 'syshelper') });
      if (!sysHelper.verifyFileHash(leaExe, wl)) {
        bootLog('lea-repair.hash-mismatch', 'QFRLEA.exe');
        return { ok: false, reason: 'hash-mismatch' };
      }
    } catch (e) {
      bootLog('lea-repair.whitelist-throw', e && e.message || String(e));
      return { ok: false, reason: 'hash-mismatch' };
    }
    const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    const inner = "Start-Process -FilePath " + q(leaExe) + " -ArgumentList '--install-service','--repair' -Verb RunAs -WindowStyle Hidden";
    const childProcess = require('child_process');
    let child = null;
    try {
      child = childProcess.spawn(sysPrograms.powershellPath(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', inner], { windowsHide: true, cwd: sysPrograms.safeCwd() });
    } catch (e) {
      bootLog('lea-repair.spawn-throw', e && e.message || String(e));
      showLeaRepairFailure();
      if (!leaRepairRetried) {
        leaRepairRetried = true;
        setTimeout(() => { repairLeaService().catch(() => {}); }, 60000);
      }
      return { ok: false, reason: 'repair-failed' };
    }
    if (!child || typeof child.on !== 'function' || !child.stdout || !child.stderr) {
      bootLog('lea-repair.launched-unobserved', '');
      scheduleLeaBackfillRecheck();
      return { ok: true, reason: 'launched-unobserved' };
    }
    const r = await waitInstallResult(child, INSTALL_WAIT_MS);
    if (r.timedOut) { bootLog('lea-repair.timeout', ''); }
    else if (r.error) { bootLog('lea-repair.launch-failed', String((r.error && r.error.message) || r.error)); }
    else if (r.code !== 0) { bootLog('lea-repair.install-failed', 'code=' + r.code); }
    else bootLog('lea-repair.launched', '');
    // UAC 派发后真修复须等用户点确认（r13 minor ① 同款时序）：不立即复核，
    // 记 pending＋延迟重评；成功记 lea-installed，耗尽记 lea-degraded。
    bootLog('lea-repair.pending', '');
    scheduleLeaBackfillRecheck();
    if (r.timedOut || r.error || r.code !== 0) {
      showLeaRepairFailure();
      if (!leaRepairRetried) {
        leaRepairRetried = true;
        setTimeout(() => { repairLeaService().catch(() => {}); }, 60000);
      }
      return { ok: false, reason: 'repair-failed' };
    }
    return { ok: true, reason: 'launched' };
  } finally {
    leaRepairRunning = false;
  }
}
// A1 登录健康检查入口（console 分支登录成功后调用，非阻塞）：
// 健康即什么都不做；不健康才走一次修复（repairLeaService）。
async function maybeCheckLeaHealth() {
  if (IS_TEST) {
    // TEST 专用健康检查：不健康只记日志，永不修复（repairLeaService 在 TEST 下禁用）。
    let h;
    try { h = testLeaHealthCheck(); } catch (e) { bootLog('lea-health.throw', e && e.message || String(e)); return { ok: false, reason: 'throw' }; }
    if (h.healthy) { bootLog('test-lea-health.ok', h.packagedVersion || ''); return { ok: true, reason: 'healthy' }; }
    bootLog('test-lea-health.unhealthy', h.reasons.join(';'));
    return { ok: false, reason: 'test-unhealthy-no-repair' };
  }
  if (process.platform !== 'win32') return { ok: false, reason: 'non-windows' };
  let h;
  try { h = leaHealthCheck(); } catch (e) { bootLog('lea-health.throw', e && e.message || String(e)); return { ok: false, reason: 'throw' }; }
  if (h.healthy) { bootLog('lea-health.ok', h.registryVersion || ''); return { ok: true, reason: 'healthy' }; }
  bootLog('lea-health.unhealthy', h.reasons.join(';'));
  return repairLeaService();
}
// ---------- LEA 本地代理：登录／登出／换号通知（H07／pkg4 DS-2） ----------
// 绑定跟随当前登录账号：登录成功（processAuthPage 的 console 分支）调
// notifyLeaLogin()，登出（handleManualLogout）调 notifyLeaLogout()。
// 内部命令经已安装的 qf-lea-client.exe --internal 发给 QFRLEA 服务
// （服务只认安装目录下的客户端二进制，见 QFRLEA.c internal_caller_allowed）。
// 全程 best-effort：LEA 未装／服务未起／服务端拒绝都不阻塞登录登出，
// 只记 bootLog；换号后绑定留在 PENDING，等站长授权或下次登录重取票据。
// H1（2026-11-15，v6 必修，FI 调查结论 19:42）：候选顺序改优先自家目录——
// ① 运行目录旁 LEA\（process.execPath 旁，即当前安装目录），② __dirname\lea，
// ③ %ProgramFiles%\QFR\LEA（旧全机安装残留，只作最后兜底）。
// 旧顺序先查 ProgramFiles，升级残留的旧版客户端被拉起即 caller-not-allowed
// （QFRLEA 只认安装目录下的客户端），本地绑定激活不了。只调顺序，
// 存在性检查与返回逻辑不变；旧目录独存时仍能兜底找到。
let leaLastNotifiedAccount = '';
/* V2a 登录通知自动重试（GPT 2026-11-18 定夺问题 2）：在途重试实例与
 * 登录世代。generation 每次 begin 递增——旧事件在新登录开始时作废；
 * sessionId／SID 进程生命周期内不变，查到后缓存（查不到即 null，
 * 模块按 unknown fail-closed，不进等待）。 */
let leaLoginRetryInstance = null;
let leaLoginGeneration = 0;
let leaLoginDeviceIdCache = '';
let leaLoginSessionCache = null;
let leaLoginSidCache = null;
function leaClientExePath() {
  if (IS_TEST) {
    // TEST 隔离：只认经 SHA 核验的 TEST 客户端，不存在／SHA 不符即返回
    // null，绝不回退生产路径（__dirname\lea／%ProgramFiles%\QFR\LEA）。
    const c = testPolicy.testClientExePath();
    if (fs.existsSync(c) && testPolicy.testClientShaOk()) return c;
    return null;
  }
  try {
    const pf = process.env.ProgramFiles || '';
    const cands = [];
    try { cands.push(path.join(path.dirname(process.execPath), 'LEA', 'qf-lea-client.exe')); } catch (e) { /* ignore */ }
    cands.push(path.join(__dirname, 'lea', 'qf-lea-client.exe'));
    if (pf) cands.push(path.join(pf, 'QFR', 'LEA', 'qf-lea-client.exe'));
    for (const c of cands) { if (fs.existsSync(c)) return c; }
  } catch (e) { /* ignore */ }
  return null;
}
function leaNotifyInternal(obj) {
  const exe = leaClientExePath();
  if (!exe) return { ok: false, reason: 'lea-client-missing' };
  try {
    const cp = require('child_process');
    const r = cp.spawnSync(exe, ['--internal', JSON.stringify(obj)], { windowsHide: true, timeout: 10000, encoding: 'utf8' });
    if (r.error) return { ok: false, reason: 'spawn-failed' };
    const lines = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
    if (!lines.length) return { ok: false, reason: 'empty-stdout' };
    try { return JSON.parse(lines[lines.length - 1]); } catch (e) { return { ok: false, reason: 'bad-json' }; }
  } catch (e) { return { ok: false, reason: 'throw' }; }
}
/* C1：异步版内部命令（不冻结主进程）。deliver-ticket 要等 USH 做 CNG
 * 签名＋一次 WinHTTP 服务端往返（QFRLEA 侧 30 秒预算），同步 spawnSync
 * 会冻住主进程 30 秒，故自助绑定一律走异步版；超时即杀进程回 reason。
 * 返回与同步版同形：QFRLEA 响应 JSON，或 { ok:false, reason }。 */
function leaNotifyInternalAsync(obj, timeoutMs) {
  const exe = leaClientExePath();
  if (!exe) return Promise.resolve({ ok: false, reason: 'lea-client-missing' });
  const timeout = (typeof timeoutMs === 'number' && timeoutMs > 0) ? timeoutMs : 35000;
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    let child;
    try {
      const cp = require('child_process');
      child = cp.spawn(exe, ['--internal', JSON.stringify(obj)], { windowsHide: true });
    } catch (e) { finish({ ok: false, reason: 'spawn-failed' }); return; }
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* ignore */ } finish({ ok: false, reason: 'timeout' }); }, timeout);
    child.stdout.on('data', (d) => { out += String(d); if (out.length > 1024 * 1024) { try { child.kill(); } catch (e) { /* ignore */ } } });
    child.stderr.on('data', () => { /* 内部命令不读 stderr */ });
    child.on('error', () => { clearTimeout(timer); finish({ ok: false, reason: 'spawn-failed' }); });
    child.on('close', () => {
      clearTimeout(timer);
      const lines = String(out || '').trim().split(/\r?\n/).filter(Boolean);
      if (!lines.length) { finish({ ok: false, reason: 'empty-stdout' }); return; }
      try { finish(JSON.parse(lines[lines.length - 1])); }
      catch (e) { finish({ ok: false, reason: 'bad-json' }); }
    });
  });
}
/* C1：静默续期检查（登录成功后 best-effort 跑一次）。本机凭据在效且
 * 剩余有效期 ≤7 天时，经 USH 续期 90 天；未链接／在效期还长／USH 不
 * 可用时静默跳过，不打扰登录、不弹任何提示，只记 bootLog。 */
async function maybeRenewSelfBind() {
  try {
    const st = await leaNotifyInternalAsync({ cmd: 'selfbind.status' }, 10000);
    if (!st || st.ok !== true || !st.result || st.result.linked !== true) return;
    const exp = st.result.expires_at;
    if (typeof exp !== 'number' || exp - Date.now() > 7 * 24 * 3600 * 1000) return;
    let deviceId = null;
    try { deviceId = await resolveOwnNodeId(); } catch (e) { deviceId = null; }
    const r = await leaNotifyInternalAsync({ cmd: 'selfbind.renew', device_id: deviceId || '' }, 35000);
    if (r && r.ok === true) bootLog('lea.selfbind-renew-ok');
    else bootLog('lea.selfbind-renew-failed', (r && (r.code || r.reason)) || 'unknown');
  } catch (e) { /* best-effort：续期失败不影响登录 */ }
}
/* C1：桌面桥 IPC（console-preload.js 的 window.qfLea 调这些）。
 * 票据／挑战／nonce 只在内存里过一遍交 QFRLEA→USH；Key 明文永不经
 * 此处（USH 直接调 complete，响应 data 里也不含明文）。 */
trustedHandle('qf-lea-device-info', async () => {
  let deviceId = null;
  try { deviceId = await resolveOwnNodeId(); } catch (e) { deviceId = null; }
  return { ok: true, device_id: deviceId || '', device_name: os.hostname(), platform: 'windows' };
});
trustedHandle('qf-lea-selfbind-deliver', async (event, args) => {
  try {
    const a = (args && typeof args === 'object') ? args : {};
    const ticket = String(a.ticket || '');
    const challenge = String(a.challenge || '');
    const accountId = String(a.account_id || '');
    const deviceId = String(a.device_id || '');
    const nonce = String(a.nonce || '');
    const expiresAt = Number(a.expires_at);
    if (!ticket.startsWith('sbt_') || !challenge || !accountId || !deviceId ||
        !nonce || nonce.length < 8 || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
      return { ok: false, reason: 'bad-args' };
    }
    return await leaNotifyInternalAsync({
      cmd: 'selfbind.deliver-ticket', ticket, challenge, account_id: accountId,
      device_id: deviceId, nonce, device_name: String(a.device_name || ''),
      platform: String(a.platform || 'windows'), expires_at: expiresAt,
      server_base: String(a.server_base || ''),
    }, 35000);
  } catch (e) { return { ok: false, reason: 'throw' }; }
});
trustedHandle('qf-lea-ush-status', async () => {
  try { return await leaNotifyInternalAsync({ cmd: 'selfbind.ush-status' }, 10000); }
  catch (e) { return { ok: false, reason: 'throw' }; }
});
trustedHandle('qf-lea-selfbind-status', async () => {
  try { return await leaNotifyInternalAsync({ cmd: 'selfbind.status' }, 10000); }
  catch (e) { return { ok: false, reason: 'throw' }; }
});
trustedHandle('qf-lea-selfbind-renew', async (event, deviceId) => {
  try {
    const id = String(deviceId || '');
    if (!id) return { ok: false, reason: 'bad-args' };
    return await leaNotifyInternalAsync({ cmd: 'selfbind.renew', device_id: id }, 35000);
  } catch (e) { return { ok: false, reason: 'throw' }; }
});
trustedHandle('qf-lea-selfbind-clear', async () => {
  try { return await leaNotifyInternalAsync({ cmd: 'selfbind.clear-credential' }, 15000); }
  catch (e) { return { ok: false, reason: 'throw' }; }
});
/* S-021：LEA 本机状态查询（about 页诊断区读）。只读：经本地管道问
 * lea.status，脏响应由 lea-status.js 归一化为默认态；改操作（暂停／
 * 撤销／授权）不走渲染进程 IPC，只走 QFRLEA.exe 本地 CLI。 */
trustedHandle('qf-lea-local-status', async () => {
  try {
    const raw = await leaNotifyInternalAsync(leaStatus.buildLeaStatusRequest(), 10000);
    const st = leaStatus.parseLeaStatusResponse(raw);
    // emergency_stop：轮询见已停控且同步 pending 时，后台触发一次同步
    // （不 await、不阻塞状态响应；离线失败即保持 pending，下次轮询重试）。
    if (st && st.emergency_stopped === true && st.emergency_sync_status !== 'synced') {
      syncEmergencyStop(st).catch(() => {});
    }
    return st;
  } catch (e) { return leaStatus.parseLeaStatusResponse(null); }
});
/* emergency_stop：本机紧急停控（GPT 2026-11-18 裁决问题 1、六节）。
 * triggerEmergencyStop()：经本地管道发 lea.emergency-stop（专用 admission，
 * 不进 handle_internal 的 S-021 五命令面）；返回 QFRLEA 响应（逐项分开报
 * stopped_session／persisted／queue_drained／active_job／
 * meshcentral_interactive／sync_status）。停控成功即 best-effort 尝试
 * 同步一次（离线时保持 pending，下次状态轮询重试）。
 * syncEmergencyStop(knownStatus)：状态轮询见 emergency_stopped 且 sync
 * pending 时，把停控事件 POST 到服务端同步端点，拿回执后经内部管道发
 * lea.emergency-stop-sync 交 LEA 验签后改 synced。服务端回执的代次
 * （binding_epoch／grant_epoch）以服务端记录为准，设备不另报（主进程
 * 读不到 SY／BA 专属的标记文件，状态快照只带事件 ID 与设备 ID）。
 * 按钮接线（产品 UI）为后续项，此处只提供主进程函数；两个函数都不抛错，
 * 失败只记 bootLog＋返回 { ok:false, reason }。 */
async function triggerEmergencyStop() {
  try {
    const r = await leaNotifyInternalAsync({ cmd: 'lea.emergency-stop' }, 15000);
    if (!r || r.ok !== true) {
      bootLog('lea.emergency-stop-failed', (r && (r.code || r.reason)) || 'unknown');
      return { ok: false, reason: (r && (r.code || r.reason)) || 'unknown', detail: r && r.detail };
    }
    bootLog('lea.emergency-stop-ok', r.result && r.result.stop_event_id ? String(r.result.stop_event_id) : '');
    try { await syncEmergencyStop(); } catch (e) { /* ignore：下次轮询重试 */ }
    return r;
  } catch (e) { return { ok: false, reason: 'throw' }; }
}
async function syncEmergencyStop(knownStatus) {
  try {
    let st = knownStatus || null;
    if (!st) {
      const raw = await leaNotifyInternalAsync(leaStatus.buildLeaStatusRequest(), 10000);
      st = leaStatus.parseLeaStatusResponse(raw);
    }
    if (!st || st.emergency_stopped !== true) return { ok: false, reason: 'not-stopped' };
    if (st.emergency_sync_status === 'synced') return { ok: true, reason: 'already-synced' };
    if (!st.device_id || !st.emergency_stop_event_id) return { ok: false, reason: 'missing-context' };
    const sync = await extRequest('POST', ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.serviceOrigin) ? isoBoot.serviceOrigin : 'https://app.qfremote.top')) + '/api/lea/v1/emergency-stop/sync',
      { device_id: st.device_id, stop_event_id: st.emergency_stop_event_id });
    if (!sync || sync.status !== 200 || !sync.json || !sync.json.receipt) {
      bootLog('lea.emergency-stop-sync-failed', sync ? String(sync.status) : 'no-response');
      return { ok: false, reason: 'sync-failed', status: sync && sync.status };
    }
    const receipt = sync.json.receipt;
    const r = await leaNotifyInternalAsync({
      cmd: 'lea.emergency-stop-sync',
      stop_event_id: receipt.stop_event_id,
      synced_at: receipt.synced_at,
      signature: receipt.signature,
    }, 10000);
    if (!r || r.ok !== true) {
      bootLog('lea.emergency-stop-sync-confirm-failed', (r && (r.code || r.reason)) || 'unknown');
      return { ok: false, reason: 'confirm-failed' };
    }
    bootLog('lea.emergency-stop-sync-ok', String(st.emergency_stop_event_id));
    return r;
  } catch (e) { return { ok: false, reason: 'throw' }; }
}
/* V2a 登录通知自动重试的 main.js 侧接线（GPT 2026-11-18 定夺问题 2）。
 * 会话态读取：正式 RC 应优先用 Windows WTS API（需原生绑定，当前
 * Electron 主进程无 Node 绑定可用）；本实现用 qwinsta 解析作调度
 * 依据——只决定客户端“等不等”，绝不作为授权依据：每一次发送仍
 * 由 QFRLEA 服务端用 WTS API 独立鉴权。qwinsta 不可用／解析失败
 * 即 unknown，模块 fail-closed 不进等待。
 * 本进程会话 id 的取法：子进程与父进程同会话，故用 PowerShell 读
 * 其自身进程的 SessionId 即等于本进程会话 id；再用 qwinsta 按 ID
 * 查 STATE 列。两个子进程均异步 spawn、5 秒超时、失败即 unknown。 */
function spawnCapture(exe, args, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    let child = null;
    try {
      const cp = require('child_process');
      child = cp.spawn(exe, args, { windowsHide: true });
    } catch (e) { finish({ ok: false, stdout: '' }); return; }
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* ignore */ } finish({ ok: false, stdout: out }); }, timeoutMs);
    child.stdout.on('data', (d) => { out += String(d); if (out.length > 1024 * 1024) { try { child.kill(); } catch (e) { /* ignore */ } } });
    child.stderr.on('data', () => { /* 不读 stderr */ });
    child.on('error', () => { clearTimeout(timer); finish({ ok: false, stdout: out }); });
    child.on('close', () => { clearTimeout(timer); finish({ ok: true, stdout: out }); });
  });
}
function windowsSystemExe(name) {
  try {
    const root = process.env.SystemRoot || 'C:\\Windows';
    const p = path.join(root, 'System32', name);
    if (fs.existsSync(p)) return p;
  } catch (e) { /* ignore */ }
  return name;
}
async function queryLeaUserSid() {
  if (leaLoginSidCache) return leaLoginSidCache;
  try {
    const ps = windowsSystemExe(path.join('WindowsPowerShell', 'v1.0', 'powershell.exe'));
    const r = await spawnCapture(ps, ['-NoProfile', '-NonInteractive', '-Command', '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value'], 5000);
    const sid = String((r && r.stdout) || '').trim();
    if (/^S-1-5-[0-9-]+$/.test(sid)) { leaLoginSidCache = sid; return sid; }
  } catch (e) { /* ignore */ }
  return null;
}
async function queryLeaSessionState() {
  try {
    const ps = windowsSystemExe(path.join('WindowsPowerShell', 'v1.0', 'powershell.exe'));
    const r = await spawnCapture(ps, ['-NoProfile', '-NonInteractive', '-Command', '[System.Diagnostics.Process]::GetCurrentProcess().SessionId'], 5000);
    const sid = parseInt(String((r && r.stdout) || '').trim(), 10);
    if (!Number.isSafeInteger(sid)) return { sessionId: leaLoginSessionCache, state: 'unknown', stateName: '', source: 'qwinsta' };
    leaLoginSessionCache = sid;
    const qw = windowsSystemExe('qwinsta.exe');
    const q = await spawnCapture(qw, [], 5000);
    if (!q || q.ok !== true) return { sessionId: sid, state: 'unknown', stateName: '', source: 'qwinsta' };
    const parsed = leaLoginRetry.parseQwinstaSessionState(String(q.stdout || ''), sid);
    return { sessionId: sid, state: parsed.state, stateName: parsed.stateName, source: 'qwinsta' };
  } catch (e) { return { sessionId: leaLoginSessionCache, state: 'unknown', stateName: '', source: 'qwinsta' }; }
}
async function getLeaCurrentIdentityForRetry() {
  return {
    accountId: (typeof currentGateUsername === 'function' ? currentGateUsername() : '') || '',
    deviceId: leaLoginDeviceIdCache || '',
    windowsSessionId: leaLoginSessionCache,
    windowsUserSid: leaLoginSidCache,
    loginGeneration: leaLoginGeneration,
  };
}
/* 每次合法重发都重新取新鲜证明（attestation 证明 TTL 120 秒，重试
 * TTL 180 秒，复用旧证明可能已过期）。证明原文只经局部变量进
 * sendLoginAttempt，永不记日志、不落盘。取不到即 { ok:false }。 */
async function fetchLeaLoginProofFor(deviceId) {
  if (!deviceId) { bootLog('lea.login-proof-unavailable', 'no-device-id'); return { ok: false, reason: 'login-proof-unavailable' }; }
  try {
    const proofTarget = baseUrls.loginProofTarget(isoBoot);
    if (!proofTarget.ok || !proofTarget.url) {
      bootLog('lea.login-proof-unavailable', proofTarget.reason || 'not-connected');
      return { ok: false, reason: 'login-proof-unavailable' };
    }
    const at = await extRequest('POST', proofTarget.url, { device_id: String(deviceId) });
    if (at && at.status === 200 && at.json && typeof at.json.signature === 'string' && at.json.signature &&
        typeof at.json.key_id === 'string' && at.json.key_id &&
        typeof at.json.version === 'string' && at.json.version &&
        typeof at.json.account_id === 'string' && at.json.account_id &&
        typeof at.json.device_id === 'string' && at.json.device_id &&
        Number.isSafeInteger(at.json.issued_at) && Number.isSafeInteger(at.json.expires_at)) {
      const proof = JSON.stringify({ version: at.json.version, key_id: at.json.key_id,
        account_id: at.json.account_id, device_id: at.json.device_id,
        issued_at: at.json.issued_at, expires_at: at.json.expires_at, signature: at.json.signature });
      return { ok: true, proof: proof };
    }
    bootLog('lea.login-proof-unavailable', at ? String(at.status) : 'no-response');
    return { ok: false, reason: 'login-proof-unavailable' };
  } catch (e) { bootLog('lea.login-proof-unavailable', 'throw'); return { ok: false, reason: 'login-proof-unavailable' }; }
}
/* 竞态 B 的确认查询（获授权的 lea.status 只读查询）：只有当服务端
 * 最后一条本地命令确为本次尝试之后记下的 session.login_changed 且
 * 结果为 ok 时，才算超时那次发送其实已生效。确认不上即 unknown，
 * 绝不重发。last_result 语义见 QFRLEA.c lea_refresh_local_status：
 * 成功记 "ok"，拒绝记错误码；last_command_at 为 unix 秒。 */
async function confirmLeaLoginOutcomeFor(args) {
  try {
    const a = (args && typeof args === 'object') ? args : {};
    const raw = await leaNotifyInternalAsync(leaStatus.buildLeaStatusRequest(), 10000);
    const st = leaStatus.parseLeaStatusResponse(raw);
    if (!st || st.ok !== true) return { confirmed: false, reason: 'status-unavailable' };
    if (st.last_command !== 'session.login_changed') return { confirmed: false, reason: 'last-command-mismatch' };
    if (st.last_result !== 'ok') return { confirmed: false, reason: 'last-result-not-ok' };
    if (typeof a.attemptStartedAtUnix === 'number' && st.last_command_at < a.attemptStartedAtUnix) {
      return { confirmed: false, reason: 'last-command-before-attempt' };
    }
    if (a.deviceId && st.device_id && st.device_id !== a.deviceId) return { confirmed: false, reason: 'device-mismatch' };
    return { confirmed: true };
  } catch (e) { return { confirmed: false, reason: 'throw' }; }
}
function createLeaLoginRetryFor(account, deviceId) {
  return leaLoginRetry.createLeaLoginRetry({
    getSessionState: () => queryLeaSessionState(),
    getCurrentIdentity: () => getLeaCurrentIdentityForRetry(),
    fetchLoginProof: () => fetchLeaLoginProofFor(deviceId),
    sendLoginAttempt: async (args) => {
      const obj = { cmd: 'session.login_changed', account_id: String(args.accountId), device_id: String(args.deviceId || '') };
      const bound = baseUrls.bindLoginProof(obj, args && args.loginProof, isoBoot);
      if (!bound.ok) return { ok: false, reason: bound.reason || 'login-proof-unavailable' };
      const r = await leaNotifyInternalAsync(bound.payload, leaLoginRetry.ATTEMPT_TIMEOUT_MS);
      if (!r || typeof r !== 'object') return { ok: false, reason: 'bad-response' };
      return r;
    },
    confirmOutcome: (args) => confirmLeaLoginOutcomeFor(args),
    onAccepted: (info) => { bootLog('lea.login-retry-accepted', 'attempts=' + String(info.attempts) + ' retries=' + String(info.retriesUsed)); },
    onTerminalFailure: (info) => { bootLog('lea.login-retry-terminal', String(info.reason || 'unknown')); },
    logEvent: (event, detail) => {
      try { bootLog('lea.login-retry-' + String(event), JSON.stringify(detail || {}).slice(0, 200)); } catch (e) { /* ignore */ }
    },
  });
}
/* 绑定确认阶段（只在 login_changed 已确认成功后跑一次）：rebind 取票
 * 据 → keys.sync-revoked 写吊销快照 → binding.confirm。失败只记
 * 日志、绑定留 PENDING（fail-closed），绝不回头重发登录通知。
 * 随后 syncLockOwner（H25）与 maybeRenewSelfBind（C1 静默续期）。 */
async function finalizeLeaBinding(account, deviceId, epoch, loginResult) {
  if (deviceId && Number.isSafeInteger(epoch)) {
    const rb = await extRequest('POST', ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.serviceOrigin) ? isoBoot.serviceOrigin : 'https://app.qfremote.top')) + '/api/lea/v1/devices/' + encodeURIComponent(deviceId) + '/rebind', { account_id: String(account), binding_epoch: epoch });
    if (rb && rb.status === 200 && rb.json && rb.json.ticket) {
      const snap = rb.json.revocations;
      const fullIds = (snap && Array.isArray(snap.revoked_key_ids)) ? snap.revoked_key_ids : null;
      if (fullIds && fullIds.every((x) => typeof x === 'string' && x)) {
        const hasSnapGen = snap && snap.generation !== undefined;
        const genRaw = hasSnapGen ? snap.generation : rb.json.revocation_generation;
        let gen = null;
        let genBad = false;
        if (genRaw !== undefined) {
          if (typeof genRaw === 'number' && Number.isSafeInteger(genRaw) && genRaw >= 0) gen = genRaw;
          else genBad = true;
        }
        const sigRaw = snap && typeof snap.sync_signature === 'string' ? snap.sync_signature : null;
        if (genBad) {
          bootLog('lea.sync-revoked-bad-generation', JSON.stringify(genRaw));
        } else if (gen === null) {
          bootLog('lea.sync-revoked-no-generation');
        } else if (!sigRaw) {
          bootLog('lea.sync-revoked-no-signature');
        } else {
          const syncObj = { cmd: 'keys.sync-revoked', key_ids: fullIds, generation: gen, sync_signature: sigRaw };
          const sr = leaNotifyInternal(syncObj);
          if (!sr || sr.ok !== true) bootLog('lea.sync-revoked-failed', (sr && (sr.code || sr.reason)) || 'unknown');
        }
      } else {
        bootLog('lea.sync-revoked-no-snapshot', snap === undefined ? 'missing' : 'invalid');
      }
      const cf = leaNotifyInternal(Object.assign({ cmd: 'binding.confirm' }, rb.json.ticket));
      if (!cf || cf.ok !== true) bootLog('lea.binding-confirm-failed', (cf && (cf.code || cf.reason)) || 'unknown');
    } else {
      bootLog('lea.rebind-failed', rb ? String(rb.status) : 'no-response');
    }
  } else if (deviceId) {
    // 有 deviceId 但 LEA 响应里没有 binding_epoch：rebind/confirm 全
    // 跳过，绑定留 PENDING。正常不应发生（C 端 login_changed 的
    // result 格式由 lea_binding_login_result 锁死并单测覆盖），只记
    // 日志不静默（result 无秘密，只有 binding_epoch 等回包字段）。
    bootLog('lea.login-no-epoch', JSON.stringify(loginResult || null));
  }
  // H25：锁组件 device.json 跟随新账号（见 syncLockOwner）。
  try { await syncLockOwner(String(account)); } catch (e) { /* ignore */ }
  // C1：登录成功后静默续期检查（best-effort，不阻塞登录返回）。
  try { await maybeRenewSelfBind(); } catch (e) { /* ignore */ }
}
async function notifyLeaLogin(account) {
  if (IS_TEST && !testIsolationValidated) { bootLog('lea.login-notify-test-denied', 'isolation-not-validated'); return { ok: false, reason: 'test-isolation-not-validated' }; } // TEST 隔离：未通过启动校验绝不进入登录流程。
  try {
    if (!account || account === leaLastNotifiedAccount) return { ok: false, reason: 'skip' };
    /* V2a 行为⑨（跨调用单飞）：同一账号的前一次登录通知仍在途时不
     * 另起一轮——旧实例的 begin 仍在跑，新实例会重复发包。终态
     * （DONE/CANCELLED/EXPIRED/UNKNOWN_OUTCOME/FAILED）才放行。 */
    if (leaLoginRetryInstance) {
      const st = leaLoginRetryInstance.getState();
      if (st !== 'DONE' && st !== 'CANCELLED' && st !== 'EXPIRED' && st !== 'UNKNOWN_OUTCOME' && st !== 'FAILED') {
        return { ok: false, reason: 'already-in-flight' };
      }
    }
    let deviceId = null;
    try { deviceId = await resolveOwnNodeId(); } catch (e) { deviceId = null; }
    leaLoginDeviceIdCache = deviceId || '';
    /* 会话／SID 预取（best-effort，失败即 null、模块按 unknown
     * fail-closed；不阻塞首次发送——暂态判定只在被拒后才需要）。 */
    try { await queryLeaSessionState(); } catch (e) { /* ignore */ }
    try { await queryLeaUserSid(); } catch (e) { /* ignore */ }
    const generation = ++leaLoginGeneration;
    const retry = createLeaLoginRetryFor(String(account), deviceId || '');
    leaLoginRetryInstance = retry;
    /* V2a：登录通知走自动重试（1 次初发＋最多 2 次补发，TTL 180 秒，
     * 单发 30 秒兜底）。重试只覆盖 login_changed 未确认阶段；接受
     * 后才推进绑定确认，绑定失败不回头发登录通知。 */
    const outcome = await retry.begin({
      accountId: String(account), deviceId: deviceId || '',
      windowsSessionId: leaLoginSessionCache, windowsUserSid: leaLoginSidCache,
      loginGeneration: generation,
    });
    if (!outcome.accepted) {
      bootLog('lea.login-notify-failed', String(outcome.reason || 'retry-terminal') + ' exe=' + String(leaClientExePath() || ''));
      return { ok: false, reason: outcome.reason || 'retry-terminal' };
    }
    leaLastNotifiedAccount = String(account);
    // r8 副项（2026-11-11）：成功路径 boot log 只记失败项，登录成功在 boot log
    // 里无行可查（r7 实证：17:25 之后零新行，尽管其间 6 次 LEA 事件）。此处
    // 成功即记一行——去重保证同一账号一次登录只记一次（登出后重置），无账号、
    // 令牌、cookie 内容；4a 通过时 boot log 即有可观测的成功行。
    bootLog('lea.login-notify-ok');
    // DS 第二轮 #1：result.binding_epoch 正常是 JSON number（C 端 %lld 裸整数），
    // 但 stdout 万一被重序列化成字符串也不静默跳过——归一化后再验 isSafeInteger。
    // 缺失／非数字时 Number 得 NaN，仍走下面的 lea.login-no-epoch 分支。
    const rawEpoch = outcome.result && outcome.result.binding_epoch;
    const epoch = (typeof rawEpoch === 'number' || typeof rawEpoch === 'string') ? Number(rawEpoch) : NaN;
    retry.markBindingFinalize();
    await finalizeLeaBinding(String(account), deviceId, epoch, outcome.result);
    retry.markBindingDone();
    return { ok: true };
  } catch (e) { bootLog('lea.login-notify-throw', (e && e.message) || String(e)); return { ok: false, reason: 'throw' }; }
}
async function notifyLeaLogout() {
  try {
    // A7-whitelist：登出带 account_id（C 端须与当前绑定一致才放行；
    // 拿不到账号时不带字段，绑定在位时 C 端即拒绝）。
    const account = leaLastNotifiedAccount || (typeof currentGateUsername === 'function' ? currentGateUsername() : '') || '';
    leaLastNotifiedAccount = '';
    const logoutObj = { cmd: 'session.logout' };
    if (account) logoutObj.account_id = String(account);
    const r = leaNotifyInternal(logoutObj);
    if (!r || r.ok !== true) bootLog('lea.logout-notify-failed', (r && (r.code || r.reason)) || 'unknown');
    return { ok: !!(r && r.ok) };
  } catch (e) { bootLog('lea.logout-notify-throw', (e && e.message) || String(e)); return { ok: false }; }
}

// 4e 路径登录不通知 LEA（2026-11-11，r6 实证）：页内导航登录成功时
// location.hash 已是 '#home'，直接赋值不产生导航，did-navigate-in-page
// 不触发，processAuthPage 看不到本次登录，notifyLeaLogin 永不跑，绑定
// 留 UNBOUND、真签名回 QFR_LEA_NOT_BOUND。冷启动表单登录不受影响
// （hash 从 '' 变 '#home'，是真实导航）。
// 补跑口径：/qf-login 响应头一到即判定——POST＋200 且
// x-qf-login-result 不是 frozen／banned／locked 时，调度
// processAuthPage 补跑（500ms 首跑、2500ms 补跑、8000ms 兜底慢网翻壳；
// 页面翻壳需等 /me＋stats 两轮本地请求，r7 登录 #1 实证 500ms 在慢网下
// 会落在登录进行中，故登录分支另有新登录守门、不得在补跑中清 cookie，
// 见 processAuthPage 登录分支）。processAuthPage
// 是状态驱动、幂等：跑到时若页面已是控制台壳即通知 LEA；若仍是登录
// 表单（密码错等），console 分支不跑、无副作用。
// 注意：webapp 读完响应头即 cancel 响应体，故不用 onCompleted（取消后
// 不保证触发），用 onHeadersReceived。密码错与成功都回 200 且无
// x-qf-login-result 头，无法在头部区分——无妨，误触发只是一次廉价的
// processAuthPage 空转（console 分支以页面状态为准）。
function shouldScheduleLoginNotifyCheck(details) {
  try {
    if (!details || details.method !== 'POST' || details.statusCode !== 200) return false;
    const hdrs = details.responseHeaders || {};
    let v = '';
    for (const k of Object.keys(hdrs)) {
      if (String(k).toLowerCase() === 'x-qf-login-result') {
        const hv = hdrs[k];
        // 空数组时 hv[0] 为 undefined——须当作无值（''），不得 String(undefined)
        // 得 "undefined"（DS flash 复核指出，虽只影响一次无害的多调度，仍修正）。
        const first = Array.isArray(hv) ? hv[0] : hv;
        v = String(first === undefined || first === null ? '' : first).toLowerCase();
        break;
      }
    }
    return v !== 'frozen' && v !== 'banned' && v !== 'locked';
  } catch (e) { return false; }
}
// ---- end shouldScheduleLoginNotifyCheck ----
// r8 登录 #1（2026-11-11）：最近一次 /qf-login POST 响应头到达的时刻（毫秒），
// 供 processAuthPage 登录分支守门——新登录进行中不得清 cookie；登出时归零
// （见 handleManualLogout），守门只认“本次登出之后的新 POST”。
let lastLoginPostAt = 0;
const LOGIN_POST_QUIET_MS = 15000; // 新登录静默窗：POST 回包后 15 秒内登录分支不碰 cookie
let loginNotifyCheckTimers = [];
function scheduleLoginNotifyCheck() {
  try {
    for (const t of loginNotifyCheckTimers) { try { clearTimeout(t); } catch (e) {} }
    loginNotifyCheckTimers = [];
    loginNotifyCheckTimers.push(setTimeout(() => { processAuthPage().catch(() => {}); }, 500));
    loginNotifyCheckTimers.push(setTimeout(() => { processAuthPage().catch(() => {}); }, 2500));
    // r8：8000ms 第三档——慢网下 /stats 超过 2500ms 时前两档都只看到登录表单；
    // 有了登录分支守门，登录最终仍能成功翻壳，第三档保证翻壳后仍有一次 console
    // 分支观测、LEA 通知不漏（notifyLeaLogin 有去重，多跑无害）。
    loginNotifyCheckTimers.push(setTimeout(() => { processAuthPage().catch(() => {}); }, 8000));
  } catch (e) { /* ignore */ }
}
// ---- end scheduleLoginNotifyCheck ----

// H25／pkg4 DS-1：锁组件 device.json 的 ownerUsername 跟随当前登录账号。
// 两处 device.json：%ProgramFiles%\QFRemote\Lock\device.json 与组件源目录
// device.json。已是新账号则无事；否则先试直接写（保留其他字段），写不动
// （ProgramFiles 需提权）则走一次 UAC 的 PowerShell 改写并重启锁服务
// （QFLockSvc）。直接写成功的路径不主动碰服务——新机主在锁服务下次启
// 动时生效，避免停服务后起不来的窗口。
function lockDeviceJsonPaths() {
  const out = [];
  try {
    const pf = process.env.ProgramFiles || '';
    if (pf) out.push(path.join(pf, 'QFRemote', 'Lock', 'device.json'));
  } catch (e) { /* ignore */ }
  try { out.push(path.join(lockComponentSourceDir(), 'device.json')); } catch (e) { /* ignore */ }
  return out;
}
async function syncLockOwner(account) {
  if (IS_TEST) return { ok: false, reason: 'test-mode-denied' }; // TEST 隔离：完全跳过生产锁 owner 同步（含 notifyLeaLogin 成功后的调用路径）。
  if (!account) return { ok: false, reason: 'no-account' };
  let changed = false;
  let uacDispatched = false;
  const needUac = [];
  for (const p of lockDeviceJsonPaths()) {
    try {
      if (!fs.existsSync(p)) continue;
      let obj;
      try { obj = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { continue; }
      if (!obj || typeof obj !== 'object' || obj.ownerUsername === account) continue;
      obj.ownerUsername = account;
      try {
        fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
        changed = true;
      } catch (e) {
        // 直接写不动：记下来，最后一次 UAC 统一改写（H25 第二轮：两处
        // 路径只弹一次提权，且只重启一次锁服务）。
        needUac.push(p);
      }
    } catch (e) { /* ignore */ }
  }
  if (needUac.length) {
    try {
      const cp = require('child_process');
      const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
      // 一条 PowerShell 改全部路径，最后重启一次锁服务。
      // DS 第二轮 #2：锁安装器写 device.json 用无 BOM 的 [IO.File]::WriteAllText
      //（windows/privacy-lock/install.ps1:69）；Set-Content -Encoding UTF8 在
      // PS5.1 下带 BOM，锁组件读到 BOM 可能拒解析，故 UAC 路径沿用同一写法。
      const perFile = needUac.map((p) =>
        "$j = Get-Content " + q(p) + " -Raw | ConvertFrom-Json; $j.ownerUsername = " + q(account) + "; [IO.File]::WriteAllText(" + q(p) + ", ($j | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)));").join(' ');
      const inner = perFile + " Restart-Service -Name 'QFLockSvc' -ErrorAction SilentlyContinue";
      const psPath = sysPrograms.powershellPath();
      const child = cp.spawn(psPath, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
        "Start-Process -FilePath " + q(psPath) + " -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-Command'," + q(inner) + " -Verb RunAs -WindowStyle Hidden"], { windowsHide: true, cwd: sysPrograms.safeCwd() });
      // spawn() returns before a missing executable is reported. Handle the
      // error event here; it is not caught by the surrounding try/catch.
      uacDispatched = await new Promise((resolve) => {
        child.once('error', (err) => {
          bootLog('lea.lock-owner-uac-failed', err?.code || 'spawn-error');
          resolve(false);
        });
        child.once('spawn', () => resolve(true));
      });
      if (!uacDispatched) return { ok: false, changed, uacDispatched, reason: 'owner-uac-launch-failed' };
      bootLog('lea.lock-owner-uac', needUac.join(';'));
      // UAC 是异步的（用户要点允许），这里不阻塞登录；8 秒后重读校验，
      // 写上了记 uac-done，没写上记 uac-unconfirmed——下次登录再试一次。
      setTimeout(() => {
        try {
          let done = true;
          for (const p of needUac) {
            try {
              const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
              if (!obj || obj.ownerUsername !== account) done = false;
            } catch (e) { done = false; }
          }
          bootLog(done ? 'lea.lock-owner-uac-done' : 'lea.lock-owner-uac-unconfirmed', account);
        } catch (e) { /* ignore */ }
      }, 8000);
      // DS 第二轮 #3：UAC 只是已发起，不算“已更新”——changed 只记直接写成功；
      // 提权结果见 8 秒后校验日志（uac-done／uac-unconfirmed），下次登录再试。
    } catch (e2) {
      bootLog('lea.lock-owner-uac-failed', e2?.code || 'spawn-error');
      return { ok: false, changed, uacDispatched, reason: 'owner-uac-launch-failed' };
    }
  }
  if (changed) bootLog('lea.lock-owner-updated', account);
  return { ok: true, changed, uacDispatched };
}

// DS-6（M-C 中组，DS-REVIEW §3.4）：安装拉起须等结果、读 exit 码。
// UAC 人工确认＋三件安装的上限 180 秒；超时杀掉子进程报 install-timeout。
const INSTALL_WAIT_MS = 180000;
function waitInstallResult(child, timeoutMs) {
  return new Promise((resolve) => {
    let stderr = '';
    let done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => { try { child.kill(); } catch (e) {} finish({ timedOut: true, code: null, error: null, stderr }); }, timeoutMs || INSTALL_WAIT_MS);
    try {
      if (child.stderr && typeof child.stderr.on === 'function') child.stderr.on('data', (d) => { stderr += String(d); if (stderr.length > 4096) stderr = stderr.slice(-4096); });
      if (child.stdout && typeof child.stdout.on === 'function') child.stdout.on('data', () => {});
    } catch (e) { /* 流挂载失败不影响等退出码 */ }
    child.on('error', (err) => finish({ timedOut: false, code: null, error: err, stderr }));
    child.on('close', (code) => finish({ timedOut: false, code: code, error: null, stderr }));
  });
}

// r13 minor ①：backfill 复核 verdict 时序。UAC 提权是异步派发——外层
// powershell 一 Start-Process -Verb RunAs 即退出，waitInstallResult 等到的
// 只是派发完成；提权后的真安装（install-lea.ps1 停服／换件／重启）须等用户
// 点 UAC 确认后才跑，实测约 30–60 秒（r12：14:08:46 开始、14:09:16 完成）。
// 旧代码在 launched 后立即同步复核，必然撞上尚未替换的旧文件，记
// mismatch＋degraded，本启 verdict 粘滞（r12 14:08:34 实证：backfill 发起
// 后 1 秒又记一次 mismatch＋degraded，全程无 lea-installed 行）。
// 改为延迟重评：launched 后只记 lea-backfill-pending，不立即判；用
// setTimeout 链每 10 秒 quiet 复核一次（不记 mismatch 行，免刷屏），
// 哈希一致即记 lea-installed，耗尽（默认 180 次 ≈ 30 分钟，覆盖 UAC 慢点
// 与 install-lea.ps1 的 5s/15s/45s 重试退避）才记 lea-degraded。
// 不以 LEA_DEGRADED 标记提前停表：轮询期内标记可能是 UAC 未确认前的旧标记
// （install-lea.ps1 成功路径会清标记，启动时也会清旧标记），只以哈希复核为准。
// 仍非阻塞（setTimeout 链，返回值与 launched 语义不变）；同启内只调度一次。
let leaBackfillRecheckRunning = false;
function scheduleLeaBackfillRecheck(intervalMs, maxAttempts) {
  if (leaBackfillRecheckRunning) return false;
  leaBackfillRecheckRunning = true;
  const interval = (typeof intervalMs === 'number' && intervalMs > 0) ? intervalMs : 10000;
  const max = (typeof maxAttempts === 'number' && maxAttempts > 0) ? maxAttempts : 180;
  let attempts = 0;
  const tick = () => {
    attempts++;
    let installed = false;
    try { installed = leaServiceInstalled(true); } catch (e) { installed = false; }
    if (installed) {
      leaBackfillRecheckRunning = false;
      bootLog('system-services.lea-installed', '');
      return;
    }
    if (attempts >= max) {
      leaBackfillRecheckRunning = false;
      bootLog('system-services.lea-degraded', '');
      return;
    }
    setTimeout(tick, interval);
  };
  setTimeout(tick, interval);
  return true;
}

async function maybeInstallSystemServices(force) {
  if (IS_TEST) { bootLog('system-services.test-skip', ''); return { ok: false, reason: 'test-mode-denied' }; } // TEST 隔离：完全跳过（不装 LEA、不装锁组件、不拉 UAC）。
  if (process.platform !== 'win32') return { ok: false, reason: 'non-windows' };
  if (systemServicesInstallTried && !force) return { ok: false, reason: 'already-tried' };
  systemServicesInstallTried = true;
  const triedVersion = settings.systemServicesTriedVersion;
  const triedPayload = settings.systemServicesTriedPayload;
  // r12（DS 方案复核阻断点 1）：守门键＝版本 OR 载荷签名。r10／r11／
  // r12 同为 3.0.0，只比版本时同版号换载荷永不触发检查。版本变、或
  // 载荷签名变时放行检查；载荷缺失无法签名（开发态／旧包）时退回只
  // 比版本（旧行为）。入口即记两键（与旧 triedVersion 语义一致：同
  // 一（版本，载荷）只试一次，UAC 被拒后不再每启弹框；手动重试走
  // force=true）。triedPayload 是 r12 新键，旧设置里没有——已跑过
  // r11 的机器首启 r12 即放行检查，复测无需手动重置。
  const payloadSig = leaPayloadSignature();
  if (!force && triedVersion === app.getVersion() && (!payloadSig || triedPayload === payloadSig)) return { ok: false, reason: 'tried-this-version' };
  settings.systemServicesTriedVersion = app.getVersion();
  if (payloadSig) settings.systemServicesTriedPayload = payloadSig;
  saveSettings();
  const owner = currentGateUsername();
  if (!owner) { bootLog('system-services.no-owner'); return { ok: false, reason: 'no-owner' }; }
  const srcDir = lockComponentSourceDir();
  const installPs1 = path.join(srcDir, 'install.ps1');
  // F1：原生消费的脚本须走解包路径（见 unpackedAppPath 注）——
  // __dirname 在打包形态下是 app.asar 内路径，PowerShell 读不到。
  const sysPs1 = preferUnpackedPath(path.join(__dirname, 'install-system-services.ps1'));
  // helper 二进制：打包后在 resources/（解包后），开发态在 syshelper/。
  const helperExeRaw = (process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'QFSysHelper.exe')))
    ? path.join(process.resourcesPath, 'QFSysHelper.exe')
    : path.join(__dirname, 'syshelper', 'QFSysHelper.exe');
  const helperExe = preferUnpackedPath(helperExeRaw);
  if (!fs.existsSync(sysPs1)) {
    // DS-6（M-C 中组，DS-REVIEW §3.4）：sysPs1 单独必须存在——旧检查是
    // “两者都不存在才报”，installPs1 在、sysPs1 缺失时仍会拉起引用缺失
    // sysPs1 的命令。installPs1 缺失仍可容忍（install-system-services.ps1
    // 内部处理无锁源目录的情况），只把真正被执行的 sysPs1 卡死。
    bootLog('system-services.no-component', 'install-system-services.ps1');
    return { ok: false, reason: 'no-component' };
  }
  // A1：LEA 不再经本函数 UAC 补装（首装由安装器 QFRLEA.exe
  // --install-service 完成；登录只做健康检查，见 maybeCheckLeaHealth）。
  if (lockServiceInstalled()) {
    // H25：锁组件已装也不盲返——ownerUsername 须跟随当前登录账号。
    const sync = await syncLockOwner(owner);
    if (!sync.ok) return { ok: false, reason: sync.reason };
    // A1（2026-11-13）：锁已装＋LEA 缺失时也不再拉 wrapper 补装——
    // 首装 LEA 由安装器负责；本轮只记一行，由登录分支的健康检查
    // （maybeCheckLeaHealth）走修复路径（helper→一次 UAC --repair）。
    // wrapper 的 LEA 段仍在（锁未装时的一次 UAC 里顺带跑），但其内有
    // A1 跳过守卫：安装器已装好且健康时直接跳过，不无谓停服。
    // DS-R1 Q4 串行化：syncLockOwner 的 UAC 还在飞时本轮 defer（恢复每版本守门，下次登录再试；owner UAC 完成后 device.json 已
    // 是新账号，下次即走直接补装），避免两次 UAC 叠加与两个提权脚本并发改服务。
    if (!leaServiceInstalled()) {
      if (sync.uacDispatched) {
        systemServicesInstallTried = false;
        settings.systemServicesTriedVersion = triedVersion;
        settings.systemServicesTriedPayload = triedPayload;
        saveSettings();
        bootLog('system-services.lea-backfill-deferred', 'owner-uac-pending');
        return { ok: false, reason: 'owner-uac-pending' };
      }
      bootLog('system-services.lea-missing', 'health-check');
      // A1：锁已装即返回（不再落到下面的 wrapper 拉起——LEA 补装已移出
      // 本函数，见 maybeCheckLeaHealth／repairLeaService）。
      const reason2 = sync.changed ? 'owner-updated' : (sync.uacDispatched ? 'owner-uac-pending' : 'already-installed');
      bootLog('system-services.already-installed', sync.changed ? 'owner-updated' : (sync.uacDispatched ? 'owner-uac-pending' : undefined));
      return { ok: true, reason: reason2 };
    } else {
      // DS 第二轮 #3：直接写成功报 owner-updated；只发起了 UAC 报
      // owner-uac-pending（结果见 8 秒后校验日志），不谎报已更新。
      const reason = sync.changed ? 'owner-updated' : (sync.uacDispatched ? 'owner-uac-pending' : 'already-installed');
      bootLog('system-services.already-installed', sync.changed ? 'owner-updated' : (sync.uacDispatched ? 'owner-uac-pending' : undefined));
      return { ok: true, reason };
    }
  }
  // SHA-256 白名单校验（sys-helper.js）：脚本/二进制被改过就绝不提权拉起。
  // H20：install-lea.ps1 同在白名单（whitelist.json，5 件）；校验路径取
  // 下面的 leaPs1，与将被执行的那一份完全一致（F1：打包形态下为
  // $INSTDIR\LEA\install-lea.ps1，即 -LeaDir 指向的那一份；开发态为
  // helperExe 旁的 LEA/install-lea.ps1，不存在时跳过、不阻塞）。
  // 白名单加载异常即 fail-closed
  //（不再只记日志继续拉起——否则一次异常就能绕过本白名单）。
  // LEA 载荷目录（F1，深查发现）：SEC_LEA 把文件装到 $INSTDIR\LEA（与
  // QFRemote.exe 同级），与 helperExe 所在目录无关——旧推导
  // dirname(helperExe)/LEA 在打包形态下恒不存在，LEA 段永被跳过，
  // -LeaScriptHash 也永不随行（H20 双重门在打包形态下形同虚设）。
  // 打包形态按 process.execPath 取 $INSTDIR\LEA 并显式传 -LeaDir；
  // 开发态不传 -LeaDir，沿用旧推导（不存在即跳过 LEA，不误拷开发目录）。
  const packagedLeaDir = (app && app.isPackaged && process.execPath)
    ? path.join(path.dirname(process.execPath), 'LEA') : '';
  let leaScriptHash = '';
  try {
    const wl = sysHelper.loadWhitelist({ resourcesPath: process.resourcesPath || '', dirname: path.join(__dirname, 'syshelper') });
    const leaPs1 = packagedLeaDir
      ? path.join(packagedLeaDir, 'install-lea.ps1')
      : path.join(path.dirname(helperExe), 'LEA', 'install-lea.ps1');
    const bad = [];
    for (const f of [sysPs1, helperExe, installPs1, leaPs1]) {
      if (fs.existsSync(f) && !sysHelper.verifyFileHash(f, wl)) bad.push(path.basename(f));
    }
    if (bad.length) { bootLog('system-services.hash-mismatch', bad.join(',')); return { ok: false, reason: 'hash-mismatch' }; }
    if (fs.existsSync(leaPs1) && wl && wl.files && typeof wl.files['install-lea.ps1'] === 'string') {
      leaScriptHash = wl.files['install-lea.ps1'];
    }
  } catch (e) { bootLog('system-services.whitelist-throw', e && e.message || String(e)); return { ok: false, reason: 'hash-mismatch' }; }
  const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  // D-09：内嵌 Start-Process 的 -FilePath 同样用绝对路径（裸名劫持）。
  const inner = "Start-Process -FilePath '" + sysPrograms.powershellPath() + "' -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File'," +
    q(sysPs1) + ",'-Owner'," + q(owner) + ",'-HelperExe'," + q(helperExe) + ",'-LockDir'," + q(srcDir) +
    (packagedLeaDir ? ",'-LeaDir'," + q(packagedLeaDir) : '') +
    // r13 minor ②：把当前应用版本号传给 wrapper，再由 wrapper 转传
    // install-lea.ps1 写 version.json 的 main_version；旧版不传时
    // install-lea.ps1 默认 ''，backfill 会把 main_version 写空（r12 实证
    // "3.0.0"→""）。
    ",'-MainVersion'," + q(app.getVersion()) +
    (leaScriptHash ? ",'-LeaScriptHash'," + q(leaScriptHash) : '') + " -Verb RunAs -WindowStyle Hidden";
  try {
    const childProcess = require('child_process');
    const child = childProcess.spawn(sysPrograms.powershellPath(),
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', inner], { windowsHide: true, cwd: sysPrograms.safeCwd() });
    // DS-6：spawn 后等结果、读 exit 码，UAC 被拒／脚本非零退出即报失败，
    // 不再一拉起就返 launched。reason 仍为 'launched'（调用方与 B-LEA 测试
    // 约定的成功串），但此时已是退出码为 0 后的确认，不再是仅拉起。
    // 子进程无可观测的 stdout/stderr 时无法等结果（如 stdio 被设为 ignore），
    // 退回 launched 并记日志——正常 spawn（默认 pipe）一律有流、一律等结果。
    if (!child || typeof child.on !== 'function' || !child.stdout || !child.stderr) {
      bootLog('system-services.launched-unobserved', 'owner-set');
      return { ok: true, reason: 'launched' };
    }
    const r = await waitInstallResult(child, INSTALL_WAIT_MS);
    if (r.timedOut) { bootLog('system-services.install-timeout', ''); return { ok: false, reason: 'install-timeout' }; }
    if (r.error) { bootLog('system-services.launch-failed', String((r.error && r.error.message) || r.error)); return { ok: false, reason: 'launch-failed' }; }
    if (r.code !== 0) { bootLog('system-services.install-failed', 'code=' + r.code + (r.stderr ? ' ' + r.stderr : '')); return { ok: false, reason: 'install-failed' }; }
    bootLog('system-services.launched', 'owner-set');
    return { ok: true, reason: 'launched' };
  } catch (e) {
    bootLog('system-services.launch-throw', e && e.message || String(e));
    return { ok: false, reason: 'launch-failed' };
  }
}

// r11①：heal 弹窗单飞守卫＋同会话去重键。原生 showMessageBox 被连调
// 两次会在 Windows 上叠两张一模一样的框：点 X 关掉上面一张、下面还
// 有一张，帧面分毫不差，看起来就是“X 点了没反应”（r10 实测）；回车
// 因按钮有焦点每次都能关，更印证是叠框而非 X 失灵。守卫保证同一时间
// 只有一张；cancelId: 0 让 X/ Esc 明确走“知道了”分支。
let healDialogOpen = false;
let lastHealShownKey = null;
async function showHealFailure(msg, shownKey) {
  if (healDialogOpen) return;
  healDialogOpen = true;
  // 键在这里写（弹窗真正打开时）：被单飞守卫挡掉的那次不算已提醒，
  // 下次同失败再触发时仍会弹，不会永久丢失一次提示。
  if (typeof shownKey === 'string') lastHealShownKey = shownKey;
  try {
    const owner = (win && !win.isDestroyed()) ? win : undefined;
    await dialog.showMessageBox(owner, {
      type: 'warning', title: 'QFRemote', message: msg,
      buttons: ['知道了'], defaultId: 0, cancelId: 0, noLink: true
    });
  } catch (e) { /* ignore */ } finally { healDialogOpen = false; }
}

// 强更页自测（仅 QFREMOTE_PREVIEW=force）：截强更页 -> 点「立即更新」走真下载 ->
// 等核对结果 -> 再截一轮 -> 把阶段结果与「下载完待更仍在」的断言写 JSON -> 退出。
async function runForcePreviewFlow() {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const out = { mode: 'force', gated: !!forceWin, fromVersion: app.getVersion() };
  try {
    if (forceWin && !forceWin.isDestroyed()) {
      out.toVersion = forceState.manifest ? forceState.manifest.version : null;
      await sleep(900);
      const img1 = await forceWin.webContents.capturePage();
      if (PREVIEW_DIR) fs.writeFileSync(path.join(PREVIEW_DIR, '_pv_force1.png'), img1.toPNG());
      await forceWin.webContents.executeJavaScript("document.getElementById('forceBtn').click()");
      let fProgN = 0;
      for (let i = 0; i < 240 && forceState.phase !== 'downloaded' && forceState.phase !== 'failed'; i++) {
        await sleep(500);
        if (process.env.QFREMOTE_PREVIEW_PROGRESS_SHOTS === '1' && i % 8 === 4 && fProgN < 6 && forceWin && !forceWin.isDestroyed()) {
          fProgN++;
          try { const pim = await forceWin.webContents.capturePage(); if (PREVIEW_DIR) fs.writeFileSync(path.join(PREVIEW_DIR, '_pv_force_prog' + fProgN + '.png'), pim.toPNG()); } catch (e) { /* ignore */ }
        }
      }
      out.phase = forceState.phase;
      out.download = forceState.download || null;
      out.error = forceState.error || null;
      await sleep(600);
      const img2 = await forceWin.webContents.capturePage();
      if (PREVIEW_DIR) fs.writeFileSync(path.join(PREVIEW_DIR, '_pv_force2.png'), img2.toPNG());
      const fresh = loadSettings();
      out.pendingAfterDownload = fresh.pendingUpdate || null; // 下载完不清，装完新版首启才清
      // 演练专用（QFREMOTE_PREVIEW_FORCE_RELEASE=1）：失败态点「先进入软件」验放行回路
      if (process.env.QFREMOTE_PREVIEW_FORCE_RELEASE === '1' && forceState.phase === 'failed') {
        await forceWin.webContents.executeJavaScript("document.getElementById('releaseBtn').click()");
        for (let i = 0; i < 20 && !win; i++) await sleep(500);
        out.releasedToMain = !!win;
        out.forceClosed = !forceWin;
        await sleep(1500);
        await captureToolbarContent('_pv_release');
      }
    }
  } catch (e) { out.fatal = e.message; }
  try {
    if (PREVIEW_DIR) fs.writeFileSync(path.join(PREVIEW_DIR, '_pv_force_result.json'), JSON.stringify(out, null, 2));
  } catch (e) { /* ignore */ }
  app.exit(0);
}

// ---------- 诊断信息一键复制（内容严禁含任何账号密码，拼完在此一处可查） ----------
function buildDiagnostics() {
  const p = lastProbe;
  const probeText = !p || !p.at
    ? '还没有检测结果'
    : (p.ok ? '可达' : '不可达') + '（' + new Date(p.at).toLocaleString('zh-CN', { hour12: false }) + '，' + p.detail + (p.ms != null ? '，用时 ' + p.ms + ' 毫秒' : '') + '）';
  const st = (settings.stats && typeof settings.stats === 'object') ? settings.stats : {};
  const lines = [
    'QFRemote 诊断信息',
    '软件版本：v' + app.getVersion(),
    '构建日期：' + (BUILD_INFO.buildDate || '—'),
    '系统版本：' + os.version() + '（' + process.platform + ' ' + os.arch() + '，内核 ' + os.release() + '）',
    '服务器连通性检测：' + probeText,
    '整页断线次数：' + (st.offlineCount || 0) + ' 次',
    '自动重连次数：' + (st.watchdogReconnectCount || 0) + ' 次',
    '记住账号密码：' + (credStore.has() ? '已开启（本机加密保存）' : '未开启'),
    '启动日志：' + bootLogPath()
  ];
  return lines.join('\n');
}
trustedHandle('qf-diagnostics-copy', () => {
  const text = buildDiagnostics();
  clipboard.writeText(text);
  return text;
});

// ---------- 隐私锁窗口（v2.0.0，单例，桥与接缝见 lock.js） ----------
// 口径写死：手动开关、默认关、开锁必须先设密码、非机主不显示开关（服务端判
// owner、面板只呈现）。壳不存任何密码，密码只在提交瞬间过桥。
const lockBridge = lockBridgeMod.createLockBridge(
  () => { const s = session.fromPartition(testPolicy.consolePartition()); permissionPolicy.installPermissionPolicy(s); return s; }, // S-003
  { mock: PREVIEW === 'lock' || process.env.QFREMOTE_LOCK_MOCK === '1', clientVersion: () => clientVersion.getClientVersion() }
);
let lockWin = null;
function openLockWindow() {
  stopDesktopWindow();
  if (lockWin && !lockWin.isDestroyed()) { lockWin.focus(); return; }
  const lockSize = clampSizeToWorkArea(520, 760);
  lockWin = new BrowserWindow({
    width: lockSize.width,
    height: lockSize.height,
    frame: false,
    resizable: false,
    center: true,
    title: 'QFRemote 隐私锁',
    backgroundColor: windowBgColor(),
    backgroundMaterial: windowBackgroundMaterial(),
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'lock-preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  lockWin.loadFile(path.join(__dirname, 'lock.html'), {
    query: { t: currentTheme() }
  });
  viewRegistry.register('lock', lockWin, { kind: 'window' }); // S-001
  lockWin.on('closed', () => { viewRegistry.unregister('lock'); lockWin = null; });
  if (PREVIEW === 'lock') {
    lockWin.webContents.once('did-finish-load', () => setTimeout(captureLockPreview, 1600));
  }
}
async function captureLockPreview() {
  try {
    if (PREVIEW_DIR && lockWin && !lockWin.isDestroyed()) {
      const img = await lockWin.webContents.capturePage();
      fs.writeFileSync(path.join(PREVIEW_DIR, '_pv_lock.png'), img.toPNG());
    }
  } catch (e) { /* ignore */ }
  app.exit(0);
}
async function lockCall(fn) {
  try { return Object.assign({ ok: true }, await fn()); }
  catch (e) { return { ok: false, code: (e && e.code) || null, error: (e && e.message) || '操作失败，请稍后再试。' }; }
}
trustedHandle('qf-lock-devices', async () => {
  if (IS_TEST) return testPolicy.testDenied('qf-lock-devices'); // TEST 隔离：禁用生产锁操作。
  try {
    const devices = await lockBridge.listDevices();
    // W-11：每台设备附 presence 在线态（online true/false/null=未知）与
    // 是否本机（isLocal），面板据此拆三句文案＋离线一键修复。
    const ownId = await resolveOwnNodeId().catch(() => null);
    const enriched = await Promise.all(devices.map(async (d) => {
      let online = null;
      try {
        const bare = devicesMod.bareNodeId(d.id);
        if (bare) {
          const r = await extRequest('GET', ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.serviceOrigin) ? isoBoot.serviceOrigin : 'https://app.qfremote.top')) + '/api/device/presence?nodeid=' + encodeURIComponent(bare), null);
          if (r && r.status === 200 && r.json) {
            const p = agentHeal.parsePresenceResponse(r.json);
            if (p) online = p.verdict === 'online';
          }
        }
      } catch (e) { /* 在线态取不到即未知，不挡面板 */ }
      return Object.assign({}, d, { online, isLocal: !!(ownId && devicesMod.bareNodeId(d.id) === ownId) });
    }));
    return { ok: true, devices: enriched };
  } catch (e) {
    return { ok: false, code: (e && e.code) || null, error: (e && e.message) || '暂时无法连接隐私锁服务，请检查网络后重试。' };
  }
});
// W-11：锁面板离线「一键修复」——走统一自愈阶梯（手动，不受每日封顶限）。
trustedHandle('qf-lock-repair', async () => {
  try {
    const r = await runStartupAgentHeal({ manual: true });
    return { ok: true, outcome: (r && r.outcome) || 'unknown', code: (r && r.code) || null };
  } catch (e) { return { ok: false, outcome: 'unknown' }; }
});
// W-11：锁面板「立即安装锁组件」——再试一次系统服务首装。
trustedHandle('qf-lock-install-component', async () => {
  try { return await maybeInstallSystemServices(true); } catch (e) { return { ok: false, reason: 'throw' }; }
});
// W-11：NEED_LOGIN 时「去登录」——关面板、切控制台登录页。
trustedOn('qf-lock-go-login', () => {
  try { if (lockWin && !lockWin.isDestroyed()) lockWin.close(); } catch (e) { /* ignore */ }
  try { showView('console'); } catch (e) { /* ignore */ }
  try { if (win && !win.isDestroyed()) { if (!win.isVisible()) win.show(); win.focus(); } } catch (e) { /* ignore */ }
});
// W-11：未登记时「打开设备页」——关面板、回设备列表。
trustedOn('qf-lock-open-devices', () => {
  try { if (lockWin && !lockWin.isDestroyed()) lockWin.close(); } catch (e) { /* ignore */ }
  try { showView('devices'); } catch (e) { /* ignore */ }
  try { if (win && !win.isDestroyed()) { if (!win.isVisible()) win.show(); win.focus(); } } catch (e) { /* ignore */ }
});
// W-14：关于面板「重新尝试修复」——手动触发自愈，不受每日 3 次封顶限。
trustedHandle('qf-heal-retry', async () => {
  try {
    const r = await runStartupAgentHeal({ manual: true });
    return { ok: true, outcome: (r && r.outcome) || 'unknown', code: (r && r.code) || null };
  } catch (e) { return { ok: false, outcome: 'unknown' }; }
});
trustedHandle('qf-lock-enable', (e, id, password) => IS_TEST ? testPolicy.testDenied('qf-lock-enable') : lockCall(() => lockBridge.enable(id, password))); // TEST 隔离：禁用生产锁操作。
trustedHandle('qf-lock-disable', (e, id, opts) => IS_TEST ? testPolicy.testDenied('qf-lock-disable') : lockCall(() => lockBridge.disable(id, opts))); // TEST 隔离：禁用生产锁操作。
trustedHandle('qf-lock-challenge', (e, id, op) => IS_TEST ? testPolicy.testDenied('qf-lock-challenge') : lockCall(() => lockBridge.challenge(id, op))); // TEST 隔离：禁用生产锁操作。
trustedHandle('qf-lock-reset', (e, id, loginPassword, newPassword) => IS_TEST ? testPolicy.testDenied('qf-lock-reset') : lockCall(() => lockBridge.reset(id, loginPassword, newPassword))); // TEST 隔离：禁用生产锁操作。
trustedOn('qf-lock-open', () => openLockWindow());
trustedOn('qf-lock-close', (event) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  if (w) w.close();
});
trustedOn('qf-lock-open-friends', () => {
  showView('friends');
  if (lockWin && !lockWin.isDestroyed()) lockWin.close();
  if (win && !win.isDestroyed()) { win.show(); win.focus(); }
});

// ---------- 关于 ----------
trustedOn('qf-about-open', () => openAbout());
// 注册入口同框（2.3.1 阶段 E，阶段 A 点名修正）：关于窗的注册入口不再
// 打开外部浏览器，改与工具栏注册同口径——回主窗控制台视图内打开注册页。
trustedOn('qf-open-register', () => {
  try { showView('console'); } catch (e) { /* ignore */ }
  try { if (view && !view.webContents.isDestroyed()) view.webContents.loadURL(REGISTER_URL); } catch (e) { /* ignore */ }
  try { if (win && !win.isDestroyed()) { if (!win.isVisible()) win.show(); win.focus(); } } catch (e) { /* ignore */ }
});
trustedOn('qf-about-close', (event) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  if (w) w.close();
});
// 正式「退出登录」（v2.3.0）：「我的」页入口 -> 原生确认 -> 级联终止各子
// 会话 -> 走既有手动退出 machinery（清保险箱/标记）-> 控制台回登录页。
// 许可拦截面的退出按钮（qf-gate-logout）走同一段口径（确认文案、级联
// 终止、handleManualLogout、回登录页逐项一致，不另造平行退出）。
trustedHandle('qf-logout-request', async () => {
  const owner = (aboutWin && !aboutWin.isDestroyed()) ? aboutWin : win;
  let r = null;
  try {
    r = await dialog.showMessageBox(owner, {
      type: 'question', title: 'QFRemote',
      message: '退出后将清除本机保存的登录信息，下次使用需重新登录。是否继续？',
      buttons: ['退出登录', '取消'], defaultId: 1, cancelId: 1, noLink: true
    });
  } catch (e) { /* ignore */ }
  if (!r || r.response !== 0) return { ok: false, cancelled: true };
  await terminateSubSessions().catch(() => {});
  handleManualLogout();
  // P1-4a（2026-11-11 第三轮）：登出清 cookie 须在回登录页之前完成。
  // handleManualLogout 内是 fire-and-forget，loadURL 立即走会与重载后
  // 页面的 checkSession /me 竞速；cookie 未清净时 /me 仍回 200，
  // checkSession 把 S.auth 翻回 'in'、出登录态首页（r6 真机实测），
  // 之后心跳 401 才落 BanLock 插页，表单迟迟不出。主进程登出路径不走
  // webapp doLogout、不置 S._manualLogout/持久标记，checkSession 守门
  // 对此路径无效，唯一确定性保障就是清净再 load。此处按
  // gateTerminateSession 同款口径先等清净再 loadURL。
  // clearConsoleSession 为本机 Electron cookies 操作、无网络 I/O，
  // 正常毫秒级完成，不会久挂登出。
  try {
    if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) await autologinMod.clearConsoleSession(authSession(), isoBoot.consoleUrl);
    else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) await autologinMod.clearConsoleSession(authSession(), CONSOLE_URL);
  } catch (e) { /* ignore */ }
  try { flushConsoleCookies(); } catch (e) { /* ignore */ }
  try {
    if (view && !view.webContents.isDestroyed()) {
      if (typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl && !(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(isoBoot.consoleUrl + 'logout');
      else if (!(typeof isolationBootStop !== 'undefined' && isolationBootStop)) view.webContents.loadURL(CONSOLE_URL + 'logout');
    }
  } catch (e) { /* ignore */ }
  try { showView('console'); } catch (e) { /* ignore */ }
  try { if (aboutWin && !aboutWin.isDestroyed()) aboutWin.close(); } catch (e) { /* ignore */ }
  return { ok: true };
});

app.whenReady().then(async () => {
  if (isolationBootStop) return;
  bootLog('whenReady.begin', 'version=' + app.getVersion());
  // W1：系统深浅监听只注册一次（跟随系统时才跟随，手动档不动）。
  registerThemeUpdatedListener();
  powerMonitor.on('lock-screen', stopDesktopWindow);
  // r10：启动即打解析后的 boot log 实际路径（含 per-session Temp\1 这一层），
  // 验证者按行取路径，不再猜目录。
  bootLog('bootlog.path', bootLogPath());
  try {
  if (!gotSingleLock) return;
  // D-06：崩溃哨兵——启动时立哨兵；上次残留即非正常退出（崩溃/强杀），
  // 下次启动弹二选一（正常启动 / 安全模式）；--safe-mode 直接进安全模式。
  // 安全模式：跳过静默登录、启动 agent 自愈、自动更新检查、社交预加载、
  // 积分心跳，只开主窗口（OBS 安全模式口径：禁第三方插件/实验功能）。
  try {
    safeMode = crashHandler.safeModeFromArgv(process.argv);
    if (!PREVIEW) {
      const hadCrash = crashHandler.markStartup(app.getPath('userData'));
      if (hadCrash && !safeMode) {
        const latest = crashHandler.latestCrashReport(app.getPath('userData'));
        const choice = dialog.showMessageBoxSync({
          type: 'warning', title: 'QFRemote',
          message: '上次 QFRemote 未正常退出（可能是崩溃）。',
          detail: '安全模式会跳过静默登录、启动自愈、自动更新检查与社交预加载，只开主窗口。' +
            (latest ? '已保存一份崩溃报告（' + latest.name + '）。' : ''),
          buttons: ['正常启动', '安全模式启动'], defaultId: 0, cancelId: 0, noLink: true
        });
        if (choice === 1) safeMode = true;
      }
      if (hadCrash) bootLog('crash.previous-abnormal-exit', 'safeMode=' + safeMode);
      // 上传同意：只在有最新报告且未定过同意时问一次；未同意绝不上传。
      // 接收端点见 CRASH-REPORT-SPEC.md（POST /api/lea/v1/crash-report，
      // 匿名接收＋强防护）；同意后由下面 decideUpload 判定放行再 POST。
      if (hadCrash && settings.crashUploadConsent === undefined) {
        const latest = crashHandler.latestCrashReport(app.getPath('userData'));
        if (latest) {
          const up = dialog.showMessageBoxSync({
            type: 'question', title: 'QFRemote',
            message: '是否把最近一份崩溃报告发给我们，帮助定位问题？',
            detail: '只发最新一份技术报告（版本号、系统版本、崩溃堆栈），不含账号、密码、聊天与屏幕内容。不同意也不会再问。',
            buttons: ['发送', '不发送'], defaultId: 1, cancelId: 1, noLink: true
          });
          settings.crashUploadConsent = up === 0 ? 'granted' : 'denied';
          saveSettings();
        }
      }
      if (hadCrash) {
        const crashEndpoint = ((typeof isolationBootStop !== 'undefined' && isolationBootStop) ? '' : ((typeof useIso !== 'undefined' && useIso && isoBoot && isoBoot.consoleUrl) ? isoBoot.consoleUrl : CONSOLE_URL)).replace(/\/+$/, '') + crashHandler.CRASH_REPORT_PATH;
        const dec = crashHandler.decideUpload({
          consented: settings.crashUploadConsent === 'granted',
          endpoint: crashEndpoint,
          latest: crashHandler.latestCrashReport(app.getPath('userData'))
        });
        bootLog('crash.upload-decision', dec.action + '/' + dec.reason);
        if (dec.action === 'upload' && dec.file) {
          // 上传不阻塞启动：fire-and-forget；只有 2xx 才删本地报告，
          // 其它状态／超时一律保留本地文件，不重试、不伪装成功。
          try {
            const text = fs.readFileSync(dec.file, 'utf8');
            const payload = crashHandler.buildCrashUploadPayload(text, { arch: process.arch });
            if (!payload) { bootLog('crash.upload-skip', 'payload-unparseable'); }
            else {
              // L-09：崩溃上报匿名接收，上传不附控制台会话 Cookie
              // （服务端忽略 Cookie、不记日志，客户端多发一次无意义）。
              Promise.resolve(extRequest('POST', crashEndpoint, payload, { noCookie: true })).then((r) => {
                // F-WIN-11（2026-11-15）：服务端 2xx 均为上传成功，只认 200
                // 会把 201/202 的已上报报告误记失败并残留本地文件。
                if (r && r.status >= 200 && r.status < 300) {
                  try { fs.unlinkSync(dec.file); } catch (e) {}
                  bootLog('crash.upload-ok', payload.report_id);
                } else {
                  bootLog('crash.upload-failed', 'status=' + (r ? r.status : 0));
                }
              }).catch((e) => { bootLog('crash.upload-failed', 'throw=' + (e && e.message || String(e))); });
            }
          } catch (e) { bootLog('crash.upload-failed', 'throw=' + (e && e.message || String(e))); }
        }
      }
    }
  } catch (e) { bootLog('crash.startup-check.throw', e && e.message || String(e)); }
  try {
    app.setAboutPanelOptions({
      applicationName: 'QFRemote',
      applicationVersion: app.getVersion(),
      version: app.getVersion(),
      copyright: 'QFRemote'
    });
  } catch (e) { /* ignore */ }
  // W-31：版本回落链取空时记一行（不阻塞启动）。
  try { if (!clientVersion.getClientVersion()) bootLog('client-version-fallback-empty'); } catch (e) { /* ignore */ }
  applyAutoLaunchDefault();
  if (PREVIEW === 'splash') { createSplash(); return; }
  seedUpdateStateFromPending();
  if (PREVIEW === 'lock') {
    // 自测专用：只开隐私锁面板（mock 桥），截图后退出，不建主窗口
    openLockWindow();
    setTimeout(captureLockPreview, 6000); // 兜底
    return;
  }
  if (PREVIEW === 'force') {
    // 自测专用：只跑启动门。门放行（无待更/断网）时也留一份结果再退出。
    const gated = await startupUpdateGate();
    if (!gated) {
      try {
        if (PREVIEW_DIR) {
          fs.writeFileSync(path.join(PREVIEW_DIR, '_pv_force_result.json'), JSON.stringify({
            mode: 'force', gated: false, fromVersion: app.getVersion(),
            pendingAfterGate: loadSettings().pendingUpdate || null
          }, null, 2));
        }
      } catch (e) { /* ignore */ }
      app.exit(0);
    }
    return;
  }
  // D-08 stage1：窗口先出——建主窗在任何网络请求之前（更新门、服务地址
  // 刷新、更新检查、agent 自愈全在窗口出现之后跑）；出错也出窗口。
  // D-07：启动最小化到托盘时，主窗不弹出来（showMain 内 suppress）。
  suppressShowMain = !PREVIEW && trayManager.traySettings(settings).minimizeToTray;
  if (!createWindow()) {
    bootLog('whenReady.createWindow.failed');
    try { app.exit(1); } catch (e) { /* ignore */ }
    return;
  }
  // D-07：托盘随主窗建（开关全关时不建）；Explorer 重启丢图标时每 60 秒
  // 巡检一次，实例已销毁即重建（Electron 未暴露 Explorer 重启事件）。
  ensureTray();
  setInterval(() => { try { if (trayMgr && !trayMgr.isAlive()) ensureTray(); } catch (e) { /* ignore */ } }, 60000);
  if (!PREVIEW) {
    // D-08 stage2：启动更新门移到窗口出现之后跑，带 8 秒硬超时（门内已有
    // 4s/10s 硬超时）；超时/出错即放行进主窗，绝不卡启动。
    const gateRes = await startupStages.runStep(() => startupUpdateGate(), 8000, (m) => bootLog('startup-gate', m));
    if (gateRes.ok && gateRes.value) {
      // W-02④：强更窗没出来就留主窗，绝不留无窗口僵尸；出来了才销毁主窗。
      if (forceWin && !forceWin.isDestroyed()) {
        try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) { /* ignore */ }
        return;
      }
      bootLog('whenReady.gated-no-forceWin.fallback');
    } else if (gateRes.timedOut) {
      bootLog('startupUpdateGate.timeout-fallback', 'gate timed out, main window proceeds');
    }
  }
  // D-08 stage3：服务地址刷新是 deferred 阶段，窗口出现后再跑。
  svcUrls.refresh().then(() => applySvcUrls()).catch(() => {});
  // 软件内更新：启动后自动查一次（失败安静无提示，见 update.js 文件头；
  // W-26：自动检查用 5s 超时）；安全模式下跳过。
  setTimeout(() => { if (!safeMode) runUpdateCheck(5000, { auto: true }).catch(() => {}); }, 2000);
  // 本机 agent 自愈兜底（2.4.4）：启动后异步自检 .msh，发现地址过期
  // 即提权修复（弹一次 UAC），不拦启动、不影响更新检查。
  // 延迟 5 秒（原 3 秒）：给安装器刚拉完的自愈留出写入日志的时间，
  // 让进行中守卫（120 秒）能看到启动行，避免双弹 UAC。安全模式下跳过。
  setTimeout(() => { if (!safeMode) runStartupAgentHeal().catch(() => {}); }, 5000);
  } catch (e) {
    // W-02④：whenReady 任何一步抛错都记日志后兜底建主窗；建不出则干净退出，
    // 宁可退出让用户能再双击，也不留僵尸进程占单实例锁。
    bootLog('whenReady.crash', e && e.stack || String(e));
    try {
      if (!createWindow()) { bootLog('whenReady.fallback.failed'); try { app.exit(1); } catch (err) { /* ignore */ } }
    } catch (e2) {
      bootLog('whenReady.fallback.throw', e2 && e2.stack || String(e2));
      try { app.exit(1); } catch (err) { /* ignore */ }
    }
  }
});

app.on('before-quit', () => {
  appQuitting = true;
  stopDesktopWindow();
  flushConsoleCookies();
  // V2a：窗口退出即作废在途登录重试（不再发包）。
  try { if (leaLoginRetryInstance) leaLoginRetryInstance.cancel('identity-changed'); } catch (e) { /* ignore */ }
  leaLoginRetryInstance = null;
  // D-06：干净退出拆哨兵（app.exit 的崩溃路径不走这里，哨兵残留）；
  // D-07：退出时销毁托盘图标，不留幽灵图标。
  try { if (!PREVIEW) crashHandler.markCleanShutdown(app.getPath('userData')); } catch (e) { /* ignore */ }
  try { if (trayMgr) trayMgr.destroyTray(); } catch (e) { /* ignore */ }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (!win && gotSingleLock) createWindow();
});
