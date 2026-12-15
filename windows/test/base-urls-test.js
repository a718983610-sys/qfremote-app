'use strict';
/*
 * 隔离入口基址离线测试。不连正式站，不启动 Electron。
 * 先复跑正式包 svc-urls 套件，再测实际调用边界：
 * 缺配置、空配置、错来源拒绝；合法隔离配置可用；正式包兜底不变。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const baseUrls = require('../base-urls');
const { createSvcUrls, FALLBACKS, isAllowedSvcHost, isAllowedSvcOrigin } = require('../svc-urls');

const OUT = process.env.QFTEST_OUT || path.join(os.tmpdir(), 'qfr-base-urls-result.json');
const result = { cases: {}, pass: false, productionSuite: null };
const ok = (name, cond, extra) => { result.cases[name] = Object.assign({ pass: !!cond }, extra || {}); };

const VALID = {
  consoleOrigin: 'https://iso.example:8443',
  serviceOrigin: 'https://iso.example:8443',
  loginProofUrl: 'https://iso.example:8443/api/lea/v1/login-attestation'
};

function noProduction(value) {
  return !JSON.stringify(value || '').includes('qfremote.top');
}

function isoEval(config, extra) {
  return baseUrls.evaluateStartup(config, Object.assign({ packageKind: 'isolation' }, extra || {}));
}

(async () => {
  try {
    const prodTest = spawnSync(process.execPath, [path.join(__dirname, 'svc-urls-test.js')], {
      encoding: 'utf8',
      timeout: 30000,
      env: Object.assign({}, process.env, { QFTEST_OUT: path.join(os.tmpdir(), 'qfr-svc-urls-rerun.json') })
    });
    let prodJson = null;
    try { prodJson = JSON.parse((prodTest.stdout || '').trim().split('\n').pop()); } catch (e) { prodJson = null; }
    const prodCount = prodJson && prodJson.cases ? Object.keys(prodJson.cases).length : 0;
    result.productionSuite = { status: prodTest.status, count: prodCount, pass: !!(prodJson && prodJson.pass) };
    ok('production_suite_rerun', prodTest.status === 0 && prodJson && prodJson.pass === true && prodCount > 0, result.productionSuite);

    const repoSrc = fs.readFileSync(path.join(__dirname, '..', 'base-urls.js'), 'utf8');
    const repoBoot = baseUrls.evaluateStartup(undefined);
    const repoRead = baseUrls.evaluateStartup(baseUrls.READ_FILE);
    ok('repo_marked_production', baseUrls.PACKAGE_KIND === 'production' && repoSrc.includes("const PACKAGE_KIND = 'production';") && !repoSrc.includes("const PACKAGE_KIND = 'isolation';"));
    ok('repo_default_does_not_boot_as_isolation', repoBoot.packageKind === 'production' && repoBoot.stop === false && repoBoot.ok === true && repoRead.packageKind === 'production' && repoRead.stop === false && repoRead.fallbackToProduction === true);

    const missing = isoEval(undefined);
    ok('missing_config_stops', missing.stop === true && missing.ok === false && missing.reason === 'missing-config' && missing.packageKind === 'isolation' && missing.fallbackToProduction === false && missing.consoleUrl === '' && noProduction(missing), missing);

    const emptyObj = isoEval({});
    const emptyStr = isoEval('');
    const emptyNull = isoEval(null);
    const blanks = isoEval({ consoleOrigin: '  ', serviceOrigin: '', loginProofUrl: '' });
    ok('empty_config_stops', emptyObj.stop && emptyObj.reason === 'empty-config' && emptyStr.reason === 'empty-config' && emptyNull.reason === 'empty-config' && blanks.reason === 'empty-config' && emptyObj.fallbackToProduction === false && noProduction(emptyObj));

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-iso-'));
    const missingFile = path.join(dir, 'nope.json');
    const emptyFile = path.join(dir, 'empty.json');
    const badFile = path.join(dir, 'bad.json');
    fs.writeFileSync(emptyFile, ' \n');
    fs.writeFileSync(badFile, '{');
    const fileMissing = isoEval(baseUrls.READ_FILE, { configPath: missingFile });
    const fileEmpty = isoEval(baseUrls.READ_FILE, { configPath: emptyFile });
    const fileBad = isoEval(baseUrls.READ_FILE, { configPath: badFile });
    ok('file_missing_empty_invalid', fileMissing.reason === 'missing-config' && fileEmpty.reason === 'empty-config' && fileBad.reason === 'invalid-config' && fileMissing.fallbackToProduction === false && fileEmpty.fallbackToProduction === false && fileBad.fallbackToProduction === false);

    const badScheme = isoEval({ consoleOrigin: 'http://iso.example:8443', serviceOrigin: 'https://iso.example:8443', loginProofUrl: 'https://iso.example:8443/api/lea/v1/login-attestation' });
    const badCred = isoEval({ consoleOrigin: 'https://user:secret@iso.example:8443', serviceOrigin: 'https://iso.example:8443', loginProofUrl: 'https://iso.example:8443/api/lea/v1/login-attestation' });
    ok('invalid_config_stops', badScheme.stop && badScheme.reason === 'invalid-config' && badCred.stop && badCred.reason === 'invalid-config' && badScheme.fallbackToProduction === false && noProduction(badScheme));

    const unwired = isoEval({ consoleOrigin: VALID.consoleOrigin, serviceOrigin: VALID.serviceOrigin });
    const proof = baseUrls.loginProofTarget(unwired);
    const bound = baseUrls.bindLoginProof({ cmd: 'session.login_changed' }, '', unwired);
    ok('login_proof_unwired', unwired.stop === true && unwired.reason === 'login-proof-unavailable' && unwired.fallbackToProduction === false && proof.ok === false && proof.url === '' && proof.reason === 'login-proof-unavailable' && proof.fallbackToProduction === false && proof.skipped === false && bound.ok === false && bound.skipped === false && !bound.payload.login_proof && noProduction(proof));

    const boot = isoEval(VALID);
    ok('valid_isolation_boot', boot.ok === true && boot.stop === false && boot.packageKind === 'isolation' && boot.fallbackToProduction === false && boot.consoleUrl === 'https://iso.example:8443/' && boot.loginProofUrl === VALID.loginProofUrl && boot.approvedNavigationOrigins.indexOf('https://iso.example:8443') >= 0);

    ok('nav_rejects_wrong_origin',
      baseUrls.approveNavigation('https://app.qfremote.top/', boot) === false &&
      baseUrls.approveNavigation('https://iso.example/', boot) === false &&
      baseUrls.approveNavigation('http://iso.example:8443/', boot) === false &&
      baseUrls.approveNavigation('https://iso.example.evil:8443/', boot) === false &&
      baseUrls.approveNavigation('https://evil.example:8443/friends', boot) === false &&
      baseUrls.approveNavigation('https://user:secret@iso.example:8443/', boot) === false);
    ok('nav_accepts_approved_origin',
      baseUrls.approveNavigation('https://iso.example:8443/', boot) === true &&
      baseUrls.approveNavigation('https://iso.example:8443/friends', boot) === true &&
      baseUrls.approveNavigation('https://ISO.EXAMPLE:8443/console-engine/', boot) === true &&
      baseUrls.approveNavigation('https://iso.example:443/', boot) === false);

    ok('service_rejects_wrong_origin',
      isAllowedSvcOrigin('https://app.qfremote.top/api/lea/v1/login-attestation', boot.approvedServiceOrigins) === false &&
      isAllowedSvcOrigin('https://iso.example:9443/api/lea/v1/login-attestation', boot.approvedServiceOrigins) === false &&
      isAllowedSvcOrigin('http://iso.example:8443/points', boot.approvedServiceOrigins) === false &&
      baseUrls.approveServiceRequest('https://iso.example/', boot) === false &&
      baseUrls.approveServiceRequest('https://not-iso.example:8443/points', boot) === false);
    ok('service_accepts_approved_origin',
      isAllowedSvcOrigin(VALID.loginProofUrl, boot.approvedServiceOrigins) === true &&
      baseUrls.approveServiceRequest('https://iso.example:8443/points/api/me', boot) === true &&
      baseUrls.approveServiceRequest('https://iso.example:8443/product.json', boot) === true);

    const liveProof = baseUrls.loginProofTarget(boot);
    const liveBind = baseUrls.bindLoginProof({ cmd: 'session.login_changed' }, 'proof-token', boot);
    const skipBind = baseUrls.bindLoginProof({ cmd: 'session.login_changed' }, '', boot);
    ok('login_proof_connected', liveProof.ok === true && liveProof.url === VALID.loginProofUrl && liveProof.fallbackToProduction === false && liveBind.ok === true && liveBind.payload.login_proof === 'proof-token' && skipBind.ok === false && skipBind.reason === 'login-proof-unavailable' && skipBind.skipped === false && !skipBind.payload.login_proof);

    const stopped = createSvcUrls({
      isolation: missing,
      fetchJson: async () => ({ web: { forumUrl: 'https://app.qfremote.top/forum' } }),
      loadCache: () => ({ forumUrl: 'https://app.qfremote.top/forum', pointsUrl: 'https://app.qfremote.top/points', registerUrl: 'https://app.qfremote.top/register', friendsUrl: 'https://app.qfremote.top/friends', adminUrl: 'https://app.qfremote.top/admin' }),
      saveCache: () => {}
    });
    const stoppedRefresh = await stopped.refresh();
    ok('stopped_service_no_production', stoppedRefresh.ok === false && stoppedRefresh.fallbackToProduction === false && stoppedRefresh.stopped === true && noProduction(stopped.all()) && stopped.get('forumUrl') === '');

    let saved = null;
    const isoSvc = createSvcUrls({
      isolation: boot,
      fetchJson: async () => { throw new Error('隔离后端不可达'); },
      loadCache: () => ({ forumUrl: 'https://app.qfremote.top/forum', pointsUrl: 'https://iso.example:8443/points' }),
      saveCache: (obj) => { saved = obj; }
    });
    const isoRefresh = await isoSvc.refresh();
    ok('valid_service_keeps_isolation', isoRefresh.ok === false && isoRefresh.fallbackToProduction === false && isoSvc.get('forumUrl') === 'https://iso.example:8443/forum' && isoSvc.get('pointsUrl') === 'https://iso.example:8443/points' && noProduction(isoSvc.all()) && isoSvc.pointsApi('me') === 'https://iso.example:8443/points/api/me');

    const isoFresh = createSvcUrls({
      isolation: boot,
      fetchJson: async () => ({ web: { forumUrl: 'https://evil.example/forum', pointsUrl: 'https://iso.example:8443/points/', adminUrl: 'http://iso.example:8443/admin' } }),
      loadCache: () => null,
      saveCache: (obj) => { saved = obj; }
    });
    await isoFresh.refresh();
    ok('valid_service_drops_wrong_origin', isoFresh.get('forumUrl') === 'https://iso.example:8443/forum' && isoFresh.get('pointsUrl') === 'https://iso.example:8443/points' && isoFresh.get('adminUrl') === 'https://iso.example:8443/admin' && saved && saved.pointsUrl === 'https://iso.example:8443/points' && saved.forumUrl === 'https://iso.example:8443/forum' && !JSON.stringify(saved).includes('evil.example') && !JSON.stringify(saved).includes('http://'));

    const prodBoot = baseUrls.evaluateStartup(undefined, { packageKind: 'production' });
    const prodEmpty = baseUrls.evaluateStartup({}, { packageKind: 'production' });
    const prodSvc = createSvcUrls({
      fetchJson: async () => { throw new Error('连不上'); },
      loadCache: () => null,
      saveCache: () => {}
    });
    const prodRefresh = await prodSvc.refresh();
    ok('production_package_unchanged', prodBoot.ok === true && prodBoot.stop === false && prodBoot.packageKind === 'production' && prodBoot.fallbackToProduction === true && prodEmpty.fallbackToProduction === true && prodRefresh.ok === false && prodSvc.get('forumUrl') === FALLBACKS.forumUrl && prodSvc.get('pointsUrl') === FALLBACKS.pointsUrl && FALLBACKS.forumUrl === 'https://app.qfremote.top/forum' && isAllowedSvcHost('https://x.qfremote.top/points') === true && isAllowedSvcHost('https://evil.example/forum') === false && baseUrls.loginProofTarget(prodBoot).url === 'https://app.qfremote.top/api/lea/v1/login-attestation');

    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    ok('main_wires_startup_stop', mainSrc.includes('evaluateStartup(baseUrls.READ_FILE)') && mainSrc.includes('isolation-startup.stop') && mainSrc.includes('不会连接正式站，也不会跳过登录证明。'));
    ok('main_wires_navigation_and_service', mainSrc.includes('baseUrls.approveNavigation(') && mainSrc.includes('svcUrlsMod.isAllowedSvcOrigin(') && mainSrc.includes("const CONSOLE_URL = 'https://app.qfremote.top/';"));
    ok('main_wires_login_proof', mainSrc.includes('baseUrls.loginProofTarget(isoBoot)') && mainSrc.includes('baseUrls.bindLoginProof(') && !mainSrc.includes("'https://app.qfremote.top/api/lea/v1/login-attestation'"));

    result.pass = Object.values(result.cases).every((x) => x.pass);
  } catch (e) {
    result.fatal = e && e.stack ? e.stack : String(e);
  } finally {
    try { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(result, null, 2)); } catch (e) { /* ignore */ }
    console.log(JSON.stringify({ pass: result.pass, productionSuite: result.productionSuite, cases: result.cases, fatal: result.fatal || null }));
    process.exit(result.pass ? 0 : 1);
  }
})();
