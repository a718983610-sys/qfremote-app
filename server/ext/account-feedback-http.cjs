'use strict';
function createFeedbackHandler({ store, resolveAuth, readJsonBody, sendJson }) {
  const view = (r) => ({ id: r.id, text: r.text, at: r.at, status: r.status || 'stored', ...(r.code ? { code: r.code } : {}) });
  return async function handle(req, res, url) {
    if (!store) return sendJson(res, 503, { ok: false, code: 'UNAVAILABLE' });
    const auth = await resolveAuth(req).catch(() => null);
    if (!auth || !auth.user) return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED' });
    const me = String(auth.user).trim().toLowerCase();
    if (req.method === 'GET') {
      const id = url.searchParams.get('id');
      if (id) {
        const row = store.get(me, id);
        return row ? sendJson(res, 200, { ok: true, account: me, item: view(row) })
          : sendJson(res, 404, { ok: false, code: 'NOT_FOUND' });
      }
      return sendJson(res, 200, { ok: true, account: me, items: store.list(me).map(view) });
    }
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, code: 'METHOD' });
    let body;
    try { body = await readJsonBody(req); } catch (e) { return sendJson(res, 400, { ok: false, code: 'BAD_REQUEST' }); }
    if (body && body.account && String(body.account).trim().toLowerCase() !== me) return sendJson(res, 400, { ok: false, code: 'ACCOUNT_MISMATCH' });
    const opts = body && body.ticket !== undefined ? { ticket: body.ticket } : undefined;
    const out = store.submit(me, body && body.text, opts);
    return sendJson(res, out.ok ? 200 : out.code === 'FEEDBACK_IO' ? 503 : 400, out);
  };
}
module.exports = { createFeedbackHandler };
