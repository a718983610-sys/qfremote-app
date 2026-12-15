'use strict';
// 内置 AI 客服链的本地门禁。不连生产模型，不读真实密钥。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createStore } = require('./support-store');
const { createEngine, buildAiSystemPrompt, RULES_231 } = require('./support');
const { createSupportRouter } = require('./http-router');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-builtin-ai-'));
  return { dir, store: createStore(dir) };
}

test('试用网页版按 3.0 口径回答，不把试用说成已含网页远控', async () => {
  const { store } = fixture();
  const engine = createEngine({ store, providers: {} });
  const session = engine.newSession('anon', null);
  const rows = await engine.handleText(session, '网页版为什么打不开');
  const paraphrased = await engine.handleText(engine.newSession('anon', null), '试用可以远程控制网页版吗');
  const paraText = paraphrased.map(r => r.text).join('\n');
  assert.equal(paraphrased[0].entryId, 'F23');
  assert.match(paraText, /不含网页版远程控制/);
  assert.doesNotMatch(paraText, /选择远程桌面即可进入控制画面/);
  const text = rows.map(r => r.text).join('\n');
  assert.match(text, /不含网页版远程控制/);
  assert.doesNotMatch(text, /网页版均可使用|都可以使用网页版|免费试用期间可以登录网页版/);
  assert.equal(rows.some(r => r.kind === 'ai'), false);
  assert.doesNotMatch(RULES_231, /网页版均可使用|试用期内亦可使用/);
  assert.doesNotMatch(buildAiSystemPrompt(session), /网页版均可使用/);
});

test('候选耗尽只给转人工入口，不宣称已经建单', async () => {
  const { store } = fixture();
  const engine = createEngine({ store, providers: {} });
  const session = engine.newSession('user', 'alice');
  store.putSession(session);
  await engine.handleText(session, '连不上');
  let last = null;
  for (let i = 0; i < 8; i++) {
    last = await engine.handleText(session, '不是这个');
    if (last[0].kind === 'handoff-offer') break;
  }
  assert.equal(last[0].kind, 'handoff-offer');
  assert.equal(last[0].ticketId, undefined);
  assert.match(last[0].text, /尚未建立工单/);
  assert.doesNotMatch(last[0].text, /现为您转交人工/);
  assert.equal(Object.keys(store.allTickets()).length, 0);
});

test('敏感片段不进入模型请求、会话留痕或答复', async () => {
  const { dir, store } = fixture();
  const seen = [];
  const engine = createEngine({
    store,
    providers: {},
    aiChannel: {
      enabled: () => true,
      ask: async (messages) => {
        seen.push(JSON.stringify(messages));
        return { ok: true, text: '不应被采用', model: 'stub-model' };
      }
    }
  });
  const session = engine.newSession('user', 'alice');
  const marker = 'QFSECRET-MARKER-7491';
  const rows = await engine.handleText(session, '随便聊聊 ' + marker);
  const joined = rows.map(r => r.text).join('\n');
  assert.equal(seen.length, 0);
  assert.equal(joined.includes(marker), false);
  assert.equal(rows[0].kind, 'notice');
  const log = fs.readFileSync(path.join(dir, 'support-messages.jsonl'), 'utf8');
  assert.equal(log.includes(marker), false);
  assert.match(log, /\[已省略\]/);
});

test('切到另一个登录身份后不能读走原会话的工单', async () => {
  const { store } = fixture();
  const engine = createEngine({ store, providers: {} });
  const router = createSupportRouter({
    engine, store,
    authenticate: req => req.headers['x-test-user'] || null,
    authenticateAdmin: () => false
  });
  const server = http.createServer((req, res) => {
    router(req, res).then(handled => { if (!handled) { res.writeHead(404); res.end(); } });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (p, body, headers) => fetch(base + p, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
    body: JSON.stringify(body || {})
  });
  const opened = await (await post('/support/api/session', {}, { 'x-test-user': 'alice001' })).json();
  await post('/support/api/message', { session: opened.session, text: '转人工' }, { 'x-test-user': 'alice001' });
  await post('/support/api/message', { session: opened.session, text: '转人工' }, { 'x-test-user': 'alice001' });
  await post('/support/api/message', { session: opened.session, text: '画面黑屏需要人工看' }, { 'x-test-user': 'alice001' });
  const own = await (await fetch(base + '/support/api/ticket', { headers: { 'x-support-session': opened.session, 'x-test-user': 'alice001' } })).json();
  assert.equal(own.ok, true);
  assert.ok(own.ticket && own.ticket.id);
  const switched = await fetch(base + '/support/api/ticket', { headers: { 'x-support-session': opened.session, 'x-test-user': 'bob002' } });
  const body = await switched.json();
  assert.equal(switched.status, 401);
  assert.equal(body.code, 'SESSION_OWNER');
  assert.equal(body.ticket, undefined);
  assert.equal(JSON.stringify(body).includes('alice001'), false);
  const sameToken = await fetch(base + '/support/api/message', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': 'bob002' },
    body: JSON.stringify({ session: opened.session, text: '我的账号被冻结了吗' })
  });
  const denied = await sameToken.json();
  assert.equal(sameToken.status, 401);
  assert.equal(JSON.stringify(denied).includes('已冻结'), false);
  server.close();
});

test('同一会话并发留描述只保留一张打开的工单', async () => {
  const { store } = fixture();
  const engine = createEngine({ store, providers: {} });
  const session = engine.newSession('user', 'alice');
  session.gate.guided = true;
  session.awaiting = 'desc';
  store.putSession(session);
  const [a, b] = await Promise.all([
    engine.handleText(session, '第一句问题描述'),
    engine.handleText(session, '第二句问题描述')
  ]);
  const tickets = Object.values(store.allTickets());
  assert.equal(tickets.length, 1);
  const kinds = [a[0].kind, b[0].kind].sort();
  assert.deepEqual(kinds, ['handoff-done', 'ticket-note']);
});

test('客服页标明来源，不写已连接模型，也不把会话令牌放进 sessionStorage', () => {
  const html = fs.readFileSync(path.join(__dirname, 'support-page.html'), 'utf8');
  assert.match(html, /尚未建单/);
  assert.match(html, /AI 生成/);
  assert.match(html, /官方指引/);
  assert.doesNotMatch(html, /已连接模型/);
  assert.doesNotMatch(html, /sessionStorage\.setItem\('qfr_sup_tok'/);
});

test('客服与聊天源码不派发锁的 AI 代理解锁', () => {
  const support = fs.readFileSync(path.join(__dirname, 'support.js'), 'utf8');
  const chat = fs.readFileSync(path.join(__dirname, '../chat/chat-client.js'), 'utf8');
  assert.doesNotMatch(support, /agent-grant|agentGrantId/);
  assert.doesNotMatch(chat, /agent-grant|agentGrantId/);
});
