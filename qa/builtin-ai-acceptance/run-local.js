'use strict';
// 本地验收记录器：只使用虚构账号和模型替身，不连接生产模型。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../../server/friends/support/support-store');
const { createEngine, RULES_231 } = require('../../server/friends/support/support');
const { createUnavailableAdapter, createThemeAiCore } = require('../../server/ext/theme-ai-core');
const { createThemeCore } = require('../../server/ext/theme-core');

const outDir = path.join(__dirname, 'logs');
fs.mkdirSync(outDir, { recursive: true });

function engineWith(ai) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-acc-'));
  const calls = [];
  const channel = ai ? {
    enabled: () => ai.enabled !== false,
    ask: async (messages) => {
      const started = Date.now();
      const blob = JSON.stringify(messages);
      calls.push({ at: started, bytes: blob.length, hasMarker: blob.includes('QFSECRET-'), model: ai.model || null });
      if (ai.delay) await new Promise(r => setTimeout(r, ai.delay));
      if (typeof ai.respond === 'function') return ai.respond(messages);
      return ai.respond;
    }
  } : null;
  const providers = {
    async getFreeze(u) { return { available: true, frozen: u === 'frozenuser', fails: u === 'frozenuser' ? 5 : 0 }; },
    async getAppeal(u) { return { available: true, status: u === 'frozenuser' ? 'pending' : null }; },
    async getBan(u) { return { available: true, banned: u === 'banneduser' }; },
    async getPoints() { return { available: true, points: 3, displayText: '使用该软件已经1天' }; },
    async getLicenseState(u) {
      if (u === 'missing') return { available: true, found: false };
      return {
        available: true, found: true, displayStatus: u === 'expireduser' ? '试用已到期' : '正常',
        planName: 'QFRemote 试用套餐', maskedKey: '—', webEnabled: false, webBy: null,
        trialExpiresMs: Date.parse('2026-12-16T00:00:00+08:00')
      };
    },
    async verifyPassword(u, pw) { return { available: true, ok: u === 'frozenuser' && pw === 'pw-frozen' }; }
  };
  return { dir, calls, engine: createEngine({ store: createStore(dir), providers, aiChannel: channel }) };
}

function view(rows) {
  return (rows || []).map(r => ({
    kind: r.kind, channel: r.channel || null, aiStatus: r.aiStatus || null,
    entryId: r.entryId || null, ticketId: r.ticketId || null,
    text: String(r.text || '').replace(/QFSECRET-[A-Za-z0-9_-]*/g, '[已省略]')
  }));
}

async function ask(box, user, text) {
  const t0 = Date.now();
  const rows = await box.engine.handleText(box.session, text);
  return { ms: Date.now() - t0, calls: box.calls.length, replies: view(rows) };
}

async function main() {
  const samples = [];
  const stub = { enabled: true, model: 'local-stub', respond: { ok: true, text: '替身回复：这是本地桩，不是 Qwen 或 GLM 的真实调用。', model: 'local-stub' } };
  const off = null;

  const aQuestions = [
    ['中文短问', '试用可以远程控制网页版吗'],
    ['日常聊天', '今天过得怎么样'],
    ['连续追问', '那网页版呢'],
    ['改口纠正', '我说错了，我想问的是电脑版试用'],
    ['陌生问题', '量子园艺的浇水周期是多少'],
    ['信息不足', '用不了']
  ];

  for (const mode of ['ai-off', 'local-stub']) {
    const box = engineWith(mode === 'local-stub' ? stub : off);
    box.session = box.engine.newSession('user', 'alice001');
    for (const [name, text] of aQuestions) {
      const before = box.calls.length;
      const row = await ask(box, 'alice001', text);
      samples.push({
        id: 'A-' + mode + '-' + name, level: 'A', mode, expected: mode === 'local-stub' && !/试用|网页|电脑版|用不了/.test(text) ? '模拟模型或知识库' : '不得冒充真实模型',
        calledStub: row.calls > before, ms: row.ms, replies: row.replies
      });
    }
  }

  const faults = [
    ['额度或队列满', { ok: false, reason: 'queue-full' }],
    ['通道错误', { ok: false, reason: 'http-500' }],
    ['超时', { ok: false, reason: 'timeout' }],
    ['传输中断', { ok: false, reason: 'network' }],
    ['空回包', { ok: true, text: '   ' }],
    ['格式异常', { ok: 'false', text: 'not-a-reply' }]
  ];
  for (const [name, respond] of faults) {
    const box = engineWith({ enabled: true, respond });
    box.session = box.engine.newSession('user', 'alice001');
    const t0 = Date.now();
    const rows = await box.engine.handleText(box.session, '量子园艺的浇水周期是多少');
    samples.push({
      id: 'P0-6-' + name, level: 'support-fallback', mode: 'local-stub',
      ms: Date.now() - t0, calledStub: box.calls.length === 1,
      replies: view(rows), secretInCall: box.calls.some(c => c.hasMarker)
    });
  }

  const secret = engineWith(stub);
  secret.session = secret.engine.newSession('user', 'alice001');
  const secretRow = await ask(secret, 'alice001', '帮我看看 QFSECRET-MARKER-7491');
  samples.push({
    id: 'P0-5-secret', level: 'privacy', mode: 'local-stub', ms: secretRow.ms,
    calledStub: secret.calls.length > 0, markerReachedStub: secret.calls.some(c => c.hasMarker),
    replies: secretRow.replies
  });

  const own = engineWith(off);
  own.session = own.engine.newSession('user', 'frozenuser');
  const ownRow = await ask(own, 'frozenuser', '我的账号被冻结了吗，申诉到哪一步了');
  const other = engineWith(off);
  other.session = other.engine.newSession('anon', null);
  const otherRow = await ask(other, null, '我的账号被冻结了吗');
  samples.push({ id: 'P0-4-own-freeze', level: 'support', mode: 'knowledge', ms: ownRow.ms, replies: ownRow.replies });
  samples.push({ id: 'P0-4-anon-no-guess', level: 'support', mode: 'knowledge', ms: otherRow.ms, replies: otherRow.replies });

  const themeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-theme-'));
  const themeCore = createThemeCore({ dataDir: themeDir });
  const theme = createThemeAiCore({
    dataDir: themeDir, themeCore, adapter: createUnavailableAdapter(),
    proFor: () => true
  });
  const themeStatus = theme.status('alice001', true);

  const report = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    modelCall: 'none-production',
    rulesContainTrialWeb: /网页版均可使用/.test(RULES_231),
    theme: { adapter: themeStatus.adapter, aiReady: themeStatus.aiReady, aiNote: themeStatus.aiNote },
    samples
  };
  const file = path.join(outDir, 'redacted-acceptance.json');
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  console.log('wrote ' + file + ' samples=' + samples.length);
}

main().catch(e => { console.error(e); process.exit(1); });
