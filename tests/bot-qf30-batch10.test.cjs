'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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
