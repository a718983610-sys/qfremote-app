'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHook} = require('node:async_hooks');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {isolate} = require('./isolated-ext.cjs');

test('an isolated service import starts no background jobs or network connections', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-offline-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  isolate(dir);
  const created = [];
  const hook = createHook({init(_id,type) {
    if (/^(Timeout|TCPSERVERWRAP|TCPWRAP|TCPCONNECTWRAP|PIPECONNECTWRAP|UDPWRAP)$/.test(type)) {
      created.push({type,origin:new Error().stack.split('\n').find(s=>s.includes('server/ext/') && !s.includes('offline-startup.test.js'))});
    }
  }});
  hook.enable();
  try {
    const ext = require('../server.js');
    assert.equal(typeof ext.resolvePresence, 'function');
  } finally { hook.disable(); }
  assert.deepEqual(created, []);
});
