'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createSpeedLog } = require('../server/product-session/speed-marks.cjs');
const { createLightHost } = require('../server/product-session/light-host.cjs');
const { inviteView, INVITE_END_MS } = require('../server/product-session/invite-campaign.cjs');

const root = path.resolve(__dirname, '..');

test('speed marks stay separate and a screenshot is not a first frame', () => {
  let clock = 1000;
  const log = createSpeedLog(() => clock);
  assert.equal(log.mark('firstFeedback', 'status').ok, true);
  clock += 10;
  assert.equal(log.mark('firstFrame', 'rgba').at, 1010);
  clock += 10;
  assert.equal(log.mark('firstInputEcho', 'host-receipt').ok, true);
  clock += 10;
  assert.equal(log.mark('reconnectRecovery', 'same-device').at, 1030);
  const shot = log.mark('firstFrame', 'screenshot');
  assert.equal(shot.ok, false);
  assert.equal(shot.code, 'SCREENSHOT_NOT_DIRECT');
  assert.equal(log.snapshot()[1].source, 'rgba');
  assert.equal(log.mark('firstFrame', 'rgba').duplicate, true);
});

test('the light host has no package and uninstall clears the binding', () => {
  const host = createLightHost();
  assert.equal(host.download().code, 'NOT_OPEN');
  assert.equal(host.download().packageUrl, null);
  assert.equal(host.activate('qh_abcd1234').code, 'NOT_INSTALLED');
  assert.equal(host.install().ok, true);
  assert.equal(host.activate('nope').code, 'BAD_KEY');
  assert.equal(host.activate('qh_abcd1234').state, 'activated');
  assert.equal(host.disable().state, 'disabled');
  assert.equal(host.install().code, 'DISABLED');
  assert.equal(host.uninstall().bound, false);
  assert.equal(host.state(), 'absent');
});

test('the invite campaign closes on the end date and on a bypass', () => {
  assert.equal(inviteView({ now: INVITE_END_MS - 1, kind: 'ordinary' }).message, '普通邀新');
  assert.equal(inviteView({ now: INVITE_END_MS - 1, kind: 'founder' }).message, '星耀创始者');
  assert.equal(inviteView({ now: INVITE_END_MS, kind: 'founder' }).message, '活动已结束');
  assert.equal(inviteView({ now: INVITE_END_MS - 1, kind: 'ordinary', bypass: true }).open, false);
  assert.equal(inviteView({ now: INVITE_END_MS - 1, kind: 'other' }).message, '活动已结束');
});

test('the site entry matches the campaign and does not offer a host download', () => {
  const page = fs.readFileSync(path.join(root, 'website/official/invite/index.html'), 'utf8');
  assert.match(page, /2030-01-01T00:00:00\+08:00/);
  assert.match(page, /活动已结束/);
  assert.match(page, /URLSearchParams/);
  assert.match(page, /轻量被控端暂未开放/);
  assert.equal(/href="[^"]+\.(?:exe|apk|zip)"/i.test(page), false);
  const assets = JSON.parse(fs.readFileSync(path.join(root, 'server/webapp/ASSETS.json'), 'utf8'));
  const viewer = fs.readFileSync(path.join(root, 'server/webapp', assets.files['app.js']), 'utf8');
  assert.equal(viewer.includes("if(source==='screenshot')return false"), true);
  assert.equal(viewer.includes("qfSpeedMark('firstFeedback','status')"), true);
  assert.equal(viewer.includes("qfSpeedMark('firstFrame','rgba')"), true);
  assert.equal(viewer.includes("qfSpeedMark('firstInputEcho','host-receipt')"), true);
  assert.equal(viewer.includes("qfSpeedMark('reconnectRecovery','same-device')"), true);
});

test('the homepage invite entry carries the deadline and site.js removes it after the campaign', () => {
  const home = fs.readFileSync(path.join(root, 'website/official/index.html'), 'utf8');
  const site = fs.readFileSync(path.join(root, 'website/official/assets/site.js'), 'utf8');
  const entry = home.match(/<a\b[^>]*data-invite-entry[^>]*>/);
  assert.ok(entry, 'homepage must expose a dedicated invite campaign entry');
  assert.match(entry[0], /data-invite-end="2030-01-01T00:00:00\+08:00"/);
  assert.match(entry[0], /href="\/invite\/"/);
  assert.match(site, /\[data-invite-entry\]/);
  assert.match(site, /if\(Date\.now\(\)<end\)return;\s*entry\.remove\(\)/);
  assert.match(site, /addEventListener\('pageshow',close\)/);
});

test('the invite entry code keeps the link open before the deadline and removes it at and after the deadline', () => {
  const site = fs.readFileSync(path.join(root, 'website/official/assets/site.js'), 'utf8');
  const marker = site.lastIndexOf('// 邀请活动入口按同一截止时刻');
  assert.ok(marker > 0);
  const start = site.indexOf('(()=>{', marker);
  const close = site.indexOf('\n})();', start);
  assert.ok(start > 0 && close > start);
  const source = site.slice(start, close + '\n})();'.length);
  const end = Date.parse('2030-01-01T00:00:00+08:00');
  function load(now) {
    let removed = false;
    const entry = { getAttribute: () => '2030-01-01T00:00:00+08:00', remove: () => { removed = true; } };
    let pageshow = null;
    let tick = null;
    vm.runInNewContext(source, {
      document: { querySelector: (sel) => sel === '[data-invite-entry]' ? entry : null },
      window: { addEventListener: (name, fn) => { if (name === 'pageshow') pageshow = fn; } },
      Date: class extends Date { static now() { return now; } },
      setInterval: (fn) => { tick = fn; return 1; },
      Number,
    });
    return { removed: () => removed, setNow: (t) => { now = t; }, pageshow: () => pageshow(), tick: () => tick() };
  }
  const before = load(end - 1);
  assert.equal(before.removed(), false);
  before.setNow(end);
  before.tick();
  assert.equal(before.removed(), true);
  const bfcache = load(end - 1);
  bfcache.setNow(end + 60000);
  bfcache.pageshow();
  assert.equal(bfcache.removed(), true);
  const after = load(end);
  assert.equal(after.removed(), true);
});
