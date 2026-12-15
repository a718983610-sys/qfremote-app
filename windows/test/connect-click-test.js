'use strict';
/*
 * 设备页「连接」：正常建会话、路由失败、建会话失败、超时、连点。
 * 成功必须打开目标设备的窗口，并且只有真实画面帧之后才算已连接。
 * 失败必须带可读原因，并且可以再点。用假请求，不连真机、不开安装包。
 */
const fs = require('fs');
const path = require('path');
const relayMod = require('../qf-relay');
const wiringMod = require('../session-wiring');
const devices = require('../devices');
let routeMod = null;
try { routeMod = require('../connect-route'); } catch (e) { routeMod = null; }

const OUT = process.env.QFTEST_OUT || '/tmp/qfr-connect-click/connect-click-result.json';
const result = { cases: {}, pass: false };
const ok = (name, cond, extra) => { result.cases[name] = Object.assign({ pass: !!cond }, extra || {}); };
const WIN = path.join(__dirname, '..');
const REQUEST_BASE = 'https://app.qfremote.top/';
const ENGINE = 'https://app.qfremote.top/console-engine/';

function selector(respond) {
  return relayMod.createRelaySelector({
    request: async () => respond,
    baseUrl: 'https://app.qfremote.top',
    nowMs: () => 1790000000000,
    log: () => {}
  });
}
function protocolFrom(relay) {
  return {
    relay,
    quality: { startProbing() {}, getTier: () => 'balanced' },
    recording: {
      start: async () => ({ ok: true }),
      reportEvent: async () => ({ ok: true }),
      getState: () => 'idle'
    }
  };
}
function wiring(relay) {
  return wiringMod.createSessionWiring({
    qfProtocol: protocolFrom(relay),
    probeUrl: 'https://app.qfremote.top/release.json',
    request: async () => ({ status: 200 }),
    requestBase: REQUEST_BASE,
    nowMs: () => 1790000000000,
    log: () => {}
  });
}
const dialOk = async () => true;

(async () => {
  // ---------- 取表必须保留 HTTP 状态，404 才能和 401/503 分开 ----------
  {
    const r = await selector({ status: 404, json: null, text: 'missing' }).selectRelay(dialOk);
    ok('S1_404_status_kept', r.ok === false && r.status === 404 && r.kind === 'unknown', { status: r.status, keys: Object.keys(r) });
  }

  // ---------- 404 与响应体里的地址都不能打开会话，也不能改成请求源 ----------
  {
    const relay = selector({ status: 404, json: { ok: false, url: 'https://evil.example/steal/' }, text: '' });
    const selected = await relay.selectRelay(dialOk);
    const viaWiring = await wiring(relay).resolveSessionBase();
    const decided = routeMod ? routeMod.decideSessionRoute(selected, { requestBase: REQUEST_BASE }) : null;
    const closed = (sel) => !!sel && sel.ok !== true && !sel.baseUrl
      && String(sel.baseUrl || '') !== ENGINE
      && String(sel.baseUrl || '').indexOf('evil.example') < 0;
    ok('A1_404_does_not_open',
      closed(viaWiring) && viaWiring.message === '中继列表不可用，无法建立连接'
      && (!decided || closed(decided)),
      { selectedStatus: selected.status, viaWiring, decided });
  }

  // ---------- 回环宣告必须保持宣告源。换成请求源会通不过白名单 ----------
  {
    const announced = 'https://127.0.0.1:8448/console-engine/';
    const relay = selector({ status: 200, json: { ok: true, relays: [
      { id: 'qfremote-primary', url: announced, tier: 1, priority: 100, ttlSec: 600, issuedAt: 1790000000000 }
    ] } });
    const selected = await relay.selectRelay(dialOk);
    const viaWiring = await wiring(relay).resolveSessionBase();
    ok('A2_loopback_stays_announced_origin',
      selected.ok === true && selected.relay.url === announced
      && relayMod.isAllowedRelay(ENGINE, [{ url: announced }]) === false
      && viaWiring.ok === true && viaWiring.baseUrl === announced
      && viaWiring.rewritten !== true && viaWiring.baseUrl !== ENGINE,
      { selectedUrl: selected.relay && selected.relay.url, viaWiring });
  }

  // ---------- 公网宣告原样使用，窗口地址属于点中的那台设备 ----------
  {
    const relay = selector({ status: 200, json: { ok: true, relays: [
      { id: 'edge', url: 'https://relay.qfremote.top/r/', tier: 1, priority: 100, ttlSec: 600, issuedAt: 1790000000000 }
    ] } });
    const viaWiring = await wiring(relay).resolveSessionBase();
    const url = devices.sessionUrl(viaWiring.baseUrl, 'pc-42', 'desktop');
    let planOk = true;
    if (routeMod) {
      const plan = await routeMod.planDeviceConnect({
        nodeId: 'pc-42', name: '书房电脑', mode: 'desktop', timeoutMs: 1000,
        resolveRoute: async () => viaWiring,
        sessionUrl: devices.sessionUrl,
        wait: () => new Promise(() => {})
      });
      planOk = plan.action === 'open' && plan.connected === false && plan.nodeId === 'pc-42' && plan.url === url;
    }
    ok('A3_public_relay_opens_that_device',
      viaWiring.ok === true && url === 'https://relay.qfremote.top/r/?node=pc-42&viewmode=11' && planOk,
      { viaWiring, url });
  }

  // ---------- 这些失败仍然不建连，但有可读原因，可再试 ----------
  {
    const cases = [
      ['B1_401_no_fallback', { status: 401, json: { ok: false, code: 'UNAUTHORIZED' } }, '登录已过期，请重新登录后再试。'],
      ['B2_503_no_fallback', { status: 503, json: { ok: false, code: 'L5_UNAVAILABLE' } }, '中继列表不可用，无法建立连接'],
      ['B3_empty_no_fallback', { status: 200, json: { ok: true, relays: [] } }, '中继列表不可用，无法建立连接'],
      ['B4_network_no_fallback', { throw: true }, '中继列表不可用，无法建立连接']
    ];
    for (const [name, respond, message] of cases) {
      const relay = relayMod.createRelaySelector({
        request: async () => { if (respond.throw) throw new Error('net down'); return respond; },
        baseUrl: 'https://app.qfremote.top',
        nowMs: () => 1790000000000,
        log: () => {}
      });
      const via = await wiring(relay).resolveSessionBase();
      ok(name, via.ok !== true && !via.baseUrl && via.message === message
        && String(via.baseUrl || '') !== ENGINE && String(via.baseUrl || '').indexOf('console-engine') < 0,
        { via });
    }
  }

  // ---------- 其它回环路径同样保持宣告源，不换成控制台源 ----------
  {
    const announced = 'https://127.0.0.1/evil/';
    const relay = selector({ status: 200, json: { ok: true, relays: [
      { id: 'bad', url: announced, tier: 1, priority: 100, ttlSec: 600, issuedAt: 1790000000000 }
    ] } });
    const viaWiring = await wiring(relay).resolveSessionBase();
    ok('B5_other_loopback_not_replaced',
      viaWiring.ok === true && viaWiring.baseUrl === announced && viaWiring.baseUrl !== ENGINE
      && relayMod.isAllowedRelay(ENGINE, [{ url: announced }]) === false,
      { viaWiring });
  }

  // ---------- 没有 HTTP 状态的旧降级结果不得被当成放行 ----------
  {
    const legacy = { ok: false, kind: 'unknown', degraded: true, reason: 'all-tiers-exhausted', message: '中继列表不可用，无法建立连接' };
    const w = wiringMod.createSessionWiring({
      qfProtocol: {
        relay: { selectRelay: async () => legacy },
        quality: { startProbing() {}, getTier: () => 'balanced' },
        recording: { start: async () => ({ ok: true }), reportEvent: async () => ({ ok: true }), getState: () => 'idle' }
      },
      probeUrl: 'https://app.qfremote.top/release.json',
      requestBase: REQUEST_BASE,
      request: async () => ({ status: 200 }),
      nowMs: () => 1790000000000,
      log: () => {}
    });
    const via = await w.resolveSessionBase();
    ok('B6_missing_status_stays_closed', via.ok !== true && !via.baseUrl && via.baseUrl !== ENGINE, { via });
  }

  if (routeMod) {
  // ---------- 建会话失败：不得显示已连接 ----------
  {
    const plan = { action: 'open', url: ENGINE + '?node=pc-42&viewmode=11', nodeId: 'pc-42', connected: false };
    const failed = routeMod.finishConnectOpen(plan, { ok: false, nodeId: 'pc-42' });
    const wrong = routeMod.finishConnectOpen(plan, { ok: true, nodeId: 'pc-99' });
    ok('C1_window_failure_retryable', failed.action === 'fail' && failed.retryable === true && failed.connected === false && failed.message.indexOf('远程窗口没有打开') >= 0, { failed });
    ok('C2_wrong_device_rejected', wrong.action === 'fail' && wrong.connected === false, { wrong });
  }

  // ---------- 超时：路由不返回时失败可重试，没有窗口地址 ----------
  {
    const plan = await routeMod.planDeviceConnect({
      nodeId: 'pc-42', mode: 'desktop', timeoutMs: 20,
      resolveRoute: () => new Promise(() => {}),
      sessionUrl: devices.sessionUrl,
      wait: (ms) => Promise.resolve({ timedOut: true, ms })
    });
    ok('D1_timeout_fail_retryable', plan.action === 'fail' && plan.reason === 'timeout' && plan.retryable === true && plan.url === '' && plan.message.indexOf('超时') >= 0, { plan });
  }

  // ---------- 连点：只有最后一次的设备可以开窗，先返回的过期结果作废 ----------
  {
    let seq = 0;
    const pending = [];
    function click(nodeId) {
      const id = ++seq;
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      pending.push(release);
      const planned = routeMod.planDeviceConnect({
        nodeId, name: nodeId, mode: 'desktop', timeoutMs: 1000,
        resolveRoute: () => gate.then(() => routeMod.decideSessionRoute(
          { ok: true, relay: { id: 'edge', url: 'https://relay.qfremote.top/r/' }, tier: 1, reason: 'primary' },
          { requestBase: REQUEST_BASE })),
        sessionUrl: devices.sessionUrl,
        wait: () => new Promise(() => {})
      }).then((plan) => routeMod.settleConnect(id, seq, plan));
      return planned;
    }
    const first = click('pc-old');
    const second = click('pc-new');
    pending[0](); // 第一次的路由晚返回
    pending[1]();
    const [a, b] = await Promise.all([first, second]);
    ok('E1_repeat_click_keeps_latest_device',
      a.action === 'superseded' && b.action === 'open' && b.nodeId === 'pc-new'
      && b.url.indexOf('node=pc-new') >= 0 && b.connected === false && a.url === '',
      { a, b });
  }

  // ---------- 真实画面帧之后才算已连接；别的设备的帧不算 ----------
  {
    const opened = routeMod.finishConnectOpen(
      { action: 'open', url: ENGINE + '?node=pc-42&viewmode=11', nodeId: 'pc-42' },
      { ok: true, nodeId: 'pc-42' }
    );
    const early = routeMod.noteRemoteFrame(opened, { frame: false, nodeId: 'pc-42' });
    const other = routeMod.noteRemoteFrame(opened, { frame: true, nodeId: 'pc-99' });
    const framed = routeMod.noteRemoteFrame(opened, { frame: true, nodeId: 'pc-42' });
    ok('F1_connected_only_after_matching_frame',
      opened.connected === false && early.connected === false && other.connected === false && framed.connected === true,
      { opened, early, other, framed });
  }
  }

  // ---------- 页面与主进程接线：失败写回设备页，openSession 不提前写已连接 ----------
  {
    const html = fs.readFileSync(path.join(WIN, 'devices.html'), 'utf8');
    const preload = fs.readFileSync(path.join(WIN, 'devices-preload.js'), 'utf8');
    const main = fs.readFileSync(path.join(WIN, 'main.js'), 'utf8');
    const openStart = main.indexOf('async function openSession');
    const openEnd = main.indexOf('function closeSession', openStart);
    const openBody = main.slice(openStart, openEnd);
    ok('G1_device_page_shows_connect_note', html.includes('id="connectNote"') && html.includes('正在建立连接') && html.includes('onConnectState'));
    ok('G2_preload_listens', preload.includes('qf-devices-connect-state') && preload.includes('onConnectState'));
    ok('G3_openSession_reports_and_does_not_preset_connected',
      openBody.includes('planDeviceConnect') && openBody.includes('reportDeviceConnect')
      && openBody.includes('settleConnect') && !openBody.includes("setSessionState('connected')"));
  }

  const failed = Object.keys(result.cases).filter((k) => !result.cases[k].pass);
  result.pass = failed.length === 0;
  try { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(result, null, 2)); } catch (e) { /* ignore */ }
  console.log(Object.entries(result.cases).map(([k, v]) => (v.pass ? 'PASS ' : 'FAIL ') + k).join('\n'));
  if (failed.length) console.log('FAILED ' + failed.join(','));
  process.exit(result.pass ? 0 : 1);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
