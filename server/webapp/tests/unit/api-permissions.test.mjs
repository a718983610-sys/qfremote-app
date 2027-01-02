import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, tick, deferred } from './load-app.mjs';

const items = { screen: true, input: false, clipboard: true, files: true, audio: false, system: false };
const full = Object.fromEntries(Object.keys(items).map(name => [name, true]));
const response = settings => ({ status: 200, json: { ok: true, settings } });
async function page(t, permissions) {
  const {w, run} = loadApp(t);
  w.fixtureApi = async (url, options) => url.endsWith('/permissions')
    ? permissions(options?.json)
    : { status: 200, json: { ok: true, keys: [] } };
  run("S.auth='in';S.user='a';api=window.fixtureApi;window.pending=Views.apikeys(document.getElementById('view'))");
  await run('window.pending');
  await tick();
  return { run, get: selector => w.document.querySelector(selector) };
}

test('An incomplete permissions reply leaves controls unavailable, retry restores actual choices', async t => {
  let reads = 0;
  const {get} = await page(t, () => response(++reads === 1 ? { master: true, items: {input: true} } : {master:true, items}));
  assert.equal(get('[data-perm=input]').disabled, true);
  assert.equal(get('#ak-gen').disabled, false);
  assert.equal(get('#ak-perm-retry').hidden, false);
  get('#ak-perm-retry').click();
  await tick();
  assert.equal(reads, 2);
  assert.equal(get('[data-perm=master]').checked, true);
  assert.equal(get('[data-perm=screen]').checked, true);
  assert.equal(get('[data-perm=input]').checked, false);
  assert.equal(get('[data-perm=input]').disabled, false);
});
test('Enable all writes every item in one request, with no concurrent overwrite', async t => {
  const pending = deferred(), writes = [];
  const {get} = await page(t, patch => {
    if (!patch) return response({master:false, items});
    writes.push(JSON.parse(JSON.stringify(patch)));
    return pending.promise;
  });
  get('#ak-perm-all').click();
  get('[data-perm=screen]').click();
  assert.deepEqual(writes, [{ master: true, items: full }]);
  pending.resolve(response({master:true, items:full}));
  await tick();
  for (const key of ['master', ...Object.keys(full)]) assert.equal(get('[data-perm='+key+']').checked, true);
});
test('A lost write response triggers a read without repeating the update', async t => {
  const calls = [];
  const {get} = await page(t, patch => {
    calls.push(patch ? JSON.parse(JSON.stringify(patch)) : 'read');
    if (patch) throw Error('offline');
    return response({master:true, items:{...items,input:calls.length > 1}});
  });
  get('[data-perm=input]').click();
  await tick();
  assert.deepEqual(calls, ['read', { items:{input:true} }, 'read']);
  assert.equal(get('[data-perm=input]').checked,true);
  assert.equal(get('[data-perm=input]').disabled,false);
});
test('An old account page cannot submit another change or repaint when a write resolves late', async t => {
  const pending = deferred();
  let writes = 0;
  const {get,run} = await page(t, patch => {
    if (!patch) return response({master:true, items});
    writes++;
    return pending.promise;
  });
  const button = get('#ak-perm-all'), control = get('[data-perm=input]');
  button.click();
  run("S.user='b';S.sessGen++");
  pending.resolve(response({master:true, items:full}));
  await tick();
  assert.equal(control.checked,false);
  button.disabled=false; button.click();
  assert.equal(writes,1);
});
