// 「我的文件」整页自动缩小修复回归（2026-12-13 站长截图）：
// 待接收/我发出的/传输记录/录像行文本列此前是裸 span，无 min-width:0、无断行，
// 长无空格文件名把行撑出视口，iOS Safari 整页收缩缩放（390px 视口实测 docScrollW 456）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const assets = JSON.parse(fs.readFileSync(path.join(dir, 'ASSETS.json'), 'utf8')).files;
const app = fs.readFileSync(path.join(dir, assets['app.js']), 'utf8');
const css = fs.readFileSync(path.join(dir, assets['app.css']), 'utf8');

test('files-zoom: .dev 裸文本列可收缩且长名断行', () => {
  assert.match(css, /\.dev>span:not\(\.devic\):not\(\.ops\):not\(\.pill\)\{flex:1;min-width:0;overflow-wrap:anywhere\}/);
  assert.match(css, /\.dev b,\.dev small\{overflow-wrap:anywhere\}/);
});

test('files-zoom: 文件、录像、邀请的旧行和新列表均可收缩', () => {
  assert.equal((app.match(/devic">\$\{ic\('file'\)\}<\/span><span class="devtx">/g) || []).length, 2);
  assert.match(app, /devic">\$\{ic\('monitor'\)\}<\/span><span class="devtx"><b>\$\{esc\(v\.sessionId/);
  assert.match(app, /class="file-info"><b>旧会话邀请/);
  assert.match(app, /class="file-info"><b>\$\{esc\(f\.filename\)/);
  assert.match(css, /\.file-row\{[^}]*minmax\(0,1fr\)/);
  assert.match(css, /\.file-info\{[^}]*min-width:0;overflow-wrap:anywhere/);
  assert.doesNotMatch(app, /devic">\$\{ic\('file'\)\}<\/span><span><b>/);
});
