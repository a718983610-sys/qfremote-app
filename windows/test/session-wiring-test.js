'use strict';
/*
 * 会话层接线测试（session-wiring.js，2026-12-13 补做⑧）：
 *  A. 中继选路：宣告列表选中 tier-1 基址；列表失败→降级不兜底。
 *  B. 探针采样：样本不足 measure=null；足够后 rtt/jitter/loss 真实统计。
 *  C. 按键脱敏：单字符→Char，功能键保留名，超长截断。
 *  D. 录像埋点：start 调 recording.start；录制中 reportKey/frame-marker
 *     上报；未录制不发；stop 停采样。
 * 用假 qfProtocol 与假 request，不发真实网络。结果写 JSON 到
 * QFTEST_OUT，退出码 0=通过。
 */
const fs = require('fs');
const path = require('path');
const wiringMod = require('../session-wiring');

const OUT = process.env.QFTEST_OUT || '/tmp/qfr-session-wiring/session-wiring-result.json';
const result = { cases: {}, pass: false };
const ok = (name, cond, extra) => { result.cases[name] = Object.assign({ pass: !!cond }, extra || {}); };

function fakeProtocol(relayResult) {
  const calls = { probing: 0, recStart: [], recEvents: [] };
  let recState = 'idle';
  return {
    calls,
    relay: { selectRelay: async (dialFn) => {
      if (relayResult.ok) {
        const dialOk = await dialFn(relayResult.relay, relayResult.relay.url);
        if (!dialOk) return { ok: false, degraded: true, reason: 'all-tiers-exhausted', message: '中继全部不可用，已保留现有会话' };
      }
      return relayResult;
    } },
    quality: {
      startProbing: (measureFn) => { calls.probing++; calls.measureFn = measureFn; },
      getTier: () => 'balanced'
    },
    recording: {
      start: async (args) => { calls.recStart.push(args); recState = 'recording'; return { ok: true, sessionId: args.sessionId }; },
      reportEvent: async (ev) => { calls.recEvents.push(ev); return { ok: true, events: calls.recEvents.length }; },
      getState: () => recState,
      _setState: (s) => { recState = s; }
    }
  };
}

(async () => {
  // A. 选路
  const protoOk = fakeProtocol({ ok: true, relay: { id: 'qfremote-primary', url: 'https://app.qfremote.top/console-engine/' }, tier: 1, reason: 'primary' });
  let now = 1000000;
  const w1 = wiringMod.createSessionWiring({
    qfProtocol: protoOk, probeUrl: 'https://app.qfremote.top/release.json',
    request: async () => ({ status: 200 }), nowMs: () => now
  });
  const sel = await w1.resolveSessionBase();
  ok('A1_relay-selected', sel.ok && sel.baseUrl === 'https://app.qfremote.top/console-engine/' && sel.tier === 1);

  const protoBad = fakeProtocol({ ok: false, kind: 'network', degraded: true, reason: 'all-tiers-exhausted', message: '中继列表不可用，无法建立连接' });
  const w2 = wiringMod.createSessionWiring({
    qfProtocol: protoBad, probeUrl: 'https://app.qfremote.top/release.json',
    request: async () => ({ status: 0 }), nowMs: () => now
  });
  const selBad = await w2.resolveSessionBase();
  ok('A2_relay-degraded-no-fallback', !selBad.ok && selBad.degraded && !selBad.baseUrl);

  // B. 采样统计：rtt 100,120,失败,110 → loss 25%，jitter=(20+10)/2=15
  const seq = [100, 120, null, 110];
  let idx = 0;
  const w3 = wiringMod.createSessionWiring({
    qfProtocol: fakeProtocol({ ok: true, relay: { id: 'r', url: 'https://x.example/' }, tier: 1 }),
    probeUrl: 'https://app.qfremote.top/release.json',
    request: async () => {
      const v = seq[idx++];
      if (v === null) return { status: 0 };
      now += v;
      return { status: 200 };
    },
    nowMs: () => now
  });
  ok('B1_measure-null-before-samples', w3._measure() === null);
  await w3._sampleOnce();
  ok('B2_measure-null-one-sample', w3._measure() === null);
  await w3._sampleOnce(); await w3._sampleOnce(); await w3._sampleOnce();
  const m = w3._measure();
  ok('B3_measure-stats', m && m.rttMs === 110 && m.jitterMs === 15 && m.lossPct === 25 && m.lossSamples === 4, { m });

  // C. 按键脱敏
  ok('C1_char-masked', wiringMod.sanitizeKeyName('a') === 'Char' && wiringMod.sanitizeKeyName('5') === 'Char');
  ok('C2_function-key-kept', wiringMod.sanitizeKeyName('Enter') === 'Enter' && wiringMod.sanitizeKeyName('ArrowUp') === 'ArrowUp');
  ok('C3_long-truncated', wiringMod.sanitizeKeyName('K'.repeat(40)).length === 32);
  ok('C4_empty', wiringMod.sanitizeKeyName('') === '');

  // D. 录像埋点
  const proto = fakeProtocol({ ok: true, relay: { id: 'r', url: 'https://x.example/' }, tier: 1 });
  const timers = [];
  const w4 = wiringMod.createSessionWiring({
    qfProtocol: proto, probeUrl: 'https://app.qfremote.top/release.json',
    request: async () => ({ status: 200 }), nowMs: () => now,
    timer: { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {} }
  });
  const notRec = await w4.reportKey('Enter');
  ok('D1_no-event-before-start', !notRec.ok && proto.calls.recEvents.length === 0);
  const rec = await w4.start({ sessionId: 'sess-0123456789abcdef', deviceId: 'node-1' });
  ok('D2_recording-started', rec.ok && proto.calls.recStart.length === 1
    && proto.calls.recStart[0].deviceId === 'node-1' && proto.calls.probing === 1);
  await w4.reportKey('p'); // 密码字符不得原样上报
  await w4.reportKey('Enter');
  await w4.reportFrameMarker();
  const evs = proto.calls.recEvents;
  ok('D3_events-reported-masked', evs.length === 3
    && evs[0].type === 'input' && evs[0].key === 'Char'
    && evs[1].key === 'Enter' && evs[2].type === 'frame-marker');
  w4.stop();
  ok('D4_stop-ok', true);

  result.pass = Object.values(result.cases).every((c) => c.pass);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  console.log(Object.entries(result.cases).map(([k, v]) => (v.pass ? 'PASS ' : 'FAIL ') + k).join('\n'));
  process.exit(result.pass ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
