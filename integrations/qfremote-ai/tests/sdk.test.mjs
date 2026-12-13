import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const { createClient } = createRequire(import.meta.url)('../sdk.js');
test('sdk sends bearer and parses json', async () => {
  let seen;
  const c = createClient({ baseUrl: 'https://x.test/', apiKey: 'k12345678', fetchImpl: async (u, o) => { seen = [u, o]; return { status: 200, json: async () => ({ ok: true }) }; } });
  const r = await c.listKeys();
  assert.equal(r.json.ok, true);
  assert.equal(seen[0], 'https://x.test/api/lea/v1/keys');
  assert.equal(seen[1].headers.Authorization, 'Bearer k12345678');
});
test('sdk requires key', () => assert.throws(() => createClient({ baseUrl: 'https://x' })));
