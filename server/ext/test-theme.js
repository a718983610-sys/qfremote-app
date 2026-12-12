'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createThemeCore } = require('./theme-core');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-theme-'));
const core = createThemeCore({ dataDir: dir });
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
// 目录：普通>=3 基于黑白核心、Pro 黑金>=1
assert.ok(core.list(false).filter(t => t.tier === 'normal').length >= 3); n++;
assert.ok(core.list(false).filter(t => t.tier === 'pro' && t.name.includes('黑金')).length >= 1); n++;
ok(core.list(false).find(t => t.id === 'pro-black-gold').locked, 'non-pro locked');
ok(!core.list(true).find(t => t.id === 'pro-black-gold').locked, 'pro unlocked');
// 默认与选择保存
ok(core.viewOf('alice', false).selected === 'classic', 'default classic');
ok(core.select('alice', 'mono-dark', false).status === 200, 'select normal');
ok(core.viewOf('alice', false).selected === 'mono-dark', 'saved');
// Pro 门控与过期降级
ok(core.select('alice', 'pro-black-gold', false).status === 403, 'pro gate');
ok(core.select('alice', 'pro-black-gold', true).status === 200, 'pro select');
ok(core.viewOf('alice', false).selected === 'classic', 'expiry downgrade');
ok(core.select('alice', 'nope', true).status === 400, 'unknown');
// 自定义上传真链路
const png = 'data:image/png;base64,' + Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3]).toString('base64');
ok(core.uploadCustom('alice', png, false).status === 403, 'custom gate');
const up = core.uploadCustom('alice', png, true);
ok(up.status === 200 && up.json.selected === 'custom' && up.json.aiGenerated === false, 'custom upload + ai note');
ok(core.readCustomIcon('alice').mime === 'image/png', 'custom icon read');
ok(core.uploadCustom('alice', 'data:image/png;base64,AAAA', true).status === 400, 'bad sig rejected');
console.log(`theme tests PASS ${n}/${n}`);


// ===== AI 生成主题（2026-12-13 接通）=====
(async () => {
  try {
    const fakeAi = { calls: [], ask(messages) { this.calls.push(messages); return Promise.resolve({ ok: true, text: '```json\n{"name":"深海蓝","mode":"dark","iconStyle":"neon","colors":{"bg":"#050a14","surface":"#0d1b2e","text":"#dfe8f5","accent":"#3aa0ff"}}\n```' }); } };
    // Pro 门控与参数校验
    const g1 = await core.generate('bob', '深海蓝', false, { ai: fakeAi });
    ok(g1.status === 403 && g1.json.code === 'PRO_REQUIRED', 'ai gate');
    const g2 = await core.generate('bob', 'x', true, { ai: fakeAi });
    ok(g2.status === 400 && g2.json.code === 'VALIDATION', 'ai prompt validation');
    const g3 = await core.generate('bob', '深海蓝', true, {});
    ok(g3.status === 502 && g3.json.code === 'AI_UNAVAILABLE', 'ai no channel');
    // 成功生成：解析 markdown 围栏内 JSON、落库、选中、图标 SVG 可读
    const g4 = await core.generate('bob', '深海蓝静谧夜空', true, { ai: fakeAi });
    ok(g4.status === 200 && g4.json.ok === true && g4.json.selected.startsWith('ai-'), 'ai generate ok');
    const t4 = g4.json.theme;
    ok(t4.id.startsWith('ai-') && t4.tier === 'pro-ai' && t4.mode === 'dark' && t4.iconStyle === 'neon'
      && t4.colors.bg === '#050a14' && t4.name === '深海蓝', 'ai theme parsed');
    ok(g4.json.aiGenerated === true && g4.json.aiNote === null, 'ai generated flag');
    const svg = core.aiIconSvgFor('bob', t4.id);
    ok(typeof svg === 'string' && svg.startsWith('<svg') && svg.includes('#3aa0ff'), 'ai icon svg');
    ok(core.aiIconSvgFor('bob', 'ai-nope') === null, 'ai icon unknown rejected');
    ok(core.viewOf('bob', true).selected === t4.id && core.aiThemesOf('bob', true).length === 1, 'ai theme persisted+listed');
    // 过期降级与再选择
    ok(core.viewOf('bob', false).selected === 'classic', 'ai theme pro downgrade');
    ok(core.aiThemesOf('bob', false)[0].locked === true, 'ai theme locked when non-pro');
    ok(core.select('bob', t4.id, false).status === 403, 'ai theme select gated');
    ok(core.select('bob', t4.id, true).status === 200, 'ai theme re-select');
    // 通道失败如实报错，不编造主题
    const dead = { ask() { return Promise.resolve({ ok: false, reason: 'disabled' }); } };
    const gd = await core.generate('carol', '深夜紫', true, { ai: dead });
    ok(gd.status === 502 && gd.json.code === 'AI_UNAVAILABLE', 'ai channel down honest');
    const bad = { ask() { return Promise.resolve({ ok: true, text: '我不知道什么叫主题。' }); } };
    const gb = await core.generate('carol', '深夜紫', true, { ai: bad });
    ok(gb.status === 502 && gb.json.code === 'AI_BAD_RESULT', 'ai bad json honest');
    const badC = { ask() { return Promise.resolve({ ok: true, text: '{"name":"x","mode":"dark","iconStyle":"neon","colors":{"bg":"red","surface":"#fff","text":"#fff","accent":"#fff"}}' }); } };
    const gbc = await core.generate('carol', '深夜紫', true, { ai: badC });
    ok(gbc.status === 502 && gbc.json.code === 'AI_BAD_RESULT', 'ai bad colors honest');
    // 对比度兜底 + 上限淘汰
    const lowC = { ask() { return Promise.resolve({ ok: true, text: '{"name":"灰底灰字","mode":"light","iconStyle":"soft","colors":{"bg":"#ffffff","surface":"#ffffff","text":"#ffffff","accent":"#cccccc"}}' }); } };
    const gl = await core.generate('dave', '灰白', true, { ai: lowC });
    ok(gl.status === 200 && gl.json.theme.colors.text === '#111113', 'contrast fallback');
    for (let i = 0; i < 9; i++) {
      const mk = { ask() { return Promise.resolve({ ok: true, text: `{"name":"批量${i}","mode":"dark","iconStyle":"line","colors":{"bg":"#0a0a0a","surface":"#111111","text":"#eeeeee","accent":"#${(i + 1).toString(16).repeat(6).slice(0, 6)}"}}` }); } };
      await core.generate('dave', '批量', true, { ai: mk });
    }
    ok(core.aiThemesOf('dave', true).length === 8, 'ai theme cap evict');
    // 他人主题不可越权读取
    ok(core.aiIconSvgFor('mallory', t4.id) === null, 'ai icon cross-user rejected');
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`theme tests PASS ${n}/${n}`);
  } catch (e) {
    console.error('FAIL', e && e.message);
    process.exit(1);
  }
})();
