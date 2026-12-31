'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');
const {isolate} = require('./isolated-ext.cjs');

// The server deliberately keeps unrelated endpoints available if LEA cannot
// load. Test real HTTP routing so a missing optional module cannot go green.
test('a packaged service reaches the LEA account and key handlers without a bridge', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-lea-startup-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  isolate(dir);
  const service = require('../server').createExtServer();
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(async () => {
    service.closeAllConnections();
    await new Promise(resolve => service.close(resolve));
  });
  for (const route of ['keys', 'me']) {
    const res = await fetch('http://127.0.0.1:'+service.address().port+'/api/lea/v1/'+route);
    const body = await res.json();
    assert.equal(res.status, 401, route+' returned '+body.code);
    assert.equal(body.ok, false);
    assert.notEqual(body.code, 'LEA_UNAVAILABLE');
  }
});
