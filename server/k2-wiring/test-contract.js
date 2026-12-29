'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createLicenseCore } = require('../ext/license-core');
const { createStore } = require('../friends/support/support-store');
const { createAiChannel } = require('../friends/support/ai-channel');
const { createK2Wiring } = require('./');
// Use current wall-clock time as fixture baseline so frozen license-core.js save()/writeMirror() does not reap d7 keys as past-dated.
const NOW = Date.now();
const QUESTION = 'zzzzqqqqxxxx';
const success = text => ({ ok: true, json: async () => ({ choices: [{ message: { content: text } }] }) });

function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-k2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ledger = path.join(dir, 'license'); fs.mkdirSync(ledger);
  fs.writeFileSync(path.join(ledger, 'config.json'), JSON.stringify({ shadow: false }));
  const coreOptions = { dir: ledger, mirrorFile: path.join(dir, 'mirror', 'status.json') };
  let core = createLicenseCore({ ...coreOptions, allowEmptyState: true }); core.save();
  let store = createStore(path.join(dir, 'support'));
  const alice = Object.freeze({ authenticatedContext: 'alice' });
  const bob = Object.freeze({ authenticatedContext: 'bob' });
  const identities = new Map([[alice, { username: 'alice001' }], [bob, { username: 'bob00001' }]]);
  let now = NOW, calls = [];
  const channel = createAiChannel({
    config: options.config || { enabled: true, baseUrl: 'https://ai.invalid/v1', models: ['primary', 'backup'] },
    readKey: options.readKey || (() => 'synthetic-k2-token'), timeoutMs: 30,
    maxWaiting: options.maxWaiting,
    fetchImpl: async (url, init) => {
      calls.push({ url, payload: JSON.parse(init.body) });
      return options.fetchImpl ? options.fetchImpl(url, init) : success('fixture AI reply');
    }
  });
  const make = () => createK2Wiring({ licenseCore: core, store, aiChannel: options.noAi ? null : channel,
    resolvePrincipal: context => identities.get(context), clock: () => now });
  let wiring = make();
  return { dir, ledger, alice, bob, identities, calls, channel,
    get core() { return core; }, get store() { return store; }, get wiring() { return wiring; },
    paid(user = 'alice001', source = 'paid') {
      const key = core.issueKey(user, 'd7', source, now); core.activateKey(key, now); core.save(); return key;
    },
    time(value) { now = value; },
    restart() { core = createLicenseCore(coreOptions); store = createStore(path.join(dir, 'support')); wiring = make(); }
  };
}

test('construction requires explicit authority, identity resolver and store', () => {
  assert.throws(() => createK2Wiring(), /authoritative/);
  assert.throws(() => createK2Wiring({ licenseCore: { evaluate() {}, buildStatusView() {} } }), /resolver/);
});
test('anonymous or request-body identity cannot reach authority, store or AI', async t => {
  const f = fixture(t);
  const evaluate = t.mock.method(f.core, 'evaluate', () => { throw Error('must not be called'); });
  assert.equal((await f.wiring.authorize({ username: 'alice001' }, { channel: 'software', pro: true })).code, 'UNAUTHENTICATED');
  assert.equal((await f.wiring.openSession(null, { channel: 'software' })).code, 'UNAUTHENTICATED');
  assert.equal((await f.wiring.reply(null, { text: QUESTION })).code, 'UNAUTHENTICATED');
  assert.equal(evaluate.mock.callCount(), 0); assert.equal(f.calls.length, 0);
  assert.equal(Object.keys(f.store.allSessions()).length, 0);
});
test('caller identity overrides forged body username and membership claims', async t => {
  const f = fixture(t); f.paid();
  const result = await f.wiring.authorize(f.bob, { channel: 'web', username: 'alice001', member: true, pro: true, allow: true });
  assert.equal(result.subject, 'bob00001'); assert.equal(result.allowed, false); assert.equal(result.code, 'G1');
});
test('unactivated purchase remains G1', async t => {
  const f = fixture(t); f.core.issueKey('alice001', 'd7', 'paid', NOW);
  const result = await f.wiring.authorize(f.alice, { channel: 'software' });
  assert.equal(result.allowed, false); assert.equal(result.code, 'G1');
});
test('activated paid license permits existing software and web channels without exposing raw key', async t => {
  const f = fixture(t); const key = f.paid();
  for (const channel of ['software', 'web']) {
    const result = await f.wiring.authorize(f.alice, { channel });
    assert.equal(result.allowed, true); assert.equal(result.code, 'OK');
    assert.equal(JSON.stringify(result).includes(key.str), false);
  }
});
test('deleted qfclash channel is rejected as bad request', async t => {
  const f = fixture(t); f.paid();
  const result = await f.wiring.authorize(f.alice, { channel: 'qfclash' });
  assert.equal(result.available, false); assert.equal(result.allowed, false); assert.equal(result.code, 'BAD_REQUEST');
});
test('free-source license grants software but not paid-only web entitlement', async t => {
  const f = fixture(t); f.paid('alice001', 'points');
  assert.equal((await f.wiring.authorize(f.alice, { channel: 'software' })).allowed, true);
  const web = await f.wiring.authorize(f.alice, { channel: 'web' });
  assert.equal(web.allowed, false); assert.equal(web.code, 'G4');
});
// 判据统一登记（X2 第七轮 §2 末，2026-12-13）：旧断言要求试用在期网页
// 放行，与现行规则冲突（终审确认不改产品、改旧判据）。现行规则：试用
// 在期软件端允许、网页远控 G4 拒绝（须真实付费资格，试用/积分 Pro 不
// 赋予付费网页资格）；72 小时到点后 G2。普通 2+2、Pro 不限由上方名额
// 两测覆盖。与 ext/test-trial-web-gate.js 四断言同一口径。
test('real trial permits software, denies web with G4, and expires at exact 72-hour boundary with G2', async t => {
  const f = fixture(t); f.core.registerSuccess('alice001', '', '', NOW);
  f.time(NOW + 72 * 3600000 - 1);
  const softwareBefore = await f.wiring.authorize(f.alice, { channel: 'software' });
  assert.equal(softwareBefore.allowed, true); assert.equal(softwareBefore.code, 'OK');
  // 注册试用钥在 gateKeys 内，软件放行不带 trial 标记；试用身份由下方
  // 网页 G4 的 trial:true 证明（与 trial-web 四断言的窗内账号形状不同）。
  const webBefore = await f.wiring.authorize(f.alice, { channel: 'web' });
  assert.equal(webBefore.allowed, false); assert.equal(webBefore.code, 'G4');
  assert.equal(webBefore.trial, true);
  f.time(NOW + 72 * 3600000);
  const webExpired = await f.wiring.authorize(f.alice, { channel: 'web' });
  assert.equal(webExpired.allowed, false); assert.equal(webExpired.code, 'G2');
  const softwareExpired = await f.wiring.authorize(f.alice, { channel: 'software' });
  assert.equal(softwareExpired.allowed, false); assert.equal(softwareExpired.code, 'G2');
});
test('expired paid license is denied by authority, not local tier computation', async t => {
  const f = fixture(t); f.paid(); f.time(NOW + 7 * 86400000);
  const result = await f.wiring.authorize(f.alice, { channel: 'software' });
  assert.equal(result.allowed, false); assert.equal(result.code, 'G5');
});
test('ban takes precedence over paid membership', async t => {
  const f = fixture(t); f.paid();
  f.core.applyBan({ targetType: 'account', target: 'alice001', code: 'B9', permanent: true }, NOW);
  assert.equal((await f.wiring.authorize(f.alice, { channel: 'software' })).code, 'BAN_PERM');
});
test('real authority reserves ordinary two PC and two mobile slots, repeats use no extra slot', async t => {
  const f = fixture(t); f.paid();
  const ask = (deviceCode, platform) => f.wiring.authorize(f.alice, { channel: 'software', deviceCode, platform });
  assert.equal((await ask('fixture-pc-a', 'pc')).allowed, true);
  assert.equal((await ask('fixture-pc-b', 'pc')).allowed, true);
  assert.equal((await ask('fixture-pc-a', 'pc')).slotAlready, true);
  assert.equal((await ask('fixture-pc-c', 'pc')).code, 'G3');
  assert.equal((await ask('fixture-mobile-a', 'mobile')).allowed, true);
  assert.equal((await ask('fixture-mobile-b', 'mobile')).allowed, true);
  assert.equal((await ask('fixture-mobile-a', 'mobile')).slotAlready, true);
  assert.equal((await ask('fixture-mobile-c', 'mobile')).code, 'G3');
});
test('existing Pro authority permits more than ordinary caps and reports unlimited slots', async t => {
  const f = fixture(t); f.paid();
  // Existing isolated ledger API; no new plan, payment or production route.
  f.core.grantPro('alice001', 'pro7', 'paid', NOW, { orderId: 'synthetic-k2-pro' });
  for (const platform of ['pc', 'mobile']) {
    for (let i = 0; i < 5; i++) {
      const result = await f.wiring.authorize(f.alice, { channel: 'software', deviceCode: `fixture-pro-${platform}-${i}`, platform });
      assert.equal(result.allowed, true, `${platform} slot ${i + 1}`);
    }
  }
  const view = f.core.buildStatusView('alice001', NOW);
  assert.equal(view.entitlement.proActive, true);
  assert.equal(view.slots.pcMax, null);
  assert.equal(view.slots.mobileMax, null);
});
test('unsupported channel, Pro and incomplete/ambiguous device context cannot fall through', async t => {
  const f = fixture(t); f.paid();
  const evaluate = t.mock.method(f.core, 'evaluate', () => { throw Error('must not be called'); });
  for (const request of [{ channel: 'pro' }, { channel: 'anything' }, { channel: 'software', deviceCode: 'pc' },
    { channel: 'software', deviceCode: 'phone', platform: 'ios' }, { channel: 'web', deviceCode: 'pc', platform: 'pc' }]) {
    assert.equal((await f.wiring.authorize(f.alice, request)).code, 'BAD_REQUEST');
  }
  assert.equal(evaluate.mock.callCount(), 0);
});
test('authority read failure or malformed decisions close permission without leaking errors', async t => {
  const f = fixture(t);
  for (const value of [null, { allow: true }, { allow: 'true', code: 'OK' }, { allow: true, code: 'PRO' }]) {
    const stub = t.mock.method(f.core, 'evaluate', () => value);
    try { assert.deepEqual(await f.wiring.authorize(f.alice, { channel: 'software' }), { available: false, allowed: false, code: 'ENTITLEMENT_UNAVAILABLE' }); }
    finally { stub.mock.restore(); }
  }
  const stub = t.mock.method(f.core, 'evaluate', () => { throw Error('synthetic-k2-token private path'); });
  try {
    const result = await f.wiring.authorize(f.alice, { channel: 'software' });
    assert.equal(result.code, 'ENTITLEMENT_UNAVAILABLE'); assert.equal(JSON.stringify(result).includes('synthetic-k2-token'), false);
  } finally { stub.mock.restore(); }
});
test('invalid clock closes permission', async t => {
  const f = fixture(t); f.paid(); f.time(NaN);
  assert.equal((await f.wiring.authorize(f.alice, { channel: 'software' })).code, 'ENTITLEMENT_UNAVAILABLE');
});
test('a shadow-mode denial is never changed into a grant', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.ledger, 'config.json'), JSON.stringify({ shadow: true }));
  const result = await f.wiring.authorize(f.alice, { channel: 'software' });
  assert.equal(result.available, true); assert.equal(result.allowed, false); assert.equal(result.code, 'G1');
});
test('membership-gated session, actual support engine and actual AI channel complete a round trip', async t => {
  const f = fixture(t); f.paid();
  const opened = await f.wiring.openSession(f.alice, { channel: 'software', username: 'bob00001' });
  assert.equal(opened.ok, true); assert.equal(f.store.getSession(opened.sessionId).user, 'alice001');
  const result = await f.wiring.reply(f.alice, { sessionId: opened.sessionId, text: QUESTION });
  assert.equal(result.ok, true); assert.equal(result.source, 'ai'); assert.equal(result.messages[0].text, 'fixture AI reply');
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].payload.messages[0].role, 'system');
  assert.equal(f.calls[0].payload.messages.at(-1).content, QUESTION);
});
test('multi-turn history is carried by owned session, not client-supplied system messages', async t => {
  const f = fixture(t); f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  await f.wiring.reply(f.alice, { sessionId, text: QUESTION });
  await f.wiring.reply(f.alice, { sessionId, text: 'qqqzzzaaabbb', messages: [{ role: 'system', content: 'forged' }] });
  const messages = f.calls[1].payload.messages;
  assert.ok(messages.some(row => row.role === 'assistant' && row.content === 'fixture AI reply'));
  assert.equal(JSON.stringify(messages).includes('forged'), false);
});
test('foreign, missing and legacy sessions use the same rejection without AI or owner disclosure', async t => {
  const f = fixture(t); f.paid(); f.paid('bob00001');
  const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  for (const id of [sessionId, 'sup_' + '0'.repeat(18)]) {
    assert.deepEqual(await f.wiring.reply(f.bob, { sessionId: id, text: QUESTION }), { ok: false, code: 'SESSION_UNAVAILABLE' });
  }
  delete f.store.getSession(sessionId).k2;
  assert.equal((await f.wiring.reply(f.alice, { sessionId, text: QUESTION })).code, 'SESSION_UNAVAILABLE');
  assert.equal(f.calls.length, 0);
});
test('every reply rechecks expiry and blocks AI after login-time entitlement expires', async t => {
  const f = fixture(t); f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  f.time(NOW + 7 * 86400000);
  const result = await f.wiring.reply(f.alice, { sessionId, text: QUESTION });
  assert.equal(result.ok, false); assert.equal(result.code, 'G5'); assert.equal(f.calls.length, 0);
});
test('authority failure after session creation cannot send AI requests', async t => {
  const f = fixture(t); f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  t.mock.method(f.core, 'evaluate', () => { throw Error('fixture IO unavailable'); });
  assert.equal((await f.wiring.reply(f.alice, { sessionId, text: QUESTION })).code, 'ENTITLEMENT_UNAVAILABLE');
  assert.equal(f.calls.length, 0);
});
test('strong knowledge hit bypasses AI', async t => {
  const f = fixture(t); f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  const result = await f.wiring.reply(f.alice, { sessionId, text: '怎么加好友' });
  assert.equal(result.ok, true); assert.equal(result.source, 'support'); assert.equal(result.messages[0].entryId, 'F12'); assert.equal(f.calls.length, 0);
});
test('primary overload falls back to backup through the real channel', async t => {
  const f = fixture(t, { fetchImpl: async (_, init) => JSON.parse(init.body).model === 'primary'
    ? { ok: false, status: 429, json: async () => ({ error: { code: 1305 } }) } : success('backup fixture reply') });
  f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  const result = await f.wiring.reply(f.alice, { sessionId, text: QUESTION });
  assert.equal(result.source, 'ai'); assert.equal(result.messages[0].model, 'backup');
  assert.deepEqual(f.calls.map(row => row.payload.model), ['primary', 'backup']);
});
test('failed upstream falls back to support without leaking credentials or error bodies', async t => {
  const f = fixture(t, { fetchImpl: async () => { throw Error('synthetic-k2-token upstream-private'); } });
  f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  const result = await f.wiring.reply(f.alice, { sessionId, text: QUESTION });
  assert.equal(result.ok, true); assert.equal(result.source, 'support'); assert.equal(f.calls.length, 2);
  assert.equal(JSON.stringify(result).includes('synthetic-k2-token'), false); assert.equal(JSON.stringify(result).includes('upstream-private'), false);
});
for (const [name, options] of [['disabled', { config: { enabled: false } }], ['no key', { readKey: () => '' }], ['explicit null AI', { noAi: true }]]) {
  test(name + ' retains support fallback with zero upstream calls', async t => {
    const f = fixture(t, options); f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
    const result = await f.wiring.reply(f.alice, { sessionId, text: QUESTION });
    assert.equal(result.ok, true); assert.equal(result.source, 'support'); assert.equal(f.calls.length, 0);
  });
}
test('restart keeps session ownership and uses the reloaded real entitlement ledger', async t => {
  const f = fixture(t); f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  await f.wiring.reply(f.alice, { sessionId, text: QUESTION }); f.restart();
  assert.equal((await f.wiring.reply(f.bob, { sessionId, text: QUESTION })).code, 'SESSION_UNAVAILABLE');
  assert.equal((await f.wiring.reply(f.alice, { sessionId, text: 'zzqqxx second' })).ok, true);
});
test('same-session overlap is rejected while distinct sessions share real AI single flight', async t => {
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const f = fixture(t, { maxWaiting: 0, fetchImpl: () => new Promise(resolve => { release = () => resolve(success('released')); entered(); }) });
  f.paid(); const a = await f.wiring.openSession(f.alice, { channel: 'software' });
  const b = await f.wiring.openSession(f.alice, { channel: 'software' });
  const pending = f.wiring.reply(f.alice, { sessionId: a.sessionId, text: QUESTION }); await started;
  assert.equal((await f.wiring.reply(f.alice, { sessionId: a.sessionId, text: QUESTION })).code, 'SESSION_BUSY');
  const fallback = await f.wiring.reply(f.alice, { sessionId: b.sessionId, text: QUESTION });
  assert.equal(fallback.source, 'support'); assert.equal(f.calls.length, 1);
  release(); assert.equal((await pending).source, 'ai');
});
test('support storage failure has a fixed response and releases busy state', async t => {
  const f = fixture(t); f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  const stub = t.mock.method(f.store, 'appendMessage', () => { throw Error('synthetic private disk path'); });
  try { assert.deepEqual(await f.wiring.reply(f.alice, { sessionId, text: QUESTION }), { ok: false, code: 'SUPPORT_UNAVAILABLE' }); }
  finally { stub.mock.restore(); }
  assert.equal((await f.wiring.reply(f.alice, { sessionId, text: QUESTION })).ok, true);
});
test('oversized prompts and hardware-bearing AI session opens are rejected before AI', async t => {
  const f = fixture(t); f.paid();
  assert.equal((await f.wiring.openSession(f.alice, { channel: 'software', deviceCode: 'pc', platform: 'pc' })).code, 'BAD_REQUEST');
  const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  for (const text of ['', ' ', 'a'.repeat(2001)]) assert.equal((await f.wiring.reply(f.alice, { sessionId, text })).code, 'BAD_REQUEST');
  assert.equal(f.calls.length, 0);
});
test('own license status is read from actual authority and masked without an AI request', async t => {
  const f = fixture(t); const key = f.paid();
  const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  const read = t.mock.method(f.core, 'buildStatusView');
  const result = await f.wiring.reply(f.alice, { sessionId, text: '我的密钥到期了吗', username: 'bob00001' });
  assert.equal(result.ok, true); assert.equal(result.source, 'support');
  assert.equal(read.mock.calls[0].arguments[0], 'alice001');
  assert.ok(result.messages[0].text.includes('账户状态：'));
  assert.equal(JSON.stringify(result).includes(key.str), false); assert.equal(f.calls.length, 0);
});
test('status read failure is reported as unavailable rather than invented membership facts', async t => {
  const f = fixture(t); f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  t.mock.method(f.core, 'buildStatusView', () => { throw Error('private synthetic detail'); });
  const result = await f.wiring.reply(f.alice, { sessionId, text: '我的密钥到期了吗' });
  assert.equal(result.ok, true); assert.match(result.messages[0].text, /当前暂时无法读取/);
  assert.equal(JSON.stringify(result).includes('private synthetic detail'), false); assert.equal(f.calls.length, 0);
});
test('ban applied after opening a session blocks the next AI request', async t => {
  const f = fixture(t); f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  f.core.applyBan({ targetType: 'account', target: 'alice001', code: 'B9', permanent: true }, NOW + 1);
  const result = await f.wiring.reply(f.alice, { sessionId, text: QUESTION });
  assert.equal(result.ok, false); assert.equal(result.code, 'BAN_PERM'); assert.equal(f.calls.length, 0);
});
test('real channel timeout closes both attempts and returns support fallback', async t => {
  const f = fixture(t, { fetchImpl: (_, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('synthetic timeout'), { name: 'AbortError' })), { once: true });
  }) });
  f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  const result = await f.wiring.reply(f.alice, { sessionId, text: QUESTION });
  assert.equal(result.ok, true); assert.equal(result.source, 'support'); assert.equal(f.calls.length, 2);
});
test('conversation channel is bound at creation and cannot be changed by message body', async t => {
  const f = fixture(t); f.paid(); const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'software' });
  const result = await f.wiring.reply(f.alice, { sessionId, text: QUESTION, channel: 'pro', pro: true });
  assert.equal(result.ok, true); assert.equal(result.entitlement.channel, 'software');
  assert.equal(Object.hasOwn(result.entitlement, 'pro'), false);
});

test('provider outage retains the ordinary human ticket path and persists it locally', async t => {
  const f = fixture(t, { fetchImpl: async () => { throw new Error('isolated provider outage'); } });
  f.paid();
  const { sessionId } = await f.wiring.openSession(f.alice, { channel: 'web' });
  const send = text => f.wiring.reply(f.alice, { sessionId, text });
  const down = await send(QUESTION);
  assert.equal(down.source, 'support');
  const attempts = f.calls.length;
  assert.equal(attempts, 2);
  let handoff = await send('转人工 帮忙核对测试问题');
  if (handoff.messages[0].kind === 'handoff-guide') handoff = await send('转人工 帮忙核对测试问题');
  assert.equal(handoff.messages[0].kind, 'handoff-done');
  const id = handoff.messages[0].ticketId;
  assert.ok(id);
  f.restart();
  const after = await f.wiring.reply(f.alice, { sessionId, text: '补充测试说明' });
  assert.equal(after.messages[0].kind, 'ticket-note');
  assert.equal(after.messages[0].ticketId, id);
  assert.equal(f.calls.length, attempts);
});
