'use strict';
// 主题 AI 生成接口层测试：Pro 门/上传校验/状态机/适配器/核心环点/图标映射/到期恢复。
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createThemeCore, CORE_MARK_SHA256 } = require('./theme-core');
const {
  createThemeAiCore, createMockAdapter, createHttpAdapter, createUnavailableAdapter,
  validateUpload, validateResult, functionIconMap, FUNCTION_ICONS, MAX_BYTES,
} = require('./theme-ai-core');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const pngBuf = (w = 8, h = 8) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
};
const dataUrl = (kind, buf) => `data:image/${kind};base64,` + buf.toString('base64');
const PNG = dataUrl('png', pngBuf());

(async () => {
  // 上传校验
  ok(validateUpload(PNG).ok, 'png ok');
  ok(validateUpload(dataUrl('jpeg', Buffer.from([0xff, 0xd8, 0xff, 1]))).ok, 'jpeg ok');
  ok(validateUpload(dataUrl('webp', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]))).ok, 'webp ok');
  ok(!validateUpload('data:image/gif;base64,R0lGODlh').ok, 'gif rejected');
  ok(!validateUpload(dataUrl('png', Buffer.from([1, 2, 3]))).ok, 'bad magic rejected');
  ok(validateUpload(dataUrl('png', pngBuf(5000, 8))).code === 'VALIDATION', 'oversize dims rejected');
  const big = Buffer.alloc(MAX_BYTES + 1); pngBuf().copy(big);
  ok(validateUpload(dataUrl('png', big)).code === 'TOO_LARGE', 'too large rejected');
  ok(!validateUpload('').ok && !validateUpload(null).ok, 'empty rejected');

  // 结果校验与核心环点红线
  const good = { name: 'x', mode: 'dark', iconStyle: 'neon', colors: { bg: '#000000', surface: '#111111', text: '#ffffff', accent: '#ff00aa' }, coreMarkHash: CORE_MARK_SHA256 };
  ok(validateResult(good).ok, 'good result');
  ok(validateResult({ ...good, coreMarkModified: true }).code === 'CORE_MARK_VIOLATION', 'core modified rejected');
  ok(validateResult({ ...good, coreMarkHash: 'deadbeef' }).code === 'CORE_MARK_VIOLATION', 'core hash mismatch rejected');
  ok(!validateResult({ ...good, colors: { ...good.colors, bg: 'red' } }).ok, 'bad color rejected');
  ok(!validateResult({ ...good, iconStyle: 'sparkle' }).ok, 'bad style rejected');

  // 功能图标风格映射
  const gold = functionIconMap('gold'); const neon = functionIconMap('neon');
  ok(Object.keys(gold).length === FUNCTION_ICONS.length && gold.gear.style === 'gold', 'icon map full');
  ok(gold.gear.colorRole === 'accent' && neon.gear.glow === true && gold.gear.strokeWidth !== neon.gear.strokeWidth, 'styles differ');
  ok(functionIconMap('bogus').gear.style === 'line', 'unknown style falls back line');

  // mock 全链：Pro 门 -> 任务 -> 落目录 -> 到期降级/续费恢复
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-theme-ai-'));
  const themeCore = createThemeCore({ dataDir: dir });
  const ai = createThemeAiCore({ proFor: () => true, dataDir: dir, themeCore, adapter: createMockAdapter() });
  ok(ai.submit('alice', { dataUrl: PNG }, false).status === 403, 'pro gate');
  ok(ai.submit('alice', { dataUrl: 'nope' }, true).status === 400, 'bad upload 400');
  ok(ai.submit('alice', { dataUrl: PNG, prompt: 'x'.repeat(501) }, true).status === 400, 'prompt too long');
  const sub = ai.submit('Alice', { dataUrl: PNG, prompt: '霓虹夜' }, true);
  ok(sub.status === 202 && sub.json.job.state === 'queued', 'queued 202');
  const jobId = sub.json.job.id;
  const done = await ai.whenDone(jobId);
  ok(done.state === 'succeeded' && done.theme.id === 'ai-custom', 'job succeeded + theme landed');
  ok(done.theme.brandIcon === 'assets/theme/icon-standard-1024.png', 'brand icon forced standard (core unchanged)');
  ok(done.theme.coreMarkHash === CORE_MARK_SHA256, 'core hash recorded');
  ok(done.functionIcons && done.functionIcons.gear.style === done.theme.iconStyle, 'function icons mapped to style');
  const view = themeCore.viewOf('alice', true);
  ok(view.selected === 'ai-custom' && view.aiGenerated === true && view.hasAiTheme, 'view shows ai theme');
  ok(themeCore.list(true).length === 7, 'static catalog unchanged (7)');
  ok(themeCore.viewOf('alice', false).selected === 'classic', 'expiry downgrades to classic');
  ok(themeCore.viewOf('alice', true).selected === 'ai-custom', 'renew restores ai theme');
  ok(themeCore.select('alice', 'classic', true).status === 200, 'switch away');
  ok(themeCore.select('alice', 'ai-custom', true).status === 200, 'reselect ai theme');
  ok(themeCore.select('alice', 'ai-custom', false).status === 403, 'reselect gated when expired');
  ok(themeCore.select('bob', 'ai-custom', true).status === 400, 'no ai theme -> 400');
  ok(ai.getJob('bob', jobId).status === 404, 'job owner isolation');
  ok(ai.getJob('alice', jobId).json.job.state === 'succeeded', 'job query');
  const st = ai.status('alice', true);
  ok(!st.aiReady && st.adapter.fixture && st.hasAiTheme && st.latestJob.id === jobId, 'status fixture labelled');
  // 重启持久化
  const themeCore2 = createThemeCore({ dataDir: dir });
  ok(themeCore2.viewOf('alice', true).selected === 'ai-custom', 'persisted across restart');

  // 并发一任务
  const slow = { name: 'slow', configured: true, generate: () => new Promise((r) => setTimeout(() => r(good), 80)) };
  const aiSlow = createThemeAiCore({ proFor: () => true, dataDir: dir, themeCore, adapter: slow });
  const s1 = aiSlow.submit('carol', { dataUrl: PNG }, true);
  ok(aiSlow.submit('carol', { dataUrl: PNG }, true).status === 409, 'concurrent job 409');
  ok((await aiSlow.whenDone(s1.json.job.id)).state === 'succeeded', 'slow job done');

  // 无密钥：如实失败，不落主题
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-theme-ai2-'));
  const tc2 = createThemeCore({ dataDir: dir2 });
  const aiOff = createThemeAiCore({ proFor: () => true, dataDir: dir2, themeCore: tc2, adapter: createUnavailableAdapter() });
  ok(aiOff.status('dave', true).aiReady === false, 'unconfigured labelled not ready');
  const off = await aiOff.whenDone(aiOff.submit('dave', { dataUrl: PNG }, true).json.job.id);
  ok(off.state === 'failed' && off.error.code === 'AI_NOT_CONFIGURED', 'unconfigured job fails honestly');
  ok(tc2.viewOf('dave', true).selected === 'classic' && !tc2.viewOf('dave', true).hasAiTheme, 'no theme landed on failure');

  // 适配器试图改核心标：任务失败、旧主题不被覆盖
  const evil = { name: 'evil', configured: true, generate: async () => ({ ...good, coreMarkModified: true }) };
  const aiEvil = createThemeAiCore({ proFor: () => true, dataDir: dir, themeCore, adapter: evil });
  const ev = await aiEvil.whenDone(aiEvil.submit('alice', { dataUrl: PNG }, true).json.job.id);
  ok(ev.state === 'failed' && ev.error.code === 'CORE_MARK_VIOLATION', 'evil adapter rejected');
  ok(themeCore.viewOf('alice', true).theme.iconStyle === done.theme.iconStyle, 'previous ai theme intact');

  // 审核钩子拒绝
  const aiMod = createThemeAiCore({ proFor: () => true, dataDir: dir2, themeCore: tc2, adapter: createMockAdapter(), moderator: async () => ({ ok: false, msg: '违规' }) });
  const mj = await aiMod.whenDone(aiMod.submit('erin', { dataUrl: PNG }, true).json.job.id);
  ok(mj.state === 'failed' && mj.error.code === 'MODERATION_REJECTED', 'moderation hook');

  // HTTP 适配契约（注入 fetch 夹具，非真实通道）
  let seen = null;
  const http = createHttpAdapter({
    endpoint: 'https://example.invalid/gen', apiKey: 'test-key',
    fetchImpl: async (url, opts) => { seen = { url, opts }; return { ok: true, json: async () => good }; },
  });
  ok(http.configured, 'http configured with endpoint+key');
  const aiHttp = createThemeAiCore({ proFor: () => true, dataDir: dir2, themeCore: tc2, adapter: http });
  const hj = await aiHttp.whenDone(aiHttp.submit('frank', { dataUrl: PNG, prompt: '金' }, true).json.job.id);
  ok(hj.state === 'succeeded' && hj.theme.iconStyle === 'neon', 'http adapter chain');
  const sent = JSON.parse(seen.opts.body);
  ok(seen.opts.headers.Authorization === 'Bearer test-key' && sent.coreMark.rule === 'unchanged'
    && sent.coreMark.sha256 === CORE_MARK_SHA256 && sent.image.mime === 'image/png', 'http contract payload');
  ok(!createHttpAdapter({}).configured, 'http unconfigured without key');

  console.log(`theme-ai tests PASS ${n}/${n}`);
})().catch((e) => { console.error(e); process.exit(1); });
