'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
function open(file, options) {
  try { return require('../register/registration-state.cjs').createRegistrationState(file, options); }
  catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND') throw e;
    const source = fs.readFileSync(require.resolve('../register/server'), 'utf8');
    const start = source.indexOf('  let state = { devices:');
    const end = source.indexOf('  function log(', start);
    return vm.runInNewContext(source.slice(start, end) +
      '\n({read:()=>state,save:next=>{state=next;saveState()}})', { fs, stateFile: file });
  }
}
function fileFor(t, bytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-reg-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  if (bytes !== undefined) fs.writeFileSync(file, bytes);
  return file;
}
test('startup corruption and malformed registration records are preserved and unavailable', t => {
  for (const bad of ['{broken', '{}', '{"devices":[],"ipWindows":{}}',
    '{"devices":{"x":{"fails":"0"}},"ipWindows":{}}', '{"devices":{},"ipWindows":{"ip":"not-an-array"}}']) {
    const file = fileFor(t, bad);
    assert.throws(() => open(file).read());
    assert.equal(fs.readFileSync(file, 'utf8'), bad);
  }
});
test('damage arriving after startup cannot be overwritten from cached state', t => {
  const file = fileFor(t, '{"devices":{},"ipWindows":{}}'), store = open(file);
  const data = store.read();
  fs.writeFileSync(file, '{damaged-after-start');
  assert.throws(() => store.save(data));
  assert.equal(fs.readFileSync(file, 'utf8'), '{damaged-after-start');
});
test('stale state writers cannot erase another committed IP window', t => {
  const file = fileFor(t, '{"devices":{},"ipWindows":{}}'), first = open(file), stale = open(file);
  const a = first.read(), b = stale.read();
  a.ipWindows['8.8.8.8'] = [Date.now()];
  first.save(a);
  const saved = fs.readFileSync(file, 'utf8');
  b.ipWindows['1.1.1.1'] = [Date.now()];
  assert.throws(() => stale.save(b));
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
});
test('fresh startup can persist valid state, while a missing known file and interrupted prior write are refused', t => {
  const file = fileFor(t), store = open(file), data = store.read();
  data.ipWindows['8.8.8.8'] = [Date.now()];
  store.save(data);
  fs.unlinkSync(file);
  assert.throws(() => store.read());
  fs.writeFileSync(file + '.tmp', 'unfinished');
  assert.throws(() => open(file).read());
});
test('a damaged successful-registration JSONL is never treated as an empty or writable receipt ledger', t => {
  const file = fileFor(t, '{"devices":{},"ipWindows":{}}'), receipts = file + '.receipts';
  for (const bad of ['{broken', 'null\n', '{"username":"alice123","at":"invalid-date"}\n']) {
    fs.writeFileSync(receipts, bad);
    assert.throws(() => open(file, { priorReceipts: receipts }).read());
    assert.equal(fs.readFileSync(receipts, 'utf8'), bad);
  }
});
