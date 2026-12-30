// Web channel 服务端接线（2026-12-30 夜 web-next2 C 线）：
// channel 随开会话请求下传、服务端实际通道回报、自动重连沿用 op.channel、
// 工具栏改选择按钮。qfReadNativeView 用与 view-pipeline 相同的抽取法真跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const web = new URL('../../', import.meta.url);
const asset = JSON.parse(readFileSync(new URL('ASSETS.json', web))).files['app.js'];
const app = readFileSync(new URL(asset, web), 'utf8');
const source = app.slice(app.indexOf('async function qfReadNativeView('),
  app.indexOf('// TOUCH5 CLIENT BEGIN'));
const type = 'application/vnd.qfr.view-rgba.v1';
const origin = 'https://fixture.invalid';
const proof = '1'.repeat(64);

function frame(seq) {
  const bytes = Buffer.alloc(20 + 4, 7);
  bytes.write('QFV1');
  bytes.writeBigUInt64BE(BigInt(seq), 4);
  bytes.writeUInt32BE(1, 12);
  bytes.writeUInt32BE(1, 16);
  return bytes;
}

function readView({ channel, effective }) {
  const seen = { body: null, paints: [] };
  const fetch = async (url, init) => {
    seen.body = JSON.parse(init.body);
    const headers = {
      'content-type': type, 'cache-control': 'private, no-store',
      'cross-origin-resource-policy': 'same-origin',
      'X-QFR-View-Continuity': proof,
    };
    if (effective) headers['X-QFR-Channel'] = effective;
    return {
      url, status: 200, headers: new Headers(headers),
      body: new ReadableStream({
        start(controller) { controller.enqueue(frame(1)); controller.close(); },
      }),
    };
  };
  const fn = vm.runInNewContext(source + '\nqfReadNativeView', {
    URL, Uint8Array, fetch, location: new URL(origin), qfProductId: () => true,
    QF_VIEW_PATH: '/license/api/qfcore/view', QF_VIEW_TYPE: type,
    QF_VIEW_MAX: 960 * 540 * 4,
  });
  return fn('device-a', new AbortController().signal,
    (w, h, rgba, p, eff) => { seen.paints.push([w, h, p, eff]); return true; },
    '2'.repeat(32), null, channel).then((result) => ({ result, seen }));
}

test('开会话请求带 channel：video / snapshot 原样下传', async () => {
  for (const channel of ['video', 'snapshot']) {
    const { result, seen } = await readView({ channel, effective: channel });
    assert.equal(result, 'ended');
    assert.deepEqual(seen.body, { deviceId: 'device-a', channel });
    assert.deepEqual(seen.paints, [[1, 1, proof, channel]]);
  }
});

test('非法/缺失 channel 一律按 snapshot 下传，不阻断', async () => {
  for (const channel of [undefined, null, 'fast', 'VIDEO', 1]) {
    const { result, seen } = await readView({ channel, effective: 'snapshot' });
    assert.equal(result, 'ended');
    assert.equal(seen.body.channel, 'snapshot');
  }
});

test('服务端降级回报实际通道：选 video 回 snapshot 时 paint 收到 snapshot', async () => {
  const { seen } = await readView({ channel: 'video', effective: 'snapshot' });
  assert.equal(seen.body.channel, 'video');
  assert.equal(seen.paints[0][3], 'snapshot');
});

test('旧服务端无 X-QFR-Channel 头：实际通道为 null，画面照常', async () => {
  const { result, seen } = await readView({ channel: 'video', effective: null });
  assert.equal(result, 'ended');
  assert.equal(seen.paints[0][3], null);
});

test('自动重连沿用 op.channel：capture 保存、两处 resume 透传', () => {
  assert.match(app, /channel:active\.channel\|\|'snapshot'/);
  assert.match(app, /startView\(current\.id,current\.proof,current\.trigger,current\.channel\)/);
  assert.match(app, /startView\(target\.id, target\.proof, target\.trigger, target\.channel\)/);
  // startView 把选择交给开会话请求，且 op.channel 记用户选择（非降级结果）
  assert.match(app, /\},pageKey,requestedProof,chosenChannel\)/);
  assert.match(app, /op\.effectiveChannel=effectiveChannel/);
});

test('工具栏改选择按钮：调 changePreference 后按新通道重连，取消/未改不断开', () => {
  assert.match(app, /channelBtn\.id='qfProductChannel'/);
  assert.match(app, /ask\.changePreference\(\)/);
  assert.match(app, /startView\(id,proof,trigger,next\)/);
  assert.match(app, /通道未改变，继续当前画面/);
  assert.match(app, /通道选择暂不可用，继续当前画面/);
  // 查看中才显示，停止/断开时隐藏
  assert.match(app, /syncChannelBtn\(op\)/);
  assert.match(app, /syncChannelBtn\(null\)/);
});
