'use strict';
// Candidate transport routing for the Android touch session adapter.
// Supersedes the round6 touch5-route.cjs dispatch shape by adding the
// session lifecycle ops the adapter needs; begin/finish/status semantics
// are unchanged (broker port from server.js createTouchSession).
//
//   POST /license/api/qfcore/touch/v1/open    {deviceId, scopes}
//        -> {ok, binding:{account,device,session,revision},
//            grantedScopes, expiresAtMs}
//   POST /license/api/qfcore/touch/v1/close   {} -> {ok}
//   POST /license/api/qfcore/touch/v1/begin   {action} -> {ok, id, action}
//   POST /license/api/qfcore/touch/v1/finish  {id, action, payload}
//        -> {ok, receipt}
//   POST /license/api/qfcore/touch/v1/status  {}
//        -> {ok, revoked, permits, binding}
//
// Authentication is injected and body-bound: authenticate(req, body, path)
// must verify the native ticket + P-256 proof over this exact path and body
// (see touch-authenticate.cjs + native-wire-touch.patch) and return the
// same opaque handle object for a given live login, or null. The round6
// route authenticated before reading the body, which cannot verify a
// body-bound proof; this candidate reads the bounded body first.
// Missing deps -> factory returns null -> namespace stays unmounted
// (fail-closed, exactly today's behaviour).
//
// Port cache: one broker port per handle, created only after a successful
// open (authority.current() is null before consent, so createTouchSession
// would refuse), dropped on close/reopen. close() also closes the authority
// session, whose consent invalidation clears server.js's own per-handle
// broker cache via requireHostControl onRetire.
const PREFIX = '/license/api/qfcore/touch/v1/';
const OPS = new Set(['open', 'close', 'begin', 'finish', 'status']);
const MAX_BODY = 131072; // 64 KiB text payload + envelope headroom
const UUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ACTIONS = new Set(['tap', 'key', 'copy', 'paste', 'doubleTap', 'right',
  'scroll', 'move', 'click', 'doubleClick', 'rightClick', 'leftDown',
  'leftUp']);
const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v) &&
  Object.getPrototypeOf(v) === Object.prototype;
const exactKeys = (v, keys) => isPlainObject(v) &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));

function createTouchSessionRoute(deps = {}) {
  const { authenticate, authority, createTouchSession } = deps;
  if (typeof authenticate !== 'function' ||
      !authority || typeof authority.open !== 'function' ||
      typeof authority.close !== 'function' ||
      typeof authority.current !== 'function' ||
      typeof createTouchSession !== 'function') return null;
  const ports = new WeakMap();
  const err = (httpStatus, code) => ({ httpStatus, body: { ok: false, code } });

  function portFor(handle) {
    let port = ports.get(handle);
    if (port) return port;
    try { port = createTouchSession(handle); } catch { port = null; }
    if (!port) return null;
    ports.set(handle, port);
    return port;
  }

  async function dropPort(handle) {
    const port = ports.get(handle);
    ports.delete(handle);
    if (port && typeof port.close === 'function') {
      try { await port.close(); } catch { /* release is best-effort */ }
    }
  }

  async function dispatch(handle, op, body) {
    if (!handle || typeof handle !== 'object' || !OPS.has(op) ||
        !isPlainObject(body)) return err(400, 'TOUCH_BAD_REQUEST');
    try {
      if (op === 'open') {
        if (!exactKeys(body, ['deviceId', 'scopes'])) {
          return err(400, 'TOUCH_BAD_REQUEST');
        }
        await dropPort(handle);
        const opened = await authority.open(handle, body);
        if (!opened) return err(403, 'TOUCH_NOT_AUTHORIZED');
        // Broker must bind to the just-consented session; if it refuses,
        // the consent grant must not linger usable by a later caller.
        if (!portFor(handle)) {
          authority.close(handle);
          return err(403, 'TOUCH_NOT_AUTHORIZED');
        }
        return { httpStatus: 200, body: { ok: true, ...opened } };
      }
      if (op === 'close') {
        if (!exactKeys(body, [])) return err(400, 'TOUCH_BAD_REQUEST');
        await dropPort(handle);
        authority.close(handle);
        return { httpStatus: 200, body: { ok: true } };
      }
      if (op === 'status' && !exactKeys(body, [])) {
        return err(400, 'TOUCH_BAD_REQUEST');
      }
      if (op === 'begin' &&
          (!exactKeys(body, ['action']) || !ACTIONS.has(body.action))) {
        return err(400, 'TOUCH_BAD_REQUEST');
      }
      if (op === 'finish' &&
          (!exactKeys(body, ['id', 'action', 'payload']) ||
           typeof body.id !== 'string' || !UUID_RE.test(body.id) ||
           !ACTIONS.has(body.action) || !isPlainObject(body.payload))) {
        return err(400, 'TOUCH_BAD_REQUEST');
      }
      const port = portFor(handle);
      if (!port) return err(403, 'TOUCH_NOT_AUTHORIZED');
      if (op === 'status') {
        const s = port.status();
        return { httpStatus: 200, body: { ok: true, revoked: s.revoked,
          permits: [...s.permits], binding: s.binding } };
      }
      if (op === 'begin') {
        const id = port.begin(body.action);
        if (!id) return err(403, 'TOUCH_NOT_PERMITTED');
        return { httpStatus: 200, body: { ok: true, id, action: body.action } };
      }
      // finish: payload shape/permissions are re-validated by the broker.
      const receipt = await port.finish(body.id, body.action, body.payload);
      return { httpStatus: 200, body: { ok: true, receipt } };
    } catch {
      return err(500, 'TOUCH_INTERNAL');
    }
  }

  // Returns true when the path belongs to this route (response already sent).
  async function handleHttp(req, res) {
    let pathname;
    try { pathname = new URL(req.url, 'http://localhost').pathname; }
    catch { return false; }
    if (!pathname.startsWith(PREFIX)) return false;
    const send = (status, body) => {
      const text = JSON.stringify(body);
      res.writeHead(status, { 'Content-Type': 'application/json',
        'Cache-Control': 'no-store, private',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': Buffer.byteLength(text) });
      res.end(text);
    };
    const op = pathname.slice(PREFIX.length);
    if (!OPS.has(op)) { send(404, { ok: false, code: 'TOUCH_NOT_FOUND' }); return true; }
    if (req.method !== 'POST') { send(405, { ok: false, code: 'TOUCH_METHOD' }); return true; }
    if (!String(req.headers?.['content-type'] || '').startsWith('application/json')) {
      send(415, { ok: false, code: 'TOUCH_CONTENT_TYPE' }); return true;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) { send(413, { ok: false, code: 'TOUCH_TOO_LARGE' }); return true; }
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks);
    // Proof is bound to the exact body bytes and path; authenticate only
    // after the bounded body is in hand, before any JSON trust.
    let handle = null;
    try { handle = await authenticate(req, raw, pathname); }
    catch { handle = null; }
    if (!handle) { send(401, { ok: false, code: 'TOUCH_UNAUTHENTICATED' }); return true; }
    let body;
    try { body = JSON.parse(raw.toString('utf8')); }
    catch { send(400, { ok: false, code: 'TOUCH_BAD_REQUEST' }); return true; }
    const result = await dispatch(handle, op, body);
    send(result.httpStatus, result.body);
    return true;
  }

  return Object.freeze({ dispatch, handleHttp, PREFIX });
}

module.exports = { createTouchSessionRoute, TOUCH_ROUTE_PREFIX: PREFIX };
