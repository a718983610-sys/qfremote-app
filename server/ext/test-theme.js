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
