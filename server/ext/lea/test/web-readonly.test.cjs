'use strict';
// Web readonly wiring: JPEG-rect composition to the gateway RGBA contract
// and control-session openReadonly against a fake bridge link. Fixtures are
// solid-colour JPEGs generated with jpeg-js encode (red/blue 64x32,
// green 1024x64); no production data.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {composeWebFrame} = require('../web-readonly-frame');
const {createControlSessions} = require('../control-session');

const RED =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0d' +
  'Hx8fExciJCIeJBweHx4BBQUFBwYHDggIDh4UERQeHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4e' +
  'Hh4eHv/AABEIACAAQAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQEC' +
  'AwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVm' +
  'Z2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq' +
  '8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIy' +
  'gQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SF' +
  'hoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEA' +
  'AhEDEQA/APPa+MP6YCgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgD//2Q==';
const BLUE =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0d' +
  'Hx8fExciJCIeJBweHx4BBQUFBwYHDggIDh4UERQeHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4e' +
  'Hh4eHv/AABEIACAAQAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQEC' +
  'AwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVm' +
  'Z2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq' +
  '8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIy' +
  'gQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SF' +
  'hoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEA' +
  'AhEDEQA/APBa/pg8cKACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKAP8A/9k=';
const WIDE =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxO' +
  'UlNSMj5aYVpQYEpRUk8BDg4OExETJhUVJk81LTVPT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09P' +
  'T09PT//AABEIAEAEAAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQEC' +
  'AwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVm' +
  'Z2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq' +
  '8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIy' +
  'gQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SF' +
  'hoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEA' +
  'AhEDEQA/AK1eceCFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAF' +
  'ABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFAB' +
  'QAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQA' +
  'UAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUA' +
  'FABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFA' +
  'BQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQ' +
  'AUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAU' +
  'AFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAF' +
  'ABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFAB' +
  'QAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQA' +
  'UAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUA' +
  'FABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFA' +
  'BQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQ' +
  'AUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAU' +
  'AFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAF' +
  'ABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFAB' +
  'QAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQA' +
  'UAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUA' +
  'FABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFA' +
  'BQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQ' +
  'AUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAU' +
  'AFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAF' +
  'ABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFAB' +
  'QAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQA' +
  'UAf/2Q==';

function frame(seq, rects, width = 64, height = 64) {
  return {seq, width, height, complete: true, current: true, rects};
}
const twoRects = () => [
  {x: 0, y: 0, w: 64, h: 32, jpegBase64: RED},
  {x: 0, y: 32, w: 64, h: 32, jpegBase64: BLUE},
];

test('compose: ordered rects blit to full RGBA', () => {
  const out = composeWebFrame(frame(7, twoRects()));
  assert.equal(out.width, 64); assert.equal(out.height, 64);
  assert.equal(out.rgba.length, 64 * 64 * 4);
  const top = [...out.rgba.subarray(0, 3)];
  const bottom = [...out.rgba.subarray((63 * 64) * 4, (63 * 64) * 4 + 3)];
  assert.ok(top[0] > 180 && top[2] < 80, 'top red ' + top);
  assert.ok(bottom[2] > 180 && bottom[0] < 80, 'bottom blue ' + bottom);
});

test('compose: incomplete coverage and bad jpeg throw, never fake', () => {
  assert.throws(() => composeWebFrame(frame(1, [twoRects()[0]])),
    /WEB_FRAME_INCOMPLETE/);
  assert.throws(() => composeWebFrame(frame(1, [
    {x: 0, y: 0, w: 64, h: 64, jpegBase64: Buffer.from('nope').toString('base64')},
  ])), /WEB_FRAME_DECODE/);
  assert.throws(() => composeWebFrame(frame(1, [
    {x: 0, y: 0, w: 65, h: 64, jpegBase64: RED},
  ])), /WEB_FRAME_INVALID/);
});

test('compose: oversize screen downscales into 960x540', () => {
  const out = composeWebFrame(frame(3,
    [{x: 0, y: 0, w: 1024, h: 64, jpegBase64: WIDE}], 1024, 64));
  assert.equal(out.width, 960); assert.equal(out.height, 60);
  assert.equal(out.rgba.length, 960 * 60 * 4);
  assert.ok(out.rgba[1] > 100, 'green channel survives');
});

function fakeControls({permissionOk = true, bound = true} = {}) {
  let seq = 0;
  const calls = {open: 0, frame: 0, close: 0, renew: 0};
  const binding = {account: 'alice', nodeId: 'node//dev1',
    keyId: 'web:alice', deviceId: 'd'.repeat(64), tokenId: 'lea_x',
    token: 'lea_x.' + 'a'.repeat(64)};
  const link = {
    resolve: (account, nodeId, keyId, existing) =>
      bound && account === 'alice' && nodeId === 'node//dev1' &&
      keyId === 'web:alice' ? (existing || binding) : null,
    open: async () => { calls.open += 1;
      return {status: 200, json: {sessionId: 'sess_' + '1'.repeat(16)}}; },
    frame: async (s, after) => { calls.frame += 1;
      if (after >= seq && seq > 0) return {status: 200, json: {unchanged: true}};
      seq += 1;
      return {status: 200, json: {frame: frame(seq, twoRects())}}; },
    close: async () => { calls.close += 1; return {status: 200, json: {}}; },
    lease: async () => ({status: 200, json: {}}),
    renew: () => { calls.renew += 1; },
  };
  const controls = createControlSessions({
    core: {bareNodeId: (id) => String(id).replace(/^node\/\//, '')},
    link,
    permissionStore: {
      get: () => ({settings: {master: permissionOk}}),
      check: () => ({ok: permissionOk}),
    },
    permissionFor: () => permissionOk
      ? {ok: true} : {ok: false, status: 403, code: 'QFR_PERMISSION_OFF'},
    issueTicket: () => null, publish: () => {}, sendJson: () => {},
  });
  return {controls, calls};
}

test('openReadonly: real frames, increasing sequence, close releases', async () => {
  const {controls, calls} = fakeControls();
  const stream = await controls.openReadonly(
    {username: 'alice', leaDeviceId: 'dev1', channel: 'snapshot'});
  const first = await stream.next();
  assert.equal(first.generation, 1);
  assert.match(first.relayId, /^[0-9a-f]{32}$/);
  assert.equal(first.sequence, 1);
  assert.equal(first.width, 64); assert.equal(first.height, 64);
  assert.equal(first.rgba.length, 64 * 64 * 4);
  const second = await stream.next();
  assert.equal(second.sequence, 2);
  assert.equal(second.relayId, first.relayId);
  await stream.close();
  assert.equal(calls.open, 1); assert.equal(calls.close, 1);
  assert.equal(await stream.next(), null);
});

test('openReadonly: permission off and unbound device refuse honestly', async () => {
  const off = fakeControls({permissionOk: false});
  await assert.rejects(
    off.controls.openReadonly({username: 'alice', leaDeviceId: 'dev1'}),
    (e) => e.publicFailure && e.publicFailure.code === 'QFR_PERMISSION_OFF');
  const unbound = fakeControls({bound: false});
  await assert.rejects(
    unbound.controls.openReadonly({username: 'alice', leaDeviceId: 'dev1'}),
    (e) => e.publicFailure && e.publicFailure.code === 'QFR_BRIDGE_NOT_BOUND');
});
