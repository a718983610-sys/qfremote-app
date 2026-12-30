'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), http = require('node:http');
test('the ext internal caller also rejects non-success status with a misleading success body', async t => {
  let status = 503;
  const server = http.createServer((req, res) => { req.resume(); res.writeHead(status); res.end('{"ok":true,"username":"alice123"}'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const source = fs.readFileSync(require.resolve('./server'), 'utf8');
  const body = source.match(/function postInternalJson\(urlStr, obj, timeoutMs\) \{[\s\S]*?\n\}/)[0];
  const call = vm.runInNewContext('(' + body + ')', { http, Buffer, URL, LIC_SECRET: 'test-internal' });
  const url = 'http://127.0.0.1:' + server.address().port + '/test';
  assert.equal((await call(url, {})).ok, false);
  status = 200;
  assert.equal((await call(url, {})).ok, true);
});
for (const file of ['../register/server', '../loginshim/server', '../loginshim/appeal-admin']) {
  test('internal client rejects failed HTTP receipts and invalid JSON from ' + file, async t => {
    let status = 503, response = '{"ok":true,"allow":true}';
    const server = http.createServer((req, res) => { req.resume(); res.writeHead(status); res.end(response); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const port = server.address().port;
    const source = fs.readFileSync(require.resolve(file), 'utf8');
    const fn = source.match(/function licInternal\(pathname, payload\) \{[\s\S]*?\n\}/)[0];
    const call = vm.runInNewContext('(' + fn + ')', {
      Buffer, process: { env: {} }, LIC_SECRET_FILE: 'test-secret',
      fs: { readFileSync: () => 'test-internal' },
      http: { request: (options, callback) => http.request({ ...options, port }, callback) },
    });
    assert.equal(await call('/test', { username: 'alice123' }), null);
    status = 200; response = '{invalid';
    assert.equal(await call('/test', {}), null);
    response = '{"ok":true,"allow":true}';
    const good = await call('/test', {});
    assert.equal(good.ok, true);
    assert.equal(good.allow, true);
  });
}
