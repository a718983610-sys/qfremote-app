// K2 isolation guard: this prep layer must never touch production.
// Real wiring requires staging env + test accounts (see K2.md item 7).
const PROD_HOSTS = ['qfremote.top', 'app.qfremote.top', 'api.qfremote.top'];
export function assertIsolated(endpoint) {
  if (!endpoint) return { ok: true, mode: 'injected-transport' };
  let host;
  try { host = new URL(endpoint).hostname; } catch { throw new Error('K2_BAD_ENDPOINT'); }
  if (PROD_HOSTS.some(h => host === h || host.endsWith('.' + h))) throw new Error('K2_PROD_ENDPOINT_REFUSED');
  if (!['localhost', '127.0.0.1', '::1'].includes(host) && !host.endsWith('.test') && !host.endsWith('.local'))
    throw new Error('K2_NON_ISOLATED_ENDPOINT_REFUSED');
  return { ok: true, mode: 'isolated-endpoint', host };
}
