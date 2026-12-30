'use strict';
// Candidate transport route: Android begin/finish/status -> touch broker.
// Today server.js L2330 notes "no HTTP route or input sender"; this module is
// that route. It does NOT invent authentication: `authenticate(req)` is
// injected by the composition and must return the same opaque handle object
// for a given live session (server.js already keys touch ports by handle
// identity in a WeakMap), or null. Missing deps -> factory returns null and
// the namespace stays unavailable (fail-closed), never an open route.
//
// HTTP:  POST /license/api/qfcore/touch/v1/{begin,finish,status}
//        begin  {action}                 -> {ok:true,id,action}
//        finish {id,action,payload}      -> {ok:true,receipt}
//        status {}                       -> {ok:true,revoked,permits,binding}
// WS:    handleMessage(handle, raw) with {op,body,requestId?} -> response
//        object; the socket adapter (auth on upgrade, framing) is injected
//        by the composition, this module owns only message semantics.
// Errors: {ok:false,code} with httpStatus on the dispatch result.
const { isPlainObject, exactKeys, UUID_RE, permissionFor } = require('./touch5-validate.cjs');

const PREFIX = '/license/api/qfcore/touch/v1/';
const OPS = new Set(['begin', 'finish', 'status']);
const MAX_BODY = 131072; // 64 KiB text payload + envelope headroom

function createTouchRoute({ authenticate, createTouchSession } = {}) {
  if (typeof authenticate !== 'function' || typeof createTouchSession !== 'function') return null;
  const ports = new WeakMap();
  const portFor = handle => {
    if (!handle || typeof handle !== 'object') return null;
    let port = ports.get(handle);
    if (!port) {
      try { port = createTouchSession(handle); } catch { port = null; }
      if (!port) return null;
      ports.set(handle, port);
    }
    return port;
  };
  const err = (httpStatus, code) => ({ httpStatus, body: { ok: false, code } });

  async function dispatch(handle, op, body) {
    if (!OPS.has(op) || !isPlainObject(body)) return err(400, 'TOUCH_BAD_REQUEST');
    const port = portFor(handle);
    if (!port) return err(403, 'TOUCH_NOT_AUTHORIZED');
    try {
      if (op === 'status') {
        if (!exactKeys(body, [])) return err(400, 'TOUCH_BAD_REQUEST');
        const s = port.status();
        return { httpStatus: 200, body: { ok: true, revoked: s.revoked,
          permits: [...s.permits], binding: s.binding } };
      }
      if (op === 'begin') {
        if (!exactKeys(body, ['action']) || !permissionFor(body.action)) {
          return err(400, 'TOUCH_BAD_REQUEST');
        }
        const id = port.begin(body.action);
        if (!id) return err(403, 'TOUCH_NOT_PERMITTED');
        return { httpStatus: 200, body: { ok: true, id, action: body.action } };
      }
      // finish
      if (!exactKeys(body, ['id', 'action', 'payload']) ||
          typeof body.id !== 'string' || !UUID_RE.test(body.id) ||
          !permissionFor(body.action) || !isPlainObject(body.payload)) {
        return err(400, 'TOUCH_BAD_REQUEST');
      }
      const receipt = await port.finish(body.id, body.action, body.payload);
      return { httpStatus: 200, body: { ok: true, receipt } };
    } catch {
      return err(500, 'TOUCH_INTERNAL');
    }
  }

  async function handleMessage(handle, raw) {
    let msg = raw;
    if (typeof raw === 'string') {
      if (raw.length > MAX_BODY) return { ok: false, code: 'TOUCH_TOO_LARGE' };
      try { msg = JSON.parse(raw); } catch { return { ok: false, code: 'TOUCH_BAD_REQUEST' }; }
    }
    if (!isPlainObject(msg) || !exactKeys(msg, ['op', 'body'], ['requestId'])) {
      return { ok: false, code: 'TOUCH_BAD_REQUEST' };
    }
    const { body } = await dispatch(handle, msg.op, msg.body);
    return msg.requestId === undefined ? body : { ...body, requestId: msg.requestId };
  }

  // Returns true when the path belongs to this route (response already sent).
  async function handleHttp(req, res) {
    let pathname;
    try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { return false; }
    if (!pathname.startsWith(PREFIX)) return false;
    const send = (status, body) => {
      const text = JSON.stringify(body);
      res.writeHead(status, { 'Content-Type': 'application/json',
        'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff',
        'Content-Length': Buffer.byteLength(text) });
      res.end(text);
    };
    const op = pathname.slice(PREFIX.length);
    if (!OPS.has(op)) { send(404, { ok: false, code: 'TOUCH_NOT_FOUND' }); return true; }
    if (req.method !== 'POST') { send(405, { ok: false, code: 'TOUCH_METHOD' }); return true; }
    if (!String(req.headers?.['content-type'] || '').startsWith('application/json')) {
      send(415, { ok: false, code: 'TOUCH_CONTENT_TYPE' }); return true;
    }
    let handle = null;
    try { handle = await authenticate(req); } catch { handle = null; }
    if (!handle) { send(401, { ok: false, code: 'TOUCH_UNAUTHENTICATED' }); return true; }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) { send(413, { ok: false, code: 'TOUCH_TOO_LARGE' }); return true; }
      chunks.push(chunk);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { send(400, { ok: false, code: 'TOUCH_BAD_REQUEST' }); return true; }
    const result = await dispatch(handle, op, body);
    send(result.httpStatus, result.body);
    return true;
  }

  return Object.freeze({ dispatch, handleMessage, handleHttp, PREFIX });
}

module.exports = { createTouchRoute, TOUCH_ROUTE_PREFIX: PREFIX };
