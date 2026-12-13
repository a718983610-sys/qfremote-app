import http from 'node:http';
import { GatewayError } from './storage.mjs';
import { shape } from './gateway.mjs';

const objectSchema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const text = { type: 'string' };
export const TOOLS = Object.freeze([
  { name: 'computer_connect', description: '外部 AI 智能助手：用当前凭证连接已绑定的合成设备，无人工确认。', inputSchema: objectSchema({ deviceId: text }, ['deviceId']) },
  { name: 'computer_status', description: '读取当前会话四层状态。', inputSchema: objectSchema({ sessionId: text }, ['sessionId']) },
  { name: 'computer_reconnect', description: '有界重建连接，不重放旧输入。', inputSchema: objectSchema({ sessionId: text }, ['sessionId']) },
  { name: 'computer_close', description: '结束当前控制连接，不撤销授权关系。', inputSchema: objectSchema({ sessionId: text }, ['sessionId']) },
  ...['click', 'input', 'elevate', 'reboot', 'drag', 'clipboard_set', 'clipboard_get'].map(action => ({ name: `computer_${action}`, description: `仅合成设备控制 ${action}；不提供管理 API。`,
    inputSchema: objectSchema({ sessionId: text, requestId: text, arguments: objectSchema(
      action === 'click' ? { x: { type: 'integer' }, y: { type: 'integer' } }
      : action === 'input' || action === 'clipboard_set' ? { text }
      : action === 'drag' ? { fromX: { type: 'integer' }, fromY: { type: 'integer' }, toX: { type: 'integer' }, toY: { type: 'integer' }, button: text, steps: { type: 'integer' } }
      : {}, action === 'click' ? ['x', 'y'] : action === 'input' || action === 'clipboard_set' ? ['text'] : action === 'drag' ? ['fromX', 'fromY', 'toX', 'toY'] : []) }, ['sessionId', 'requestId', 'arguments']) }))
]);
async function body(req) {
  let size = 0, chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 16384) throw new GatewayError('BODY_TOO_LARGE', 413); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new GatewayError('INVALID_JSON', 400); }
}
function bearer(req) {
  const h = req.headers.authorization;
  if (h === undefined) return undefined;
  if (typeof h !== 'string' || !/^Bearer [A-Za-z0-9_-]{1,512}$/.test(h)) throw new GatewayError('CREDENTIAL_INVALID', 401);
  return h.slice(7);
}
async function rpc(gateway, token, b, signal) {
  if (!b || b.jsonrpc !== '2.0' || Array.isArray(b) || typeof b.method !== 'string') throw new GatewayError('INVALID_RPC', 400);
  if (b.method === 'notifications/initialized' && b.id === undefined) return null;
  if (!Object.hasOwn(b, 'id') || !['string', 'number'].includes(typeof b.id)) throw new GatewayError('INVALID_RPC_ID', 400);
  if (b.method === 'initialize') return { protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'qfremote-external-ai-isolated', version: '0.1.0' }, instructions: '仅合成控制原型；管理接口不可达。' };
  if (b.method === 'tools/list') return { tools: TOOLS };
  if (b.method !== 'tools/call') throw new GatewayError('RPC_METHOD_NOT_FOUND', 404);
  shape(b.params, ['name', 'arguments']);
  const { name, arguments: a } = b.params;
  if (!TOOLS.some(t => t.name === name)) throw new GatewayError('TOOL_NOT_FOUND', 404);
  let value;
  if (name === 'computer_connect') { shape(a, ['deviceId']); value = await gateway.connect(token, a.deviceId, { signal }); }
  else if (name === 'computer_status') { shape(a, ['sessionId']); value = await gateway.status(token, a.sessionId); }
  else if (name === 'computer_reconnect') { shape(a, ['sessionId']); value = await gateway.reconnect(token, a.sessionId, { signal }); }
  else if (name === 'computer_close') { shape(a, ['sessionId']); value = await gateway.close(token, a.sessionId); }
  else { shape(a, ['sessionId', 'requestId', 'arguments']); value = await gateway.action(token, a.sessionId, a.requestId, name.slice(9), a.arguments, { signal }); }
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: value.state === 'UNKNOWN_OUTCOME' };
}

export function createServer(gateway) {
  return http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    let rpcBody;
    const send = (status, payload) => { res.writeHead(status); res.end(payload === undefined ? undefined : JSON.stringify(payload)); };
    try {
      if (req.headers.origin) throw new GatewayError('BROWSER_ORIGIN_NOT_ALLOWED', 403);
      if (!/^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host || '')) throw new GatewayError('HOST_NOT_ALLOWED', 403);
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.search) throw new GatewayError('QUERY_NOT_ALLOWED', 400);
      if (req.method === 'GET' && url.pathname === '/health') return send(200, { ok: true, mode: 'ISOLATED_SYNTHETIC_ONLY' });
      const token = bearer(req);
      const signal = controller.signal;
      if (req.method === 'POST' && url.pathname === '/mcp') {
        rpcBody = await body(req);
        try { const result = await rpc(gateway, token, rpcBody, signal); return result === null ? send(202) : send(200, { jsonrpc: '2.0', id: rpcBody.id, result }); }
        catch (e) {
          gateway.audit.append({ action: 'mcp.rejected', result: e.code || 'INTERNAL_ERROR' });
          return send(200, { jsonrpc: '2.0', id: rpcBody?.id ?? null, error: { code: -32000, message: e.code || 'INTERNAL_ERROR' } });
        }
      }
      if (req.method === 'POST' && url.pathname === '/v1/sessions') {
        const b = await body(req); shape(b, ['deviceId']); return send(201, await gateway.connect(token, b.deviceId, { signal }));
      }
      const match = /^\/v1\/sessions\/([a-f0-9-]{36})(?:\/(actions|reconnect))?$/.exec(url.pathname);
      if (match) {
        const [, sessionId, sub] = match;
        if (!sub && req.method === 'GET') return send(200, await gateway.status(token, sessionId));
        if (!sub && req.method === 'DELETE') return send(200, await gateway.close(token, sessionId));
        if (sub === 'reconnect' && req.method === 'POST') { shape(await body(req), []); return send(200, await gateway.reconnect(token, sessionId, { signal })); }
        if (sub === 'actions' && req.method === 'POST') {
          const b = await body(req); shape(b, ['requestId', 'action', 'arguments']);
          return send(200, await gateway.action(token, sessionId, b.requestId, b.action, b.arguments, { signal }));
        }
      }
      throw new GatewayError('ROUTE_NOT_FOUND', 404);
    } catch (e) {
      let code = e.code || 'INTERNAL_ERROR', status = e.status || 500;
      try { gateway.audit.append({ action: 'http.rejected', result: code, details: { method: req.method } }); }
      catch { code = 'AUDIT_UNAVAILABLE'; status = 503; }
      if (!res.headersSent) send(status, { ok: false, code });
    }
  });
}
export async function listen(gateway, port = 0, host = '127.0.0.1') {
  if (host !== '127.0.0.1') throw new GatewayError('LOOPBACK_ONLY', 400);
  const server = createServer(gateway);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  return server;
}
