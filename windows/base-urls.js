'use strict';
/*
 * 发行包 / 隔离包的基址闸（Windows 壳）。
 *
 * 仓内默认是普通发行包（PACKAGE_KIND = 'release'）：
 *   获准来源仍是正式站 https://app.qfremote.top（默认 443）。
 *   缺隔离配置不挡启动，服务地址仍按 svc-urls 的原兜底。
 *
 * 隔离包必须把 PACKAGE_KIND 改成 'isolation'（与 build-flavor 一样，
 * 只在隔离构建的副本里改，不把仓内默认改成隔离）。隔离包：
 *   配置缺失、文件为空、或来源不合法 → 停止启动；
 *   绝不把正式站写进获准来源，也不在失败时改走正式站。
 *
 * 获准来源是完整 HTTPS origin：协议 + 主机 + 端口。
 * https://host:443 与 https://host 是同一个来源；
 * 换端口、换协议、带用户信息，都是另一个来源。
 */
const fs = require('fs');
const path = require('path');

const PACKAGE_KIND = 'release';
const PRODUCTION_ORIGIN = 'https://app.qfremote.top';
const PRODUCTION_HOST = 'app.qfremote.top';
const ISOLATION_CONFIG_NAME = 'isolation-base.json';

function hostnameOf(value) {
  try { return new URL(value).hostname.toLowerCase().replace(/\.$/, ''); }
  catch (e) { return ''; }
}

function isProductionHost(hostname) {
  return String(hostname || '').toLowerCase().replace(/\.$/, '') === PRODUCTION_HOST;
}

/** https URL → 规范 origin；非 https、带用户信息、解析失败返回空串。 */
function httpsOrigin(value) {
  if (typeof value !== 'string' || !value) return '';
  let u;
  try { u = new URL(value); } catch (e) { return ''; }
  if (u.protocol !== 'https:') return '';
  if (u.username || u.password) return '';
  if (!u.hostname) return '';
  return u.origin;
}

function readIsolationConfig(dir) {
  const file = path.join(dir || __dirname, ISOLATION_CONFIG_NAME);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    return { invalid: true, reason: 'isolation-config-invalid' };
  }
  if (!String(text).trim()) return { empty: true };
  try { return JSON.parse(text); }
  catch (e) { return { invalid: true, reason: 'isolation-config-invalid' }; }
}

function rejectIsolation(reason) {
  return { ok: false, stop: true, kind: 'isolation', reason: reason, origins: [], loginProof: 'unavailable' };
}

function decideIsolation(config) {
  if (config == null) return rejectIsolation('isolation-config-missing');
  if (typeof config !== 'object' || Array.isArray(config)) return rejectIsolation('isolation-config-invalid');
  if (config.empty === true) return rejectIsolation('isolation-config-empty');
  if (config.invalid === true || config.unreadable === true) return rejectIsolation('isolation-config-invalid');
  if (!Object.prototype.hasOwnProperty.call(config, 'origins')) return rejectIsolation('isolation-config-empty');
  if (!Array.isArray(config.origins)) return rejectIsolation('isolation-config-invalid');
  if (config.origins.length === 0) return rejectIsolation('isolation-config-empty');
  const origins = [];
  for (const raw of config.origins) {
    if (typeof raw !== 'string') return rejectIsolation('isolation-config-invalid');
    if (!raw.trim()) continue;
    const origin = httpsOrigin(raw);
    if (!origin) return rejectIsolation('isolation-config-invalid');
    if (isProductionHost(hostnameOf(origin))) return rejectIsolation('isolation-config-invalid');
    if (origins.indexOf(origin) === -1) origins.push(origin);
  }
  if (origins.length === 0) return rejectIsolation('isolation-config-empty');
  const loginProof = config.loginProof === 'connected' ? 'connected' : 'unavailable';
  return { ok: true, stop: false, kind: 'isolation', reason: '', origins: origins, loginProof: loginProof };
}

/**
 * 启动判定。发行包忽略隔离配置。
 * 隔离包配置缺失 / 空 / 不合法时 stop=true，origins 为空。
 */
function decideStartup(input) {
  const src = input || {};
  const kind = src.kind == null ? PACKAGE_KIND : src.kind;
  if (kind === 'release') {
    return {
      ok: true,
      stop: false,
      kind: 'release',
      reason: '',
      origins: [PRODUCTION_ORIGIN],
      loginProof: 'production',
    };
  }
  if (kind !== 'isolation') {
    return { ok: false, stop: true, kind: String(kind), reason: 'package-kind-invalid', origins: [], loginProof: 'unavailable' };
  }
  return decideIsolation(src.config);
}

function navigationAllowed(raw, decision) {
  const origin = httpsOrigin(raw);
  if (!origin || !decision || decision.ok !== true || decision.stop) return false;
  return decision.origins.indexOf(origin) !== -1;
}

function serviceRequestAllowed(raw, decision) {
  const origin = httpsOrigin(raw);
  if (!origin || !decision || decision.ok !== true || decision.stop) return false;
  if (decision.kind === 'isolation') return decision.origins.indexOf(origin) !== -1;
  // 发行包：协议必须是 https，端口必须是默认 443（已折进 origin），
  // 主机仍沿用 qfremote.top 后缀白名单。非默认端口不是获准来源。
  if (decision.kind !== 'release') return false;
  let u;
  try { u = new URL(raw); } catch (e) { return false; }
  if (u.port !== '' && u.port !== '443') return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  return host === 'qfremote.top' || host.endsWith('.qfremote.top');
}

function serviceUrl(decision, pathAndQuery) {
  if (!decision || decision.ok !== true || !decision.origins.length) {
    return { ok: false, reason: decision && decision.reason ? decision.reason : 'origin-unavailable', url: '' };
  }
  const path = String(pathAndQuery || '');
  if (!path.startsWith('/')) return { ok: false, reason: 'bad-path', url: '' };
  return { ok: true, reason: '', url: decision.origins[0] + path };
}

/**
 * 登录证明端点。隔离包未接通时 available=false，url 为空，
 * 不返回正式站地址。调用方不得改走正式站，也不得在没有证明时继续登录通知。
 */
function loginProofEndpoint(decision) {
  if (!decision || decision.ok !== true) {
    return { available: false, reason: 'login-proof-unavailable', url: '' };
  }
  if (decision.kind === 'release') {
    return { available: true, reason: '', url: PRODUCTION_ORIGIN + '/api/lea/v1/login-attestation' };
  }
  if (decision.kind === 'isolation' && decision.loginProof === 'connected') {
    return { available: true, reason: '', url: decision.origins[0] + '/api/lea/v1/login-attestation' };
  }
  return { available: false, reason: 'login-proof-unavailable', url: '' };
}

/** 仅当导航目标是正式站时，改写到隔离包的第一个获准来源并保留路径。其他来源不改写。 */
function retargetFromProduction(raw, decision) {
  if (!decision || decision.kind !== 'isolation' || decision.ok !== true || !decision.origins.length) return '';
  let u;
  try { u = new URL(raw); } catch (e) { return ''; }
  if (u.protocol !== 'https:' || !isProductionHost(u.hostname)) return '';
  const dest = new URL(decision.origins[0]);
  dest.pathname = u.pathname;
  dest.search = u.search;
  dest.hash = u.hash;
  return dest.toString();
}

module.exports = {
  PACKAGE_KIND,
  PRODUCTION_ORIGIN,
  ISOLATION_CONFIG_NAME,
  httpsOrigin,
  readIsolationConfig,
  decideStartup,
  navigationAllowed,
  serviceRequestAllowed,
  serviceUrl,
  loginProofEndpoint,
  retargetFromProduction,
};
