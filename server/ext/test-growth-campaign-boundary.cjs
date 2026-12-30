'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const end = Date.parse('2030-01-02T00:00:00+08:00');
const source = fs.readFileSync(require.resolve('./server'), 'utf8');
const block = source.slice(source.indexOf('    // BEGIN growth-public-read'), source.indexOf('    // END growth-public-read'));
async function read(now, service, launched = true) {
  let result;
  const call = vm.runInNewContext('(async function(){' + block + '})', {
    req: { method: 'GET' }, res: {}, p: '/growth/api/activity', growthLedger: service,
    Date: { now: () => now }, process: { env: { QF_GROWTH_LAUNCHED: launched ? '1' : '' } }, require,
    sendJson: (res, status, out) => { result = { status, out }; },
  });
  await call(); return result;
}
test('one second before the inclusive Shanghai end is open only with a healthy launched ledger', async () => {
  const service = { availabilityError: () => null, activity: () => ({ state: 'open' }) };
  assert.equal((await read(end - 1000, service)).out.state, 'open');
  assert.equal((await read(end - 1000, null)).status, 503);
  assert.equal((await read(end - 1000, service, false)).out.state, 'not_launched');
});
test('at and one second after the fixed end the entry closes even with a stale-open or missing module', async () => {
  for (const now of [end, end + 1000]) for (const service of [null,
    { availabilityError: () => null, activity: () => ({ state: 'open' }) }]) {
    const x = await read(now, service);
    assert.equal(x.status, 200); assert.equal(x.out.state, 'ended');
  }
});
test('corrupt or unavailable ledgers cannot announce an open campaign', async () => {
  const x = await read(end - 1000, { availabilityError: () => ({ ok: false }), activity: () => ({ state: 'open' }) });
  assert.equal(x.status, 503); assert.equal(x.out.ok, false);
});
test('equivalent UTC and Shanghai instants use the same calendar boundary', async () => {
  assert.equal(Date.parse('2030-01-01T16:00:00Z'), end);
  assert.equal((await read(Date.parse('2030-01-01T16:00:00Z'), null)).out.state, 'ended');
});
