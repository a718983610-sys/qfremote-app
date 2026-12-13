'use strict';
/* 补改线3 单测：双向剪贴板/原生拖拽/音频回归协议层 + Windows/网页客户端
 * + 网关 API即权限衔接（entitlement 四态）+ 六类审核事件/二审通知站长。
 * 运行：node server/assistbridge/tests/test-gap-fix3-channels.cjs
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ClipboardChannel, validateClipboardText, buildDragPlan, negotiateAudio,
  encodeAudioFrame, decodeAudioFrame, AudioJitterBuffer } = require('../src/session-channels');
const { createSessionChannelsClient } = require('../../../windows/qf-session-channels');
const { createEventsCore } = require('../../ext/events-core');

let n = 0;
function ok(v, msg) { n++; assert.ok(v, msg); }
function eq(a, b, msg) { n++; assert.deepStrictEqual(a, b, msg); }

(async () => {
  // ---- 剪贴板协议 ----
  ok(validateClipboardText('hello 中文').ok);
  eq(validateClipboardText('a\0b').code, 'CLIPBOARD_NUL');
  eq(validateClipboardText('\uD800x').code, 'CLIPBOARD_LONE_SURROGATE');
  eq(validateClipboardText('x'.repeat(300000)).code, 'CLIPBOARD_TOO_LARGE');
  const ch = new ClipboardChannel();
  const p1 = ch.localChanged('复制内容A');
  ok(p1.push && p1.push.text === '复制内容A');
  eq(ch.localChanged('复制内容A').push, null, 'unchanged no push');
  eq(ch.remotePushed({ type: 'clipboard', text: '复制内容A' }).reason, 'echo-suppressed');
  const ap = ch.remotePushed({ type: 'clipboard', text: '远端内容B' });
  ok(ap.apply && ap.apply.text === '远端内容B');
  eq(ch.remotePushed({ type: 'clipboard', text: '远端内容B' }).reason, 'unchanged');
  eq(ch.remotePushed({ type: 'clipboard', text: 'X', sha256: 'deadbeef' }).code, 'CLIPBOARD_HASH_MISMATCH');
  ok(!('text' in ch.meta()), 'meta 无正文');
  // 双端互通模拟：A 推 → B 应用 → B 本地变化推回 → A 应用，无回声环
  const A = new ClipboardChannel(), B = new ClipboardChannel();
  const m1 = A.localChanged('from-A').push;
  ok(B.remotePushed(m1).apply);
  eq(B.localChanged('from-A').push, null);
  const m2 = B.localChanged('from-B').push;
  ok(A.remotePushed(m2).apply);
  const reapply = A.remotePushed(m1); ok(reapply.apply && reapply.apply.text === 'from-A', '旧内容再推视为新变更（版本单调）');

  // ---- 拖拽计划 ----
  const drag = buildDragPlan({ from: { x: 10, y: 10 }, to: { x: 110, y: 60 }, steps: 10 });
  ok(drag.ok); eq(drag.plan.length, 13);
  eq(drag.plan[0].kind, 'move'); eq(drag.plan[1].kind, 'down');
  eq(drag.plan[drag.plan.length - 1], { kind: 'up', x: 110, y: 60, button: 'left', counter: 'mouse' });
  ok(drag.plan.slice(2, -1).every((s) => s.kind === 'move'));
  ok(drag.plan[2].x > 10 && drag.plan[2].x < 110, '插值递进');
  eq(buildDragPlan({ from: { x: -1, y: 0 }, to: { x: 1, y: 1 } }).code, 'DRAG_BAD_POINT');
  eq(buildDragPlan({ from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, steps: 999 }).code, 'DRAG_BAD_STEPS');
  eq(buildDragPlan({ from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, button: 'middle' }).code, 'DRAG_BAD_BUTTON');
  const via = buildDragPlan({ from: { x: 0, y: 0 }, via: [{ x: 0, y: 100 }], to: { x: 100, y: 100 }, steps: 4 });
  ok(via.ok && via.plan.some((s) => s.y >= 90 && s.x <= 10), '途经点轨迹');

  // ---- 音频协议/回归 ----
  const neg = negotiateAudio({ codecs: ['opus', 'pcm16'], sampleRates: [48000, 16000], channels: 2 },
    { codecs: ['pcm16', 'opus'], sampleRates: [24000, 48000], channels: 2 });
  eq(neg.format, { codec: 'opus', sampleRate: 48000, channels: 2, frameMs: 20 });
  const noNeg = negotiateAudio({ codecs: ['opus'], sampleRates: [48000] }, null);
  eq(noNeg.state, 'NOT_RUN');
  const frame = encodeAudioFrame({ seq: 7, tsMs: 140, codec: 'opus', payload: Buffer.from([1, 2, 3]) });
  const dec = decodeAudioFrame(frame);
  ok(dec.ok && dec.seq === 7 && dec.codec === 'opus' && dec.payload.length === 3);
  eq(decodeAudioFrame(Buffer.from('XXXX.................')).code, 'AUDIO_FRAME_MAGIC');
  eq(decodeAudioFrame(frame.subarray(0, 10)).code, 'AUDIO_FRAME_SHORT');
  const jb = new AudioJitterBuffer({ windowFrames: 3 });
  const mk = (seq) => ({ seq, payload: Buffer.from([seq]) });
  eq(jb.push(mk(0)).map((f) => f.seq), [0]);
  eq(jb.push(mk(2)).map((f) => f.seq), [], '缺口内等待');
  eq(jb.push(mk(1)).map((f) => f.seq), [1, 2], '乱序重排');
  jb.push(mk(6)); jb.push(mk(7));
  const drained = jb.push(mk(8));
  ok(drained.some((f) => f.silence), '超窗丢帧静音填充');
  ok(jb.stats.lost >= 1);
  eq(jb.push(mk(1)).length, 0); ok(jb.stats.late >= 1);

  // ---- Windows 客户端 ----
  let localClip = 'win-local';
  const pushed = [];
  const win = createSessionChannelsClient({
    readLocalClipboard: async () => localClip,
    writeLocalClipboard: async (t) => { localClip = t; },
    transport: { pushClipboard: async (m) => pushed.push(m), drag: async (r) => ({ echoed: r }) },
  });
  ok((await win.tick()).pushed); eq(pushed.length, 1);
  eq((await win.tick()).pushed, false, '无变化不重推');
  eq((await win.onRemoteClipboard({ text: 'win-local' })).reason, 'echo-suppressed');
  ok((await win.onRemoteClipboard({ text: 'from-remote' })).applied);
  eq(localClip, 'from-remote');
  eq((await win.tick()).pushed, false, '应用后不回推');
  ok((await win.drag({ from: { x: 0, y: 0 }, to: { x: 50, y: 50 } })).ok);
  eq(win.audioCapabilities().capturePlayback, 'NOT_RUN');

  // ---- 网页客户端 ----
  const web = await import('../../webapp/session-channels.mjs');
  let webClip = 'web-local'; const webPushed = [];
  const wc = web.createWebSessionChannels({
    clipboard: { readText: async () => webClip, writeText: async (t) => { webClip = t; } },
    transport: { pushClipboard: async (m) => webPushed.push(m) },
  });
  ok((await wc.pushLocal()).pushed); eq(webPushed.length, 1);
  eq((await wc.onRemoteClipboard({ text: 'web-local' })).reason, 'echo-suppressed');
  ok((await wc.onRemoteClipboard({ text: 'remote-to-web' })).applied);
  eq(webClip, 'remote-to-web');
  ok(wc.buildDragRequest({ from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }).ok);

  // ---- 六类审核事件 + owner_notice ----
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-gapfix3-'));
  try {
    const ev = createEventsCore({ dataDir: dir, log: () => {}, tokenPlainFile: path.join(dir, 'a.txt'), ownerTokenPlainFile: path.join(dir, 'o.txt') });
    for (const t of ['order', 'appeal', 'rebind', 'device_review', 'forum', 'support']) {
      ok(ev.enqueue(t, 'ref-' + t, {}), '六类入队 ' + t);
    }
    ok(ev.enqueue('owner_notice', 'ord1:s1:approve:1', { kind: 'order-review-result' }));
    const counts = ev.counts();
    for (const t of ['order', 'appeal', 'rebind', 'device_review', 'forum', 'support', 'owner_notice']) eq(counts[t], 1, 'counts ' + t);
    // 二审流程：resolve 一审 → 入队 stage2 → resolve 二审，无 pending 泄漏
    ev.resolve('order', 'ref-order', '助手接口', 'review1-approve');
    ok(ev.enqueue('order', 'ref-order', { stage: 2, awaitingOwnerReview: true }));
    eq(ev.counts().order, 1);
    ev.resolve('order', 'ref-order', '站长', 'review2-approve');
    eq(ev.counts().order, 0, '二审销账无泄漏');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  // ---- 网关 API即权限 + entitlement 四态 + 新动作 ----
  const { Gateway } = await import('../../gateway/src/gateway.mjs');
  const { SyntheticAdapter } = await import('../../gateway/src/synthetic-adapter.mjs');
  const { provision, syntheticCredential } = await import('../../gateway/src/storage.mjs');
  async function gwFixture(entitlement) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-gapfix3-gw-')); const root = path.join(tmp, 'gateway');
    const cred = syntheticCredential({ expiresAt: 9000000000000 });
    provision(root, [cred.record]);
    const adapter = new SyntheticAdapter(); adapter.addDevice('synthetic-device');
    const gateway = new Gateway({ root, adapter, entitlement });
    return { root: tmp, cred, adapter, gateway };
  }
  { // 无 entitlement 注入：凭证即权限，零确认，drag/clipboard 可用
    const f = await gwFixture(null);
    const s = await f.gateway.connect(f.cred.token, 'synthetic-device');
    eq(s.confirmationRequired, false);
    const d = await f.gateway.action(f.cred.token, s.sessionId, 'r-drag', 'drag', { fromX: 1, fromY: 2, toX: 30, toY: 40, steps: 8 });
    eq(d.state, 'EFFECT_VERIFIED'); eq(d.confirmationRequired, false);
    await f.gateway.action(f.cred.token, s.sessionId, 'r-clip-set', 'clipboard_set', { text: 'api-clip' });
    const g = await f.gateway.action(f.cred.token, s.sessionId, 'r-clip-get', 'clipboard_get', {});
    eq(g.clipboardText, 'api-clip');
    await assert.rejects(() => f.gateway.action(f.cred.token, s.sessionId, 'r-bad', 'drag', { fromX: -1, fromY: 0, toX: 1, toY: 1 }),
      (e) => e.code === 'INVALID_ARGUMENTS'); n++;
    await f.gateway.shutdown(); fs.rmSync(f.root, { recursive: true, force: true });
  }
  for (const [decision, code] of [['DENY', 'ENTITLEMENT_DENIED'], ['UNKNOWN', 'ENTITLEMENT_UNKNOWN'], ['UNAVAILABLE', 'ENTITLEMENT_UNAVAILABLE']]) {
    const f = await gwFixture({ authorize: async () => ({ decision, reason: 'TEST' }) });
    await assert.rejects(() => f.gateway.connect(f.cred.token, 'synthetic-device'), (e) => e.code === code); n++;
    eq(f.adapter.effects.length, 0, decision + ' 零派发');
    await f.gateway.shutdown(); fs.rmSync(f.root, { recursive: true, force: true });
  }
  { // ALLOW 放行且审计留痕
    const f = await gwFixture({ authorize: async () => ({ decision: 'ALLOW', reason: 'TEST' }) });
    const s = await f.gateway.connect(f.cred.token, 'synthetic-device');
    const r = await f.gateway.action(f.cred.token, s.sessionId, 'r-allow', 'click', { x: 1, y: 1 });
    eq(r.state, 'EFFECT_VERIFIED');
    const rows = f.gateway.audit.verify().entries.map((e) => e.payload);
    ok(rows.some((x) => x.result === 'ENTITLEMENT_ALLOW'), 'entitlement 审计留痕');
    await f.gateway.shutdown(); fs.rmSync(f.root, { recursive: true, force: true });
  }

  console.log('gap-fix3 channels tests PASS assertions=' + n);
})().catch((e) => { console.error(e); process.exit(1); });
