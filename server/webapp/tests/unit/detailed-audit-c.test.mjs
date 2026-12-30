// 详版实查线 C（界面文案/图标主题/官网）改字级守卫：定稿文案逐字、动效参数、命名。
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const home = read('website/official/index.html');
assert.match(home, /<h1(?:\s[^>]*)?>随时连接你的电脑<\/h1>/, 'H1 文案允许焦点与无障碍属性');
assert.ok(home.includes('通过 Windows 或 Android 客户端远程查看和操作自己的电脑。开通付费权益后，也可通过浏览器访问网页版。'), '副文案定稿逐字');
assert.ok(home.includes('<span>下载 Windows 版</span>'), '主按钮定稿');
assert.ok(home.includes('href="/features/"') && home.includes('<span>查看产品功能</span>'), '次按钮定稿');
assert.ok(!home.toLowerCase().includes('2470e0'), '官网零品牌蓝');
assert.ok(!/端到端|E2EE|28ms|128 次/.test(home), '禁用宣称零命中');

const topic = read('website/official/3.0/index.html');
assert.ok(topic.includes('3.0 尚未正式发布。下载地址、文件名、文件大小及 SHA-256 将在正式放行后统一发布。'), 'B3 定稿句逐字');
assert.ok(!topic.includes('不是产品实拍') && !topic.includes('发布后补入'), '17图入位后过时句清零');

const changelog = read('website/official/changelog/index.html');
// 11-24/B3: the published history contains issued versions only. Pre-release
// information must not turn into a release record or an Apple timing claim.
const page = new JSDOM(changelog).window.document;
const released = Array.from(page.querySelectorAll('article.log-entry'), e => e.id);
assert.equal(new Set(released).size, released.length, 'one entry per release');
assert.equal(released.length, 18, 'all approved historic entries retained');
assert.equal(released[0], 'v2-4-4', 'latest published entry remains 2.4.4');
assert.ok(!released.includes('v3-0-0'), 'unreleased 3.0 is not a historical entry');
const preview = page.querySelector('aside#v3-0-0[aria-label="3.0 预告"]');
assert.match(preview.querySelector('p').textContent, /^3\.0 尚未正式发布.*正式更新记录将在发布后提供。/, 'separate status with no release claim');
assert.doesNotMatch(changelog, /苹果端（iPhone \/ iPad）(?:同步|随后)推出/, 'no unapproved Apple timing in published history');
const download = read('website/official/download/index.html');
assert.ok(download.includes('<a href="/changelog/#v3-0-0">查看发布状态</a>'), 'download card describes the link as status');

const css = read('website/official/assets/site.css');
assert.ok(css.includes('850ms'), 'Pro 扫光 850ms');
assert.ok(css.includes('.18s'), '全站过渡 180ms');
assert.ok(!css.toLowerCase().includes('2470e0'), '官网 CSS 零品牌蓝');

const assets = JSON.parse(read('server/webapp/ASSETS.json'));
const app = read('server/webapp/' + assets.files['app.js']);
assert.ok(app.includes('QFRemote 积分商城'), '积分商城命名');
assert.ok(!app.includes('积分与福利中心'), '旧命名清零');

console.log('detailed-audit-c: all assertions passed');
