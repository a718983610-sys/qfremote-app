'use strict';
/*
 * 入口基址。仓内这份文件是普通发行包身份。
 * PACKAGE_KIND 在仓内必须写成 'production'。隔离包不看环境变量猜身份。
 * scripts/stage-package-kind.js 只在 staging 副本里把该常量改成 'isolation'，
 * 不改仓内文件，也不把隔离常量打进普通包。
 * 隔离身份下配置缺失、为空或不合法时停止启动，不回落正式站。
 * 获准来源按完整 HTTPS 源比较：协议、域名、端口。只比域名不算通过。
 * 普通发行包不读 isolation-base.json，仍走 svc-urls 的原兜底。
 */
const fs = require('fs');
const path = require('path');

const PACKAGE_KIND = 'production';
const READ_FILE = 'read-file';
const PROD_CONSOLE_ORIGIN = 'https://app.qfremote.top';
const PROD_LOGIN_PROOF_URL = PROD_CONSOLE_ORIGIN + '/api/lea/v1/login-attestation';

function productionDecision() {
  return {
    ok: true,
    stop: false,
    packageKind: 'production',
    reason: '',
    fallbackToProduction: true,
    skipped: false,
    loginProofUrl: PROD_LOGIN_PROOF_URL,
    approvedNavigationOrigins: [],
    approvedServiceOrigins: []
  };
}

function stopDecision(reason) {
  return {
    ok: false,
    stop: true,
    packageKind: 'isolation',
    reason: reason,
    fallbackToProduction: false,
    skipped: false,
    consoleOrigin: '',
    serviceOrigin: '',
    consoleUrl: '',
    friendsUrl: '',
    chatUrl: '',
    sessionBaseUrl: '',
    probeUrl: '',
    productJsonUrl: '',
    forumUrl: '',
    registerUrl: '',
    adminUrl: '',
    pointsUrl: '',
    loginProofUrl: '',
    allowedHost: '',
    approvedNavigationOrigins: [],
    approvedServiceOrigins: []
  };
}

function httpsOriginOf(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let u;
  try { u = new URL(value.trim()); } catch (e) { return null; }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (!u.hostname || u.hostname === '.') return null;
  const port = u.port === '' ? 443 : Number(u.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return {
    protocol: 'https:',
    hostname: u.hostname.toLowerCase(),
    port: port,
    origin: u.origin
  };
}

function originInApprovedSet(urlStr, approvedOrigins) {
  const got = httpsOriginOf(urlStr);
  if (!got) return false;
  const list = Array.isArray(approvedOrigins) ? approvedOrigins : [];
  for (const item of list) {
    const want = httpsOriginOf(item);
    if (!want) continue;
    if (got.protocol === want.protocol && got.hostname === want.hostname && got.port === want.port) return true;
  }
  return false;
}

function blank(v) {
  return v == null || (typeof v === 'string' && !v.trim());
}

function readPackagedConfig(filePath) {
  const p = filePath || path.join(__dirname, 'isolation-base.json');
  if (!fs.existsSync(p)) return { present: false };
  let text = '';
  try { text = fs.readFileSync(p, 'utf8'); } catch (e) { return { present: true, invalidJson: true }; }
  if (!String(text).trim()) return { present: true, emptyFile: true };
  try { return { present: true, value: JSON.parse(text) }; }
  catch (e) { return { present: true, invalidJson: true }; }
}

function withServiceUrls(origin, fields) {
  const o = origin.replace(/\/+$/, '');
  return Object.assign({}, fields, {
    forumUrl: o + '/forum',
    registerUrl: o + '/register',
    adminUrl: o + '/admin',
    pointsUrl: o + '/points',
    productJsonUrl: o + '/product.json'
  });
}

function judgeIsolation(value) {
  if (value === undefined) return stopDecision('missing-config');
  if (value === null || value === '') return stopDecision('empty-config');
  if (typeof value === 'string') {
    if (!value.trim()) return stopDecision('empty-config');
    return stopDecision('invalid-config');
  }
  if (typeof value !== 'object' || Array.isArray(value)) return stopDecision('invalid-config');
  const consoleRaw = value.consoleOrigin;
  const serviceRaw = value.serviceOrigin;
  const proofRaw = value.loginProofUrl;
  if (blank(consoleRaw) && blank(serviceRaw) && blank(proofRaw)) return stopDecision('empty-config');
  const consoleOrigin = httpsOriginOf(consoleRaw);
  const serviceOrigin = httpsOriginOf(serviceRaw);
  if (!consoleOrigin || !serviceOrigin) return stopDecision('invalid-config');
  if (blank(proofRaw)) return stopDecision('login-proof-unavailable');
  const proof = httpsOriginOf(proofRaw);
  if (!proof) return stopDecision('invalid-config');
  const approved = [consoleOrigin.origin, serviceOrigin.origin];
  if (!originInApprovedSet(proofRaw, approved)) return stopDecision('invalid-config');
  const c = consoleOrigin.origin;
  return withServiceUrls(serviceOrigin.origin, {
    ok: true,
    stop: false,
    packageKind: 'isolation',
    reason: '',
    fallbackToProduction: false,
    skipped: false,
    consoleOrigin: c,
    serviceOrigin: serviceOrigin.origin,
    consoleUrl: c + '/',
    friendsUrl: c + '/friends',
    chatUrl: c + '/chat',
    sessionBaseUrl: c + '/console-engine/',
    probeUrl: c + '/release.json',
    loginProofUrl: String(proofRaw).trim(),
    allowedHost: consoleOrigin.hostname,
    approvedNavigationOrigins: approved,
    approvedServiceOrigins: approved
  });
}

function evaluateStartup(config, opts) {
  const o = opts || {};
  const kind = o.packageKind || PACKAGE_KIND;
  if (kind !== 'isolation') return productionDecision();
  if (config === READ_FILE || o.fromFile === true) {
    const read = readPackagedConfig(o.configPath);
    if (!read.present) return stopDecision('missing-config');
    if (read.emptyFile) return stopDecision('empty-config');
    if (read.invalidJson) return stopDecision('invalid-config');
    return judgeIsolation(read.value);
  }
  return judgeIsolation(config);
}

function approveNavigation(urlStr, boot) {
  if (!boot || boot.packageKind !== 'isolation' || boot.stop || !boot.ok) return false;
  return originInApprovedSet(urlStr, boot.approvedNavigationOrigins);
}

function approveServiceRequest(urlStr, boot) {
  if (!boot || boot.packageKind !== 'isolation' || boot.stop || !boot.ok) return false;
  return originInApprovedSet(urlStr, boot.approvedServiceOrigins);
}

function loginProofTarget(boot) {
  if (!boot || boot.packageKind !== 'isolation') {
    return { ok: true, url: PROD_LOGIN_PROOF_URL, reason: '', fallbackToProduction: true, skipped: false };
  }
  if (boot.stop || !boot.ok || !boot.loginProofUrl) {
    return {
      ok: false,
      url: '',
      reason: 'login-proof-unavailable',
      fallbackToProduction: false,
      skipped: false
    };
  }
  if (!approveServiceRequest(boot.loginProofUrl, boot)) {
    return { ok: false, url: '', reason: 'login-proof-unavailable', fallbackToProduction: false, skipped: false };
  }
  return { ok: true, url: boot.loginProofUrl, reason: '', fallbackToProduction: false, skipped: false };
}

function bindLoginProof(payload, proof, boot) {
  const obj = payload && typeof payload === 'object' ? payload : {};
  if (!boot || boot.packageKind !== 'isolation') {
    if (proof) obj.login_proof = proof;
    return { ok: true, reason: '', fallbackToProduction: true, skipped: false, payload: obj };
  }
  const target = loginProofTarget(boot);
  if (!target.ok || !proof) {
    return { ok: false, reason: 'login-proof-unavailable', fallbackToProduction: false, skipped: false, payload: obj };
  }
  obj.login_proof = proof;
  return { ok: true, reason: '', fallbackToProduction: false, skipped: false, payload: obj };
}

module.exports = {
  PACKAGE_KIND,
  READ_FILE,
  PROD_CONSOLE_ORIGIN,
  PROD_LOGIN_PROOF_URL,
  httpsOriginOf,
  originInApprovedSet,
  readPackagedConfig,
  evaluateStartup,
  approveNavigation,
  approveServiceRequest,
  loginProofTarget,
  bindLoginProof
};
