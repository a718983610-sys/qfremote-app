'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAiChannel } = require('./ai-channel');
const messages = [{ role: 'user', content: 'fixture: how to connect a device?' }];
const success = text => ({ ok: true, json: async () => ({ choices: [{ message: { content: text } }] }) });
function channel(fetchImpl, extra = {}) {
  return createAiChannel({ config: { enabled: true, baseUrl: 'https://ai.invalid/v1', models: ['primary', 'backup'] }, readKey: () => 'fake-test-token', fetchImpl, ...extra });
}
test('disabled AI and missing token fall back without network calls', async () => {
  let calls = 0; const fetchImpl = async () => { calls++; return success('unexpected'); };
  assert.equal((await channel(fetchImpl, { config: { enabled: false } }).ask(messages)).reason, 'disabled');
  assert.equal((await channel(fetchImpl, { readKey: () => '' }).ask(messages)).reason, 'no-key');
  assert.equal(calls, 0);
});
test('request carries conversation and primary response is normalized', async () => {
  let sent;
  const ai = channel(async (url, init) => { sent = { url, ...init }; return success('  fixture reply  '); });
  assert.deepEqual(await ai.ask(messages), { ok: true, text: 'fixture reply', model: 'primary' });
  assert.equal(sent.url, 'https://ai.invalid/v1/chat/completions');
  assert.deepEqual(JSON.parse(sent.body), { model: 'primary', messages, stream: false });
});
test('overloaded primary falls back once to backup', async () => {
  const models = [];
  const ai = channel(async (_, init) => { const m = JSON.parse(init.body).model; models.push(m); return m === 'primary' ? { ok: false, status: 429, json: async () => ({ error: { code: 1305 } }) } : success('backup reply'); });
  assert.equal((await ai.ask(messages)).model, 'backup');
  assert.deepEqual(models, ['primary', 'backup']);
});
test('network exceptions do not leak token or upstream error text', async () => {
  let calls = 0;
  const ai = channel(async () => { calls++; throw new Error('fake-test-token upstream-sensitive-body'); });
  const r = await ai.ask(messages);
  assert.deepEqual(r, { ok: false, reason: 'network' }); assert.equal(calls, 2);
  assert.equal(JSON.stringify(r).includes('fake-test-token'), false);
});
test('empty or malformed model response falls back to backup', async () => {
  let calls = 0;
  const ai = channel(async () => ++calls === 1 ? success(' ') : success([{ text: 'part one' }, { text: ' part two' }]));
  assert.equal((await ai.ask(messages)).text, 'part one part two'); assert.equal(calls, 2);
});
test('concurrent asks are FIFO with at most one request in flight', async () => {
  let inflight = 0, max = 0; const order = [];
  const ai = channel(async (_, init) => {
    inflight++; max = Math.max(max, inflight);
    const text = JSON.parse(init.body).messages[0].content; order.push(text);
    await new Promise(resolve => setImmediate(resolve)); inflight--; return success(text);
  });
  const results = await Promise.all(['one', 'two', 'three'].map(content => ai.ask([{ role: 'user', content }])));
  assert.equal(max, 1); assert.deepEqual(order, ['one', 'two', 'three']);
  assert.deepEqual(results.map(r => r.text), order);
});
test('full queue returns fallback immediately and first request still completes', async () => {
  let release;
  const ai = channel(() => new Promise(resolve => { release = () => resolve(success('done')); }), { maxWaiting: 0 });
  const first = ai.ask(messages);
  assert.deepEqual(await ai.ask(messages), { ok: false, reason: 'queue-full' });
  release(); assert.equal((await first).text, 'done');
});
test('hot disable takes effect for the next ask', async () => {
  let enabled = true, calls = 0;
  const ai = channel(async () => { calls++; return success('reply'); }, { config: () => ({ enabled, models: ['primary'] }) });
  assert.equal((await ai.ask(messages)).ok, true); enabled = false;
  assert.equal((await ai.ask(messages)).reason, 'disabled'); assert.equal(calls, 1);
});
