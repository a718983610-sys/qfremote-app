'use strict';
/*
 * K2 生产网关（QFR-300-CODEX-K2-WIRING-20261212 续：接进生产路径）
 * ================================================================
 * k2-wiring 是纯隔离适配层（无 listener、无路由）；本模块是它的生产入口：
 * - 复用生产单例 license-core（唯一权益裁决）与真实支持存储/AI 通道；
 * - 身份解析只认 ext 已认证控制台会话（deps.resolveAuth），请求体不能伪造身份；
 * - 只暴露裁剪后的 authorize/openSession/reply 三方法，不回传 core/store；
 * - A1 隔离：任一依赖 require/实例化失败时本网关整体不可用（路由回 503
 *   K2_UNAVAILABLE），不影响 ext 其他面。不静默降级为匿名放行。
 * 路由（server.js 注册，均须控制台会话）：
 *   POST /license/api/k2/authorize  {channel, deviceCode?, platform?}
 *   POST /license/api/k2/session    {channel}
 *   POST /license/api/k2/reply      {sessionId, text}
 */
const path = require('path');

function createK2Gateway({ lic, log, sendJson, readJsonBody, resolveAuth, dataDir, clock, wiringFactory } = {}) {
  if (!lic || typeof lic.evaluate !== 'function' || typeof lic.buildStatusView !== 'function') {
    throw new TypeError('K2 gateway requires the production license core');
  }
  if (typeof resolveAuth !== 'function') throw new TypeError('K2 gateway requires a trusted session resolver');
  if (typeof sendJson !== 'function' || typeof readJsonBody !== 'function') throw new TypeError('K2 gateway requires HTTP helpers');
  const storeDir = path.join(dataDir || '/opt/qfremote-ext/data', 'k2-support');
  let wiring = null;
  let wiringError = null;
  try {
    const factory = wiringFactory || ((deps) => {
      const { createStore } = require('../friends/support/support-store');
      const { createAiChannel } = require('../friends/support/ai-channel');
      const { createK2Wiring } = require('../k2-wiring');
      return createK2Wiring({
        licenseCore: deps.lic,
        store: createStore(deps.storeDir),
        aiChannel: createAiChannel({}), // 热配置：读 ai-config.json 与 glm-api-key.txt
        clock: deps.clock || Date.now,
        // 身份只来自 ext 控制台会话；resolvePrincipal 的 context 由 handle 注入
        resolvePrincipal: (context) => (context && context.username ? { username: context.username } : null),
      });
    });
    wiring = factory({ lic, storeDir, clock });
  } catch (e) {
    wiringError = String((e && e.message) || e);
    try { if (log) log({ ev: 'k2-gateway-unavailable', err: wiringError }); } catch (_) {}
  }

  async function principal(req) {
    if (!wiring) return null;
    try {
      const auth = await resolveAuth(req);
      const username = auth && typeof auth.user === 'string' ? String(auth.user).trim().toLowerCase() : '';
      return username || null;
    } catch (_) { return null; }
  }

  async function handle(req, res, p) {
    if (!wiring) {
      return sendJson(res, 503, { ok: false, code: 'K2_UNAVAILABLE', msg: 'K2 服务暂时不可用，请稍后再试。' });
    }
    const username = await principal(req);
    if (!username) {
      return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', msg: '登录已过期，请重新登录后再试。' });
    }
    let body = {};
    try { body = (await readJsonBody(req)) || {}; }
    catch (_) { return sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', msg: '请求体不正确。' }); }
    const context = Object.freeze({ username });
    try {
      if (p === '/license/api/k2/authorize') {
        const out = await wiring.authorize(context, {
          channel: body.channel,
          deviceCode: body.deviceCode,
          platform: body.platform,
        });
        return sendJson(res, 200, out);
      }
      if (p === '/license/api/k2/session') {
        const out = await wiring.openSession(context, {
          channel: body.channel,
          deviceCode: body.deviceCode,
          platform: body.platform,
        });
        if (!out.ok) {
          const status = out.code === 'BAD_REQUEST' ? 400
            : out.code === 'UNAUTHENTICATED' ? 401
            : (out.code === 'SUPPORT_UNAVAILABLE' || out.code === 'ENTITLEMENT_UNAVAILABLE') ? 503 : 403;
          return sendJson(res, status, out);
        }
        return sendJson(res, 200, out);
      }
      if (p === '/license/api/k2/reply') {
        const out = await wiring.reply(context, { sessionId: body.sessionId, text: body.text });
        if (!out.ok) {
          const status = out.code === 'BAD_REQUEST' ? 400
            : out.code === 'SESSION_UNAVAILABLE' ? 404
            : out.code === 'SESSION_BUSY' ? 409
            : out.code === 'UNAUTHENTICATED' ? 401
            : (out.code === 'SUPPORT_UNAVAILABLE' || out.code === 'ENTITLEMENT_UNAVAILABLE') ? 503 : 403;
          return sendJson(res, status, out);
        }
        return sendJson(res, 200, out);
      }
      return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', msg: '接口不存在。' });
    } catch (e) {
      try { if (log) log({ ev: 'k2-gateway-error', path: p, username, err: String((e && e.message) || e) }); } catch (_) {}
      return sendJson(res, 503, { ok: false, code: 'K2_UNAVAILABLE', msg: 'K2 服务暂时不可用，请稍后再试。' });
    }
  }

  return { handle, available: () => !!wiring, error: () => wiringError };
}

module.exports = { createK2Gateway };
