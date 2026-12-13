'use strict';
// Exercise the actual read-only route, without booting the service or touching a real ledger.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const start = source.indexOf("if (req.method === 'GET' && p === '/admin/api/appeals')");
const end = source.indexOf("\n      }", start);
assert.ok(start > 0 && end > start);
const handle = new Function('req', 'p', 'res', 'fs', 'APPEALS_FILE', 'sendJson',
  source.slice(start, end + '\n      }'.length));
function read(ledger, method = 'GET') {
  return handle({method}, '/admin/api/appeals', {}, {readFileSync(file) {
    assert.equal(file, 'synthetic');
    if (ledger instanceof Error) throw ledger;
    return ledger;
  }}, 'synthetic', (_, status, body) => ({status, body}));
}
const sample = {id:'a',username:'fixture',createdAt:1,status:'pending'};
for (const [name, input] of [
  ['missing', Object.assign(new Error('do not echo'), {code:'ENOENT'})],
  ['unreadable', new Error('do not echo')],
  ['bad JSON', '{'],
  ['wrong type', '{"appeals":{}}'],
  ['partial row', JSON.stringify({appeals:[sample,null]})],
  ['missing identity', JSON.stringify({appeals:[{status:'pending'}]})],
  ['unconfirmed decision', JSON.stringify({appeals:[{...sample,status:'unknown'}]})],
]) test('appeals read: '+name+' must not look like an empty or completed queue', () => {
  const {status, body} = read(input);
  assert.equal(status,503);
  assert.equal(body.ok,false);
  assert.equal(body.code,'APPEALS_UNAVAILABLE');
  assert.equal('pending' in body || 'recent' in body,false);
  assert.doesNotMatch(JSON.stringify(body),/do not echo/);
});
test('appeals read: an explicitly empty ledger is valid', () => {
  assert.deepEqual(read('{"appeals":[]}'),{status:200,body:{ok:true,pending:[],recent:[]}});
  assert.equal(read('{"appeals":[]}', 'POST'),undefined);
});
test('appeals read: preserves B1, unified, and rebind queues and field allowlist', () => {
  const entries = [sample,{...sample,id:'b',type:'rebind',reasonCode:'REBIND',createdAt:2,extra:'private'},
    ...['done','rejected','approved'].map((status,i)=>({...sample,id:'c'+i,status,createdAt:i+3}))];
  const {status, body} = read(JSON.stringify({appeals:entries}));
  assert.equal(status,200);
  assert.equal(body.ok,true);
  assert.deepEqual(body.pending.map(a=>a.id),['b','a']);
  assert.deepEqual(body.recent.map(a=>a.status),['approved','rejected','done']);
  assert.doesNotMatch(JSON.stringify(body),/private/);
});
