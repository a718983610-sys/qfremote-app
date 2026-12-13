'use strict';
// QFRemote 最小 SDK：无依赖，Node 18+ 全局 fetch。
function createClient({ baseUrl, apiKey, fetchImpl }) {
  if (!baseUrl || !apiKey) throw new Error('baseUrl/apiKey 必填');
  const f = fetchImpl || fetch;
  const call = async (path, opts = {}) => {
    const r = await f(baseUrl.replace(/\/$/, '') + path, {
      ...opts,
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return {
    listKeys: () => call('/api/lea/v1/keys'),
    revokeKey: (id) => call('/api/lea/v1/keys/' + encodeURIComponent(id) + '/revoke', { method: 'POST' }),
    devicePresence: () => call('/api/device/presence'),
  };
}
module.exports = { createClient };
