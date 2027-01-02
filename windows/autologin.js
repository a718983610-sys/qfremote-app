'use strict';
/*
 * Windows 控制台登录与会话恢复。
 * 现行网页接管 /qf-login、记住账号和设备时长。主进程启动时只查
 * /license/api/me，通用 HTML、离线页和重定向均不能证明登录成功。
 * 旧模板的密码处理只在明确识别旧表单后启用，不能介入注册或二次验证。
 * 手动退出本机立即生效，账号代数变化后废弃旧请求的回包。
 */
const http = require('http');
const https = require('https');
const clientVersion = require('./client-version');

// 页面 sessionStorage 键（注入与检测共用，改名要两处一起改——都在本文件；
// qfShellFreshLogin 另由 webapp doLogin 成功时写，见 server/webapp/app.js）
const PENDING_KEY = 'qfShellPendingLogin';
const LOGOUT_KEY = 'qfShellManualLogout';
const CLEARED_KEY = 'qfShellFieldsCleared';
const FRESH_KEY = 'qfShellFreshLogin';
// ---------- 控制台固定源的证书校验 ----------
// 2.4.2 起控制台固定源迁至正式域名 app.qfremote.top（公共 CA 签发）：
// 静默登录与探活一律走系统默认证书校验，不再内置任何信任锚。历史上为
// 直连自签源（旧 IP:8443）内置的 MeshCentral 根证书信任锚已随该源退役
// 删除——继续保留会把域名请求误钉到错误 CA 上、握手必失败。
// args.caCert 仅供测试注入：须显式环境开关 QFREMOTE_TEST_CA=1 才生效，
// 生产进程从不开此开关、从不传参。
const CONSOLE_HOST = 'app.qfremote.top';
function applyConsoleTls(opts, u, a) {
  if (u.protocol !== 'https:') return;
  const ca = (a && a.caCert && process.env.QFREMOTE_TEST_CA === '1') ? a.caCert : null;
  if (ca) opts.ca = ca;
}



// ---------- 纯逻辑：地址与文案判定 ----------

function isLogoutUrl(raw) {
  try {
    const p = new URL(raw).pathname;
    return p === '/logout' || p.startsWith('/logout/');
  } catch (e) { return false; }
}

const FAILURE_PATTERNS = ['登录失败', '账号已被锁定', '已被锁定', '暂时限制', '安全验证未通过'];
function isLoginFailureText(text) {
  const t = String(text || '');
  return FAILURE_PATTERNS.some(p => t.includes(p));
}

// ---------- 纯逻辑：自动登录策略（防死循环、防反复试密码） ----------

function createAutoLoginPolicy(opts) {
  const maxAttempts = (opts && typeof opts.maxAttempts === 'number') ? opts.maxAttempts : 2;
  let attempts = 0;
  let stopped = null; // 'login-failed' 等停手机器原因，成功一次才解除
  return {
    decide(input) {
      const i = input || {};
      if (i.pageState !== 'login') return { action: 'none', reason: 'not-login-page' };
      if (i.manualLogout) return { action: 'none', reason: 'manual-logout' };
      if (i.failedBanner) { stopped = 'login-failed'; return { action: 'none', reason: 'login-failed' }; }
      if (stopped) return { action: 'none', reason: stopped };
      if (!i.hasCreds) return { action: 'none', reason: 'no-creds' };
      if (attempts >= maxAttempts) return { action: 'none', reason: 'attempts-exhausted' };
      return { action: 'silent-login' };
    },
    noteAttempt() { attempts++; },
    noteFailure() { stopped = 'login-failed'; },
    noteSuccess() { attempts = 0; stopped = null; },
    state() { return { attempts, stopped, maxAttempts }; }
  };
}

// ---------- 纯逻辑：登录提交收割决策 ----------
// pending 是注入脚本在提交瞬间暂存的 {src:'shell', u, p, rp, rd, auto}；
// 只有登录成功（已进控制台）才收割：勾了「记住账号密码」才存保险箱，
// 没勾视为明确关闭记住——清掉旧凭据；失败一律丢弃、什么都不动。
function planHarvest(pending, outcome) {
  const none = { save: null, clearVault: false, rememberDevice: null, clearManualLogout: false };
  if (!pending || pending.src !== 'shell') return none;
  if (outcome !== 'success') return none;
  return {
    save: (pending.rp && pending.u && pending.p) ? { username: pending.u, password: pending.p } : null,
    clearVault: !pending.rp,
    rememberDevice: !!pending.rd,
    clearManualLogout: true
  };
}

// ---------- cookie 处理（会话分区是唯一事实来源，不许回退） ----------

// 解析一条 Set-Cookie 为 Electron cookies.set 的入参（host-only 不写 domain）
function parseSetCookie(raw, requestUrl) {
  if (typeof raw !== 'string' || !raw) return null;
  const parts = raw.split(';');
  const first = parts.shift();
  const eq = first.indexOf('=');
  if (eq <= 0) return null;
  const out = {
    url: requestUrl,
    name: first.slice(0, eq).trim(),
    value: first.slice(eq + 1).trim()
  };
  let expiresAt = null;
  let maxAge = null;
  for (const attr of parts) {
    const aeq = attr.indexOf('=');
    const k = (aeq >= 0 ? attr.slice(0, aeq) : attr).trim().toLowerCase();
    const v = aeq >= 0 ? attr.slice(aeq + 1).trim() : '';
    if (k === 'expires') { const t = Date.parse(v); if (!Number.isNaN(t)) expiresAt = Math.floor(t / 1000); }
    else if (k === 'max-age') { const n = parseInt(v, 10); if (!Number.isNaN(n)) maxAge = n; }
    else if (k === 'path' && v) out.path = v;
    else if (k === 'domain' && v) out.domain = v.replace(/^\./, '');
    else if (k === 'secure') out.secure = true;
    else if (k === 'httponly') out.httpOnly = true;
  }
  if (maxAge !== null) out.expirationDate = Math.floor(Date.now() / 1000) + maxAge;
  else if (expiresAt !== null) out.expirationDate = expiresAt;
  return out;
}

async function applySetCookies(ses, rawList, requestUrl, current = () => true) {
  if (!ses || !ses.cookies || !Array.isArray(rawList)) return 0;
  let n = 0;
  for (const raw of rawList) {
    if (!current()) break;
    const detail = parseSetCookie(raw, requestUrl);
    if (!detail) continue;
    try { await ses.cookies.set(detail); n++; } catch (e) { /* 单条失败不影响其余 */ }
  }
  return n;
}

// 清掉某主机名下的全部 cookie（手动退出用：xid/xid.sig/qfrem 一个不留）
async function clearConsoleSession(ses, originUrl, {cookies, current = () => true, serviceUrls = []} = {}) {
  if (!ses || !ses.cookies) return 0;
  const host = new URL(originUrl).hostname;
  const hosts = new Set([host]);
  for (const url of serviceUrls) {
    if (url) { try { hosts.add(new URL(url).hostname); } catch (_) { /* unavailable service */ } }
  }
  const all = cookies || await ses.cookies.get({});
  let removed = 0;
  for (const c of all) {
    if (!current()) break;
    const d = String(c.domain || '').replace(/^\./, '');
    // End the app's transplanted/social sessions locally even when the network is down.
    if (d !== host && !['xid','xid.sig','qfrem','qfr_ext','qfr_frm','qfr_frd'].includes(c.name)) continue;
    const target = [...hosts].find(h => h === d || (!c.hostOnly && d && h.endsWith('.' + d)));
    if (!target) continue;
    try {
      await ses.cookies.remove('https://' + target + (c.path || '/'), c.name);
      removed++;
    } catch (e) { /* ignore */ }
  }
  return removed;
}

// ---------- 静默登录（主进程直提，与登录页原生提交同字段） ----------
// baseUrl 为控制台根地址（https://app.qfremote.top/）；初步成功判据只有一个：
// 回程下发非空 xid 会话 cookie（响应形状不作数，最终由页面状态裁定）。
// 失败/异常都回 {ok:false}，不抛。
function httpSilentLogin(args) {
  const a = args || {};
  const timeoutMs = a.timeoutMs || 8000;
  return new Promise((resolve) => {
    let u;
    try { u = new URL(a.baseUrl); } catch (e) { resolve({ ok: false, status: 0, setCookies: [], error: '地址不对' }); return; }

    const body = new URLSearchParams({
      action: 'login',
      ...(a.rememberDevice === true ? {qfrememberdevice:'on'} : {}),
      username: String(a.username || ''),
      password: String(a.password || ''),
      urlargs: ''
    }).toString();

    const lib = u.protocol === 'https:' ? https : http;
    let opts;
    try {
      opts = {
        method: 'POST',
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        // 保留 query，避免 CONSOLE_URL 带路由参数时打错路径
        path: (u.pathname || '/') + (u.search || ''),
        headers: clientVersion.withClientVersion({
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body)
        }, a.clientVersion),
        timeout: timeoutMs
      };
    } catch (e) {
      resolve({ ok: false, status: 0, setCookies: [], error: (e && e.message) || '请求构造失败' });
      return;
    }
    applyConsoleTls(opts, u, a);

    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };

    try {
      opts.signal = AbortSignal.timeout(timeoutMs);
      const req = lib.request(opts, (res) => {
        const rawSetCookies = res.headers['set-cookie'];
        const setCookies = Array.isArray(rawSetCookies)
          ? rawSetCookies
          : (rawSetCookies ? [rawSetCookies] : []);
        const status = res.statusCode || 0;
        const location = res.headers.location || null;
        const chunks = [];
        let size = 0;

        res.on('data', (c) => {
          size += c.length;
          if (size < 2 * 1024 * 1024) chunks.push(c);
        });

        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          // 只有下发非空 xid 才算“凭据被接受”。302/200 的页面形状不再作数。
          const hasXid = setCookies.some((sc) => {
            const m = /^\s*xid=([^;]*)/.exec(String(sc));
            return !!(m && m[1]);
          });
          const loginResult = String(res.headers['x-qf-login-result'] || '').toLowerCase();
          const blocked = ['banned','locked','frozen','denied','mfa'].includes(loginResult);
          const ok = !blocked && hasXid && status >= 200 && status < 400;
          finish({
            ok,
            status,
            setCookies,
            location,
            isLoginPage: text.includes('loginpanelform'),
            error: ok ? null : (hasXid ? '登录响应异常' : '登录未成功')
          });
        });

        res.on('error', () => finish({ ok: false, status: status || 0, setCookies, error: '无法连接服务器' }));
      });

      req.on('timeout', () => req.destroy(new Error('连接超时')));
      req.on('error', (e) => finish({ ok: false, status: 0, setCookies: [], error: (e && e.message) || '无法连接服务器' }));
      req.write(body);
      req.end();
    } catch (e) {
      finish({ ok: false, status: 0, setCookies: [], error: e.message });
    }
  });
}
// The SPA shell, including the anonymous login page, is always HTTP 200.
// Only the account endpoint can confirm a live session. Do not follow a
// redirect with cookies or turn a transport error into another password POST.
function httpProbeSession(args = {}) {
  const timeoutMs = args.timeoutMs || 6000;
  return new Promise((resolve) => {
    let settled = false;
    function finish(state = 'unknown', status = 0) {
      if (settled) return;
      settled = true;
      resolve({ alive: state === 'active', state, status });
    }
    try {
      const u = new URL('/license/api/me', args.baseUrl);
      const lib = u.protocol === 'https:' ? https : http;
      const headers = clientVersion.clientVersionHeaders(args.clientVersion);
      headers.Accept = 'application/json';
      if (args.cookieHeader) headers.Cookie = args.cookieHeader;
      const opts = { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) };
      applyConsoleTls(opts, u, args);
      const req = lib.request(u, opts, (res) => {
        const status = res.statusCode || 0;
        res.on('error', () => finish('unknown', status));
        if (status !== 200 || res.headers.location) {
          finish(status === 401 ? 'expired' : status === 403 ? 'denied' : 'unknown', status);
          res.destroy();
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > 256 * 1024) { finish('unknown', status); res.destroy(); return; }
          chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            const me = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (me?.forceLogout || me?.activeBan) return finish('denied', status);
            const name = me?.username || me?.user;
            if (me?.ok === true && typeof name === 'string' && name.trim()) return finish('active', status);
          } catch (_) { /* Startup, offline and gateway HTML are never account evidence. */ }
          finish('unknown', status);
        });
      });
      req.on('error', () => finish());
      req.end();
    } catch (_) { finish(); }
  });
}
// 登录页注入：补勾选、回填、暂存提交、清框与退出信号。opts={username,password,rememberPassword,rememberDevice}
// Shared by the detector and the injector. The current web app handles the
// actual submission, its username-only preference and its own MFA screens.
function currentConsolePage() {
  function byId(id) { return document.getElementById(id); }
  function shown(el) {
    if (!el || el.hidden) return false;
    var style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }
  var root = byId('authRoot'), shell = byId('shellRoot');
  if (!root && !shell) return null;
  var state = { template: 'spa', state: 'other', pending: null };
  try {
    var prefs = JSON.parse(localStorage.getItem('qf-console-login-prefs'));
    if (prefs && typeof prefs.rem === 'boolean') state.rememberDevice = prefs.rem;
  } catch (_) {}
  if (shown(byId('tokenpanel')) || shown(byId('waitpushpanel'))) {
    state.state = 'token';
    return state;
  }
  if (shown(root)) {
    var form = byId('loginForm');
    if (!shown(form) || !root.contains(form)) return state;
    var user = byId('li-user'), pass = byId('li-pass');
    if (!shown(user) || !shown(pass) || !form.contains(user) || !form.contains(pass)) return state;
    state.state = 'login';
    state.rememberDevice = !!(byId('li-rem') && byId('li-rem').checked);
    state.rememberAccount = !!(byId('li-save') && byId('li-save').checked);
    var error = byId('li-err');
    if (shown(error) && (error.textContent || '').trim()) {
      state.failedBanner = true;
      state.failureText = error.textContent.trim().slice(0,120);
    }
    return state;
  }
  if (shown(shell)) {
    try {
      if (typeof S !== 'undefined' && S) {
        if (S.auth && S.auth !== 'in') return state;
        if (typeof S.user === 'string') state.username = S.user.trim();
      }
    } catch (_) {}
    if (!state.username) {
      var small = document.querySelector('.sideidtx small');
      if (small && small.textContent) state.username = small.textContent.trim();
    }
    // A leftover username input can belong to a different account.
    if (state.username) state.state = 'console';
  }
  return state;
}

function pageInject(opts, inspect = currentConsolePage) {
  var spa = inspect();
  if (spa) {
    try { sessionStorage.removeItem('qfShellPendingLogin'); } catch (_) {}
    return Object.assign({ ok: spa.state === 'login' }, spa);
  }
  var PENDING = 'qfShellPendingLogin';
  var CLEARED = 'qfShellFieldsCleared';
  function vis(el) {
    if (!el) return false;
    var s = window.getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden';
  }
  var u = document.getElementById('username');
  var p = document.getElementById('password');
  var form = document.getElementById('loginpanelform');
  if (!u || !p || !form) return { ok: false, reason: 'no-login-form' };
  var devBox = document.getElementById('qfRememberDevice');

  // 1) 补「记住账号密码」勾选：与「记住此设备」并列、互相独立
  var pwBox = document.getElementById('qfRememberPassword');
  if (!pwBox) {
    var row = null;
    if (devBox) { var n = devBox; while (n && n.tagName !== 'TR') n = n.parentElement; row = n; }
    if (!row) { var n2 = p; while (n2 && n2.tagName !== 'TR') n2 = n2.parentElement; row = n2; }
    if (row && row.parentNode) {
      var tr = document.createElement('tr');
      tr.id = 'qfRememberPasswordRow';
      var td = document.createElement('td');
      var label = document.createElement('label');
      label.style.cssText = 'box-sizing:border-box;width:280px;display:block;text-align:left;font-size:13px;padding:6px 2px 0 2px;cursor:pointer';
      var input = document.createElement('input');
      input.id = 'qfRememberPassword';
      input.name = 'qfrememberpassword';
      input.type = 'checkbox';
      input.style.cssText = 'vertical-align:-2px;margin-right:6px';
      label.appendChild(input);
      label.appendChild(document.createTextNode('记住账号密码'));
      td.appendChild(label);
      tr.appendChild(td);
      row.parentNode.insertBefore(tr, row.nextSibling);
      pwBox = input;
    }
  }
  if (pwBox && opts.rememberPassword) pwBox.checked = true;
  if (devBox && opts.rememberDevice) devBox.checked = true;

  // 2) 回填（只在有已存凭据时；派发事件让页面自带的校验跟上）
  // 回填基线挂 window 上：同页重复注入时以最新一次为准，清框检测读它
  var filledU = '', filledP = '';
  if (opts.username && opts.password && !u.value && !p.value) {
    window.__qfShellFilling = true;
    u.value = opts.username;
    p.value = opts.password;
    filledU = opts.username; filledP = opts.password;
    window.__qfShellFilled = { u: filledU, p: filledP };
    ['input', 'change'].forEach(function (t) {
      u.dispatchEvent(new Event(t, { bubbles: true }));
      p.dispatchEvent(new Event(t, { bubbles: true }));
    });
    window.__qfShellFilling = false;
  }

  // 2.5) 登录页许可入口（2.3.1 阶段 E，16:37 定版）：登录/注册区最后一行
  // 「购买密钥」黑底白字、其下「查询密钥」白色下划线文字链（黑白化 v2：定夺 §3.3 下划线区分；深蓝渐变登录页上的白字，白 on #0D2F66 ≈ 13.0:1）。服务端登录页
  // 模板已有同 id 的两行（qfBuyKeyRow/qfQueryKeyRow）时不重复注入——其
  // 相对 href（/purchase、/license/status）落在直连控制台源上不可用，
  // 由主进程 will-navigate 拦截改走扩展源壳内打开（与安卓登录桥接管
  // 点击同口径，不改样式不改位置）；页面没有这两行时才补注入同位同式
  // 的两行，href 同为上述路径、同样走主进程拦截。
  if (!document.getElementById('qfBuyKeyRow') && !document.getElementById('qfQueryKeyRow') &&
      !document.getElementById('qfLicenseRows')) {
    var panel = document.getElementById('loginpanel');
    if (panel) {
      var lbox = document.createElement('div');
      lbox.id = 'qfLicenseRows';
      lbox.style.cssText = 'box-sizing:border-box;width:280px;margin:14px auto 2px auto';
      // 六项遗留②：购买密钥行视觉 36px，::after 透明区把触控补到 44px
      if (!document.getElementById('qfLicenseRowsStyle')) {
        var qfLicStyle = document.createElement('style');
        qfLicStyle.id = 'qfLicenseRowsStyle';
        qfLicStyle.textContent = '#qfBuyKeyRowShell::after{content:"";position:absolute;top:-4px;bottom:-4px;left:0;right:0;}';
        document.head.appendChild(qfLicStyle);
      }
      var buyA = document.createElement('a');
      buyA.id = 'qfBuyKeyRowShell';
      buyA.href = '/purchase';
      buyA.textContent = '购买密钥';
      buyA.style.cssText = 'display:block;text-align:center;background:#000000;color:#FFFFFF;border:0;border-radius:8px;padding:8px 0;font-size:14px;text-decoration:none;cursor:pointer;position:relative';
      var queryA = document.createElement('a');
      queryA.id = 'qfQueryKeyRowShell';
      queryA.href = '/license/status';
      queryA.textContent = '查询密钥';
      queryA.style.cssText = 'display:block;text-align:center;color:#fff;font-size:14px;padding:10px 0 2px 0;text-decoration:underline;text-decoration-color:#52525B;background:none;border:0;cursor:pointer';
      var rebindA = document.createElement('a');
      rebindA.id = 'qfRebindRowShell';
      rebindA.href = '/license/rebind';
      rebindA.textContent = '申诉换绑设备';
      rebindA.style.cssText = 'display:block;text-align:center;color:#fff;font-size:14px;padding:4px 0 2px 0;text-decoration:underline;text-decoration-color:#52525B;background:none;border:0;cursor:pointer';
      lbox.appendChild(buyA);
      lbox.appendChild(queryA);
      lbox.appendChild(rebindA);
      panel.appendChild(lbox);
    }
  }
  // 服务端模板已有「申诉换绑设备」行（qfRebindRow）时：其 href 是临时通道
  // 绝对地址，壳内点击改走控制台源相对路径，由主进程 will-navigate 拦截
  // 改开扩展源换绑页并自动带入本机设备码（§11.9 须由新设备本人提交）。
  var srvRebind = document.getElementById('qfRebindRow');
  if (srvRebind && !srvRebind.dataset.qfWired) {
    srvRebind.dataset.qfWired = '1';
    var rbLink = srvRebind.querySelector('a') || srvRebind;
    rbLink.addEventListener('click', function (e) {
      e.preventDefault();
      window.location.href = '/license/rebind';
    });
  }

  // 3) 钩子只装一次
  if (!window.__qfShellHooks) {
    window.__qfShellHooks = true;
    var stash = function () {
      var uu = document.getElementById('username');
      var pp = document.getElementById('password');
      var rp = document.getElementById('qfRememberPassword');
      var rd = document.getElementById('qfRememberDevice');
      try {
        if (uu && pp && uu.value && pp.value) {
          sessionStorage.setItem(PENDING, JSON.stringify({
            src: 'shell', u: uu.value, p: pp.value,
            rp: !!(rp && rp.checked), rd: !!(rd && rd.checked),
            auto: false, ts: Date.now()
          }));
        } else {
          sessionStorage.removeItem(PENDING);
        }
      } catch (e) { /* ignore */ }
    };
    document.addEventListener('click', function (e) {
      if (e.target && e.target.id === 'loginButton') stash();
    }, true);
    form.addEventListener('submit', stash);
    // 用户亲手清空已回填的输入框 -> 清除信号（主进程据此清保险箱）
    var onInput = function (e) {
      if (window.__qfShellFilling) return;
      try {
        var base = window.__qfShellFilled || { u: '', p: '' };
        var uu = document.getElementById('username');
        var pp = document.getElementById('password');
        if ((base.u && uu && uu.value === '') || (base.p && pp && pp.value === '')) {
          sessionStorage.setItem(CLEARED, '1');
        }
      } catch (err) { /* ignore */ }
    };
    u.addEventListener('input', onInput);
    p.addEventListener('input', onInput);
  }
  return { ok: true, pwBox: !!pwBox, filled: !!filledP, loginVisible: vis(document.getElementById('loginpanel')) };
}

// 控制台页守卫：盯手动退出点击，留下标记（退出后跳登录页，主进程在那边读到）
function pageGuard() {
  if (window.__qfShellGuard) return { ok: true, already: true };
  window.__qfShellGuard = true;
  document.addEventListener('click', function (e) {
    var n = e.target;
    var hops = 0;
    while (n && hops < 6) {
      var href = (n.getAttribute && n.getAttribute('href')) || '';
      var id = n.id || '';
      var text = (n.textContent || '').trim();
      if (href.indexOf('logout') >= 0 || id === 'logoutMenuOption' ||
          ((id === 'logoutControl' || (n.closest && n.closest('#logoutControl'))) && (text.indexOf('退出') >= 0 || /logout/i.test(text)))) {
        try { sessionStorage.setItem('qfShellManualLogout', '1'); } catch (err) { /* ignore */ }
        return;
      }
      n = n.parentElement;
      hops++;
    }
  }, true);
  return { ok: true };
}

// 页面状态检测：主进程每次加载完都跑一遍，据此走收割/恢复/注入
function pageDetect(inspect = currentConsolePage) {
  function vis(el) {
    if (!el) return false;
    var s = window.getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  }
  var out = { state: 'other', failedBanner: false, failureText: '', manualLogout: false, fieldsCleared: false, pending: null, username: '', freshLogin: false };
  try { out.manualLogout = sessionStorage.getItem('qfShellManualLogout') === '1'; } catch (e) { /* ignore */ }
  try { out.fieldsCleared = sessionStorage.getItem('qfShellFieldsCleared') === '1'; } catch (e) { /* ignore */ }
  // P1（2026-11-11）：freshLogin 由 webapp doLogin 成功时写（仅凭据提交的
  // 新登录；checkSession 冷启恢复不写），供主进程识别一次真实新登录。
  try { out.freshLogin = sessionStorage.getItem('qfShellFreshLogin') === '1'; } catch (e) { /* ignore */ }
  try {
    var raw = sessionStorage.getItem('qfShellPendingLogin');
    if (raw) out.pending = JSON.parse(raw);
  } catch (e) { /* ignore */ }
  var spa = inspect();
  if (spa) {
    try { sessionStorage.removeItem('qfShellPendingLogin'); } catch (_) {}
    return Object.assign(out, spa);
  }
  var form = document.getElementById('loginpanelform');
  if (form) {
    out.template = 'legacy';
    var tokenPanel = document.getElementById('tokenpanel');
    var waitPanel = document.getElementById('waitpushpanel');
    if ((tokenPanel && vis(tokenPanel)) || (waitPanel && vis(waitPanel))) { out.state = 'token'; return out; }
    out.state = 'login';
    var msg = document.getElementById('message1');
    var text = msg ? (msg.textContent || '') : '';
    var pats = ['登录失败', '账号已被锁定', '已被锁定', '暂时限制', '安全验证未通过'];
    for (var i = 0; i < pats.length; i++) {
      if (text.indexOf(pats[i]) >= 0) { out.failedBanner = true; out.failureText = text.trim().slice(0, 120); break; }
    }
    return out;
  }
  if (document.getElementById('logoutControl') || document.getElementById('masthead') ||
      document.getElementById('topMenu') || document.getElementById('page_leftbar')) {
    out.state = 'console';
    return out;
  }
  return out;
}

function buildInjectScript(opts) {
  const o = {
    username: (opts && opts.username) || null,
    password: (opts && opts.password) || null,
    rememberPassword: !!(opts && opts.rememberPassword),
    rememberDevice: !!(opts && opts.rememberDevice)
  };
  return '(' + pageInject.toString() + ')(' + JSON.stringify(o) + ',' + currentConsolePage.toString() + ')';
}

const DETECT_JS = '(' + pageDetect.toString() + ')(' + currentConsolePage.toString() + ')';
const GUARD_JS = '(' + pageGuard.toString() + ')()';
const CLEAR_PAGE_STATE_JS = '(function(){try{sessionStorage.removeItem(' +
  JSON.stringify(PENDING_KEY) + ');sessionStorage.removeItem(' + JSON.stringify(LOGOUT_KEY) +
  ');sessionStorage.removeItem(' + JSON.stringify(CLEARED_KEY) +
  ');sessionStorage.removeItem(' + JSON.stringify(FRESH_KEY) + ');}catch(e){}return true;})()';

// ---------- 聊天静默解锁（2.3.0 H 线） ----------
// 聊天页经控制台单点登录拿到令牌后，聊天记录还锁在「用登录密码包装的
// 钥匙」里。站长口径：勾过「记住账号密码」→ 用保险箱里的登录密码静默
// 解开，不许再弹框要密码；没勾 → 页面已无解锁框，解不开即停手，页面
// 显示不可用提示。这里只做决策与注入脚本，真正的解开动作在聊天
// 页的 window.qfShellUnlock（chat-client.js）里完成。
function planChatUnlock(input) {
  const i = input || {};
  if (!i.hasCreds) return { action: 'none', reason: 'no-creds' };
  if (i.manualLogout) return { action: 'none', reason: 'manual-logout' };
  if (!i.hasToken) return { action: 'none', reason: 'no-chat-session' };
  if (i.unlocked) return { action: 'none', reason: 'already-unlocked' };
  if (!i.locked) return { action: 'none', reason: 'not-locked' };
  return { action: 'silent-unlock' };
}
// 页面脚本：调一次聊天页的 qfShellUnlock（等待与决策在主进程侧完成，
// 见 main.js 的 maybeChatUnlock＋planChatUnlock）。同页只试一次，解不开
// 不重试（防拿旧密码反复撞钥匙）。
function pageChatUnlock(password) {
  if (window.__qfShellUnlockTried) return 'already';
  window.__qfShellUnlockTried = true;
  if (typeof window.qfShellUnlock !== 'function') return 'no-hook';
  window.qfShellUnlock(password);
  return 'called';
}
function buildChatUnlockScript(password) {
  return '(' + pageChatUnlock.toString() + ')(' + JSON.stringify(String(password || '')) + ')';
}

// ---------- 聊天设备静默解锁（2.3.0 L 线） ----------
// 决策：页面已登录（hasToken）、仍锁定、且服务端存有本机「壳路径」设备
// 包裹副本时，用设备密钥静默解开；页面已解锁但尚无壳路径副本时，把
// 设备密钥递入页面在后台补写一份。与密码路径互不依赖：没勾记住账号
// 密码（无 creds）时本路径照常工作，这正是本线的核心场景。
function planChatDevice(input) {
  const i = input || {};
  if (i.manualLogout) return { action: 'none', reason: 'manual-logout' };
  if (!i.hasToken) return { action: 'none', reason: 'no-chat-session' };
  if (i.unlocked) {
    return i.hasShellDeviceCopy ? { action: 'none', reason: 'already-enrolled' } : { action: 'device-enroll' };
  }
  if (!i.locked) return { action: 'none', reason: 'not-locked' };
  if (!i.hasShellDeviceCopy) return { action: 'none', reason: 'no-device-copy' };
  return { action: 'device-unlock' };
}
// 页面脚本：每条路径在同一页面存活期内只递入一次（页面保活时不反复
// 递密钥）；解不开不重试。enroll 与 unlock 用独立标记，互不阻塞。
function pageChatDeviceUnlock(deviceKeyB64) {
  if (window.__qfShellDeviceUnlockTried) return 'already';
  window.__qfShellDeviceUnlockTried = true;
  if (typeof window.qfShellDeviceUnlock !== 'function') return 'no-hook';
  window.qfShellDeviceUnlock(deviceKeyB64);
  return 'called';
}
function pageChatDeviceEnroll(deviceKeyB64) {
  if (window.__qfShellDeviceEnrollTried) return 'already';
  window.__qfShellDeviceEnrollTried = true;
  if (typeof window.qfShellDeviceEnroll !== 'function') return 'no-hook';
  window.qfShellDeviceEnroll(deviceKeyB64);
  return 'called';
}
function buildChatDeviceUnlockScript(keyB64) {
  return '(' + pageChatDeviceUnlock.toString() + ')(' + JSON.stringify(String(keyB64 || '')) + ')';
}
function buildChatDeviceEnrollScript(keyB64) {
  return '(' + pageChatDeviceEnroll.toString() + ')(' + JSON.stringify(String(keyB64 || '')) + ')';
}

module.exports = {
  PENDING_KEY, LOGOUT_KEY, CLEARED_KEY,
  CONSOLE_HOST,
  isLogoutUrl, isLoginFailureText, FAILURE_PATTERNS,
  createAutoLoginPolicy, planHarvest, planChatUnlock,
  parseSetCookie, applySetCookies, clearConsoleSession,
  httpSilentLogin, httpProbeSession,
  buildInjectScript, buildChatUnlockScript, DETECT_JS, GUARD_JS, CLEAR_PAGE_STATE_JS,
  planChatDevice, buildChatDeviceUnlockScript, buildChatDeviceEnrollScript,
  _pageInject: pageInject, _pageDetect: pageDetect, _pageGuard: pageGuard, _pageChatUnlock: pageChatUnlock,
  _pageChatDeviceUnlock: pageChatDeviceUnlock, _pageChatDeviceEnroll: pageChatDeviceEnroll
};
