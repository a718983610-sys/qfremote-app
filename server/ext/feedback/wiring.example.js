'use strict';
/**
 * 生产接线示例 round5 修正版（候选，未部署、勿直接 require 进生产进程）。
 * 取代 round3 wiring.example：endpoint 改 8451 现行 POST /relay，
 * transport 改 round4 8451 适配器（Bearer + Idempotency-Key + 必填字段映射），
 * probe 默认不注入且 probeEnabled 恒关（inboxProbe=off，无真源不开）。
 * 开关全部默认关；开任何一档前先过 REPORT.md 前置条件与父线/噜噜授权（HOLD）。
 * 本文件只写环境变量名，不含密钥/收件地址值：apiKey/allowedTo 复用东京
 * 8451 现有部署配置注入，不新建密钥、不下发前端、不进仓库。
 */
const { createFeedbackRelay, createHttpHandlers } = require('./feedback-core.js');
const { createHttpRelay8451Transport } = require('./http-relay-8451-adapter.js');

function envFlag(name) { return process.env[name] === '1'; }

function buildFeedbackRelay(opts) {
  opts = opts || {};
  const transport = createHttpRelay8451Transport({
    endpoint: process.env.QFR_FEEDBACK_RELAY_URL || 'http://127.0.0.1:8451/relay',
    allowedTo: process.env.QFR_FEEDBACK_RELAY_TO || null,
    apiKeyProvider: async () => process.env.QFR_FEEDBACK_RELAY_API_KEY || null,
    fetchImpl: opts.fetchImpl, // 隔离测试注入假 fetch；生产 undefined 用全局 fetch
  });
  const relay = createFeedbackRelay({
    dataDir: opts.dataDir,
    transport,
    probe: null, // inboxProbe=off：对账走服务端台账，手工同号抽查
    config: {
      publicFormEnabled: envFlag('QFR_FEEDBACK_FORM_ENABLED'),   // 默认关
      relayEnabled: envFlag('QFR_FEEDBACK_RELAY_ENABLED'),       // 默认关
      probeEnabled: false,                                       // 无真源恒关
      providerIdOptionalTransports: ['http-relay-8451'],
    },
  });
  const handlers = createHttpHandlers(relay, { resolveOwner: opts.resolveOwner });
  return { relay, handlers, transport };
}

module.exports = { buildFeedbackRelay };
