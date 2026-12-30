'use strict';
async function handleKeySettings({ desk, account, req, res, url, sendJson, readJsonBody }) {
  if (req.method === 'GET' && url.pathname.endsWith('/status')) {
    const out = desk.list(account);
    return sendJson(res, out.ok ? 200 : 503, out);
  }
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, code: 'METHOD' });
  let body;
  try { body = await readJsonBody(req); } catch (e) { return sendJson(res, 400, { ok: false, code: 'BAD_REQUEST' }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return sendJson(res, 400, { ok: false, code: 'BAD_REQUEST' });
  let out;
  if (url.pathname.endsWith('/settings')) {
    // Caller switches are preferences; quotaTotal is not an entitlement source.
    const safe = { master: body.master, items: body.items };
    out = body.openAll === true ? desk.openAll(account, body.id) : desk.setSettings(account, body.id, safe);
  } else if (url.pathname.endsWith('/replace')) {
    out = desk.replaceKey(account, body.id);
    res.setHeader('Cache-Control', 'no-store');
  } else return sendJson(res, 404, { ok: false, code: 'NOT_FOUND' });
  return sendJson(res, out.ok ? 200 : out.code === 'API_KEY_IO' ? 503 : 404, out);
}
module.exports = { handleKeySettings };
