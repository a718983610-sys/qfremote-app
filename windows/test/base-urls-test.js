'use strict';
/*
 * 基址闸离线自检。不连网、不启 Electron。
 * 发行包保持正式站兜底；隔离包缺配置 / 空配置 / 错来源都拒绝。
 * 实际调用走 base-urls 与 svc-urls 上 main.js 用的同一组函数。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const baseUrls = require('../base-urls');
const svcUrls = require('../svc-urls');

const OUT = process.env.QFTEST_OUT || path.join(os.tmpdir(), 'qf-base-urls-result.json');
const result = { cases: {}, pass: false };
const ok = (name, cond, extra) => { result.cases[name] = Object.assign({ pass: !!cond }, extra || {}); };
const PROD = 'https://app.qfremote.top';

function writeConfig(dir, text) {
  fs.mkdirSync(dir, { recursive: true });
  if (text == null) return;
  fs.writeFileSync(path.join(dir, 'isolation-base.json'), text);
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-base-urls-'));
  try {
    const release = baseUrls.decideStartup({ kind: 'release', config: null });
    ok('R1_release_starts', release.ok === true && release.stop === false && release.kind === 'release' && release.origins.length === 1 && release.origins[0] === PROD);
    ok('R2_release_ignores_missing_isolation_config', baseUrls.decideStartup({ kind: 'release' }).stop === false);
    ok('R3_release_ignores_evil_config', baseUrls.decideStartup({ kind: 'release', config: { origins: ['https://evil.example'] } }).origins[0] === PROD);
    ok('R4_release_nav_default_and_443', baseUrls.navigationAllowed(PROD + '/friends', release) && baseUrls.navigationAllowed(PROD + ':443/chat', release));
    ok('R5_release_nav_rejects_http_port_userinfo_other',
      !baseUrls.navigationAllowed('http://app.qfremote.top/', release) &&
      !baseUrls.navigationAllowed(PROD + ':8443/', release) &&
      !baseUrls.navigationAllowed('https://user@app.qfremote.top/', release) &&
      !baseUrls.navigationAllowed('https://evil.example/', release) &&
      !baseUrls.navigationAllowed('https://app.qfremote.top.evil.com/', release));
    ok('R6_release_service_keeps_subdomain_on_443',
      baseUrls.serviceRequestAllowed('https://svc.qfremote.top/points', release) &&
      baseUrls.serviceRequestAllowed(PROD + '/api/lea/v1/login-attestation', release) &&
      !baseUrls.serviceRequestAllowed('https://svc.qfremote.top:8443/points', release) &&
      !baseUrls.serviceRequestAllowed('http://svc.qfremote.top/points', release));
    const proof = baseUrls.loginProofEndpoint(release);
    ok('R7_release_login_proof_stays_production', proof.available === true && proof.url === PROD + '/api/lea/v1/login-attestation');
    const built = baseUrls.serviceUrl(release, '/api/device/presence?nodeid=abc');
    ok('R8_release_service_url', built.ok === true && built.url === PROD + '/api/device/presence?nodeid=abc');
    ok('R9_committed_kind_is_release', baseUrls.PACKAGE_KIND === 'release');

    const missingDir = path.join(tmp, 'missing');
    fs.mkdirSync(missingDir);
    const missing = baseUrls.decideStartup({ kind: 'isolation', config: baseUrls.readIsolationConfig(missingDir) });
    ok('I1_missing_config_stops', missing.stop === true && missing.ok === false && missing.reason === 'isolation-config-missing' && missing.origins.length === 0);

    const emptyDir = path.join(tmp, 'empty');
    writeConfig(emptyDir, '   \n');
    const emptyFile = baseUrls.decideStartup({ kind: 'isolation', config: baseUrls.readIsolationConfig(emptyDir) });
    ok('I2_empty_file_stops', emptyFile.stop === true && emptyFile.reason === 'isolation-config-empty');
    ok('I3_empty_object_stops', baseUrls.decideStartup({ kind: 'isolation', config: {} }).reason === 'isolation-config-empty');
    ok('I4_empty_origins_stop', baseUrls.decideStartup({ kind: 'isolation', config: { origins: [] } }).reason === 'isolation-config-empty');
    ok('I5_blank_origin_stops', baseUrls.decideStartup({ kind: 'isolation', config: { origins: ['  '] } }).reason === 'isolation-config-empty');

    ok('I6_http_origin_rejected', baseUrls.decideStartup({ kind: 'isolation', config: { origins: ['http://isol.example'] } }).reason === 'isolation-config-invalid');
    ok('I7_userinfo_rejected', baseUrls.decideStartup({ kind: 'isolation', config: { origins: ['https://user:pw@isol.example'] } }).reason === 'isolation-config-invalid');
    ok('I8_production_origin_rejected', baseUrls.decideStartup({ kind: 'isolation', config: { origins: [PROD + '/console'] } }).reason === 'isolation-config-invalid');
    ok('I9_production_other_port_rejected', baseUrls.decideStartup({ kind: 'isolation', config: { origins: [PROD + ':8443'] } }).reason === 'isolation-config-invalid');
    ok('I10_garbage_rejected', baseUrls.decideStartup({ kind: 'isolation', config: { origins: ['not a url'] } }).reason === 'isolation-config-invalid');
    ok('I11_non_array_rejected', baseUrls.decideStartup({ kind: 'isolation', config: { origins: 'https://isol.example' } }).reason === 'isolation-config-invalid');
    const badJson = path.join(tmp, 'badjson');
    writeConfig(badJson, '{');
    ok('I12_bad_json_rejected', baseUrls.decideStartup({ kind: 'isolation', config: baseUrls.readIsolationConfig(badJson) }).reason === 'isolation-config-invalid');
    ok('I13_unknown_kind_stops', baseUrls.decideStartup({ kind: 'staging' }).stop === true && baseUrls.decideStartup({ kind: 'staging' }).origins.length === 0);

    const good = baseUrls.decideStartup({ kind: 'isolation', config: { origins: ['https://isol.example/app'], loginProof: 'connected' } });
    ok('I14_valid_config_starts', good.ok === true && good.stop === false && good.origins[0] === 'https://isol.example' && good.loginProof === 'connected');
    ok('I15_valid_nav_and_service',
      baseUrls.navigationAllowed('https://isol.example/friends', good) &&
      baseUrls.serviceRequestAllowed('https://isol.example/api/lea/v1/login-attestation', good) &&
      !baseUrls.navigationAllowed(PROD + '/', good) &&
      !baseUrls.serviceRequestAllowed(PROD + '/api/x', good) &&
      !baseUrls.serviceRequestAllowed('https://isol.example:8443/api/x', good) &&
      !baseUrls.serviceRequestAllowed('http://isol.example/api/x', good));
    const ported = baseUrls.decideStartup({ kind: 'isolation', config: { origins: ['https://isol.example:8443'] } });
    ok('I16_explicit_port_is_its_own_origin',
      ported.ok === true &&
      baseUrls.navigationAllowed('https://isol.example:8443/a', ported) &&
      !baseUrls.navigationAllowed('https://isol.example/a', ported) &&
      baseUrls.httpsOrigin('https://isol.example:8443/a') === 'https://isol.example:8443');

    const unplugged = baseUrls.decideStartup({ kind: 'isolation', config: { origins: ['https://isol.example'] } });
    const noProof = baseUrls.loginProofEndpoint(unplugged);
    ok('I17_proof_not_connected_is_unavailable',
      unplugged.ok === true && noProof.available === false && noProof.reason === 'login-proof-unavailable' && noProof.url === '' && !String(noProof.url).includes('qfremote.top'));
    const yesProof = baseUrls.loginProofEndpoint(good);
    ok('I18_proof_connected_uses_isolation_origin',
      yesProof.available === true && yesProof.url === 'https://isol.example/api/lea/v1/login-attestation' && !yesProof.url.startsWith(PROD));
    const stoppedProof = baseUrls.loginProofEndpoint(missing);
    ok('I19_stopped_package_does_not_fall_back',
      stoppedProof.available === false && stoppedProof.url === '' && baseUrls.serviceUrl(missing, '/api/lea/v1/login-attestation').ok === false);

    ok('I20_retarget_only_production_host',
      baseUrls.retargetFromProduction(PROD + '/friends?x=1#y', good) === 'https://isol.example/friends?x=1#y' &&
      baseUrls.retargetFromProduction('https://evil.example/friends', good) === '' &&
      baseUrls.retargetFromProduction(PROD + '/', release) === '');

    svcUrls.installPackageDecision(release);
    ok('S1_release_module_allows_prod_request', svcUrls.isApprovedServiceRequest(PROD + '/growth/api/activity') === true);
    ok('S2_release_module_rejects_wrong_port', svcUrls.isApprovedServiceRequest(PROD + ':8443/growth/api/activity') === false);
    let fetched = 0;
    const isoSvc = svcUrls.createSvcUrls({
      packageDecision: good,
      fetchJson: async () => { fetched += 1; throw new Error('must-not-fetch'); },
      loadCache: () => ({ pointsUrl: PROD + '/points', forumUrl: PROD + '/forum' }),
    });
    const refreshed = await isoSvc.refresh();
    ok('S3_isolation_refresh_does_not_fetch_or_use_prod_cache',
      fetched === 0 && refreshed.ok === true && isoSvc.get('pointsUrl') === 'https://isol.example/points' && !isoSvc.all().forumUrl.includes('qfremote.top'));
    svcUrls.installPackageDecision(good);
    ok('S4_installed_decision_gates_real_request_helper',
      svcUrls.isApprovedServiceRequest('https://isol.example/api/lea/v1/login-attestation') === true &&
      svcUrls.isApprovedServiceRequest(PROD + '/api/lea/v1/login-attestation') === false);
    svcUrls.installPackageDecision(unplugged);
    const pluggedOff = baseUrls.loginProofEndpoint(unplugged);
    ok('S5_unplugged_proof_is_not_sent',
      pluggedOff.available === false && svcUrls.isApprovedServiceRequest(PROD + '/api/lea/v1/login-attestation') === false);

    let releaseFetched = 0;
    const relSvc = svcUrls.createSvcUrls({
      packageDecision: release,
      fetchJson: async () => { releaseFetched += 1; throw new Error('offline'); },
      loadCache: () => null,
    });
    const rel = await relSvc.refresh();
    ok('S6_release_still_falls_back_when_product_json_missing',
      releaseFetched === 1 && rel.ok === false && relSvc.get('pointsUrl') === PROD + '/points' && relSvc.get('forumUrl') === PROD + '/forum');

    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    ok('M1_startup_uses_decideStartup', mainSrc.includes('baseUrls.decideStartup(') && mainSrc.includes('packageDecision.stop'));
    ok('M2_navigation_checks_full_origin', mainSrc.includes('baseUrls.navigationAllowed(raw, packageDecision)') && mainSrc.includes("bootLog('base-urls.nav-denied'"));
    ok('M3_service_request_checks_full_origin',
      mainSrc.includes('svcUrlsMod.isApprovedServiceRequest(urlStr)') &&
      mainSrc.indexOf('svcUrlsMod.isApprovedServiceRequest(urlStr)') < mainSrc.indexOf('async function extRequestRaw(') &&
      mainSrc.lastIndexOf('svcUrlsMod.isApprovedServiceRequest(urlStr)') > mainSrc.indexOf('async function extRequestRaw('));
    ok('M4_login_proof_does_not_hardcode_production',
      mainSrc.includes('baseUrls.loginProofEndpoint(packageDecision)') &&
      !mainSrc.includes("'" + PROD + "/api/lea/v1/login-attestation'") &&
      !mainSrc.includes('"' + PROD + '/api/lea/v1/login-attestation"'));
    ok('M5_isolation_send_does_not_skip_proof', mainSrc.includes("reason: 'login-proof-unavailable'") && mainSrc.includes('packageDecision.kind === \'isolation\''));
    ok('M6_release_literals_and_existing_checks_remain',
      mainSrc.includes("const CONSOLE_URL = 'https://app.qfremote.top/';") &&
      mainSrc.includes('view.webContents.loadURL(CONSOLE_URL);') &&
      mainSrc.includes("ses.webRequest.onHeadersReceived({ urls: ['*://' + ALLOWED_HOST + '/qf-login*'] }") &&
      mainSrc.includes('callback(false);') &&
      mainSrc.includes('/api/lea/v1/emergency-stop/sync'));

    svcUrls.installPackageDecision(release);
    result.pass = Object.values(result.cases).every((x) => x.pass);
  } catch (e) {
    result.fatal = e && e.stack ? e.stack : String(e);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(result, null, 2)); } catch (e) { /* ignore */ }
    const failed = Object.keys(result.cases).filter((k) => !result.cases[k].pass);
    console.log(JSON.stringify({ pass: result.pass, count: Object.keys(result.cases).length, failed: failed, fatal: result.fatal || null }));
    process.exit(result.pass ? 0 : 1);
  }
})();
