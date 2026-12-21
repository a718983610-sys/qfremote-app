import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, deferred } from './load-app.mjs';

test('an account switch clears the old device map, profile, privilege and points when stats fails', async () => {
  const ctx = loadApp();
  ctx.run(`S.auth='in'; S.user='old'; S.isAdmin=true; S.points={balance:99}; S.stats={devices:[{name:'old-pc'}]};
    applyLockDevices([{id:'old-node',name:'old-pc'}]);
    api=async p => p==='/license/api/me' ? {status:200,json:{ok:true,username:'new',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}} : {status:0};`);
  assert.equal(await ctx.run('checkSessionInner(true)'), true);
  assert.equal(ctx.run('S.user'), 'new');
  assert.equal(ctx.run('S.isAdmin'), false);
  assert.equal(ctx.run('S.points'), null);
  assert.equal(ctx.run('S.stats'), null);
  assert.equal(ctx.run('nodeIdFor("old-pc")'), '');
});

test('retired device lookup never asks the compatibility transport or populates account cache', async () => {
  const ctx = loadApp();
  ctx.run(`let legacyLookupCalls = 0;
    lockApi = async () => { legacyLookupCalls++; throw Error('unexpected legacy lookup'); };`);
  const previous = ctx.run('fetchNodeMap({deferSlow:true})');
  ctx.run('invalidateNodeMap();');
  assert.equal((await previous).lockStatus, 'unavailable');
  assert.equal(ctx.run('legacyLookupCalls'), 0);
  assert.equal(ctx.run('ensureNodeMap().at'), 0);
  assert.equal(ctx.run('ensureNodeMap().byId.size'), 0);
});

test('retired directory no longer contains a switch or a compatibility fetch branch', async () => {
  const ctx = loadApp();
  assert.equal(ctx.run('typeof meshRouteAvailable'), 'undefined');
  assert.doesNotMatch(ctx.run('fetchNodeMap.toString()'), /lockApi|startSlowProbe|meshRouteAvailable/);
  ctx.run(`lockApi = () => { throw Error('retired compatibility lookup'); };`);
  const stale = await ctx.run('fetchNodeMap({ force: true })');
  stale.byId.set('stale-fixture-device','fixture');
  const clean = await ctx.run('fetchNodeMap({ deferSlow: false })');
  assert.equal(clean.lockStatus, 'unavailable');
  assert.equal(clean.byId.size, 0);
  assert.equal(clean.byName.size, 0);
  assert.equal(clean.lockDevices.length, 0);
});

test('the retired browser control probe is absent but current account and directory checks remain', () => {
  const ctx = loadApp();
  for (const name of ['fetchControlNodes','controlNodeGroups','applyControlNodes',
    'startSlowProbe','probeControlSessionOnce','checkSessionIdentity','refreshDevRowIds','resolveDeviceId','checkPresence']) {
    assert.equal(ctx.run('typeof '+name), 'undefined', name);
  }
  for (const name of ['qfPostProduct','checkSessionInner','qfReadNativeView','invalidateNodeMap']) {
    assert.equal(ctx.run('typeof '+name), 'function', name);
  }
});

test('retired retry only renders the old-link notice in its still-current view', async () => {
  const ctx = loadApp();
  ctx.run(`let retiredCalls = 0, retiredTraffic = [];
    api = async pathname => { retiredTraffic.push(pathname); return {status:503}; };
    Views.session = () => { retiredCalls++; };`);
  await ctx.run(`(async () => {
    S.route = {name:'devices'};
    await retryFromMask({isConnected:true});
    S.route = {name:'session'};
    await retryFromMask({isConnected:false});
    await retryFromMask({isConnected:true});
  })()`);
  assert.equal(ctx.run('retiredCalls'), 1);
  assert.equal(ctx.run('retiredTraffic.length'), 0);
});

test('new account checks do not reuse an old account single flight', async () => {
  const ctx = loadApp();
  const old = deferred(), current = deferred();
  ctx.oldCheck = old.promise; ctx.newCheck = current.promise;
  ctx.run('QFHooks.checkSessionInner=()=>oldCheck;');
  const first = ctx.run('checkSession(true)');
  ctx.run('S.sessGen++; QFHooks.checkSessionInner=()=>newCheck;');
  const second = ctx.run('checkSession(true)');
  current.resolve('new');
  let actual;
  Promise.resolve(second).then((v) => { actual = v; });
  await new Promise(setImmediate);
  assert.equal(actual, 'new');
  old.resolve('old');
  await first;
});

test('a login response completing after an identity change cannot replace the new account', async () => {
  const d = deferred();
  const ctx = loadApp({ fetch: () => d.promise });
  const pending = ctx.run(`doLogin('old','test-only',false)`);
  ctx.run(`S.sessGen++; S.auth='in'; S.user='current';`);
  d.resolve({ headers: new Headers(), body: { cancel: async () => {} } });
  assert.equal((await pending).ok, false);
  assert.equal(ctx.run('S.user'), 'current');
});

test('device snapshots and chat drafts use distinct storage keys for each account', async () => {
  const ctx = loadApp();
  ctx.run(`S.user='alice'; QFStore.setDoc('devices',[{name:'alice-pc'}]); chSaveDraft('peer','alice draft');
    S.user='bob'; QFStore.seedDocs({devices:[]}); QFStore.setDoc('devices',[{name:'bob-pc'}]); chSaveDraft('peer','bob draft');`);
  const alice = await ctx.run(`QFLocal.load('docs',qfAccountStorageKey('devices','alice'))`);
  const bob = await ctx.run(`QFLocal.load('docs',qfAccountStorageKey('devices','bob'))`);
  assert.equal(alice.value[0].name, 'alice-pc');
  assert.equal(bob.value[0].name, 'bob-pc');
  assert.equal((await ctx.run(`QFLocal.load('drafts',qfAccountStorageKey('chat:peer','alice'))`)).text, 'alice draft');
  assert.equal((await ctx.run(`QFLocal.load('drafts',qfAccountStorageKey('chat:peer','bob'))`)).text, 'bob draft');
});

test('catchup makes progress across its page budget without skipping unprocessed messages', async () => {
  const ctx = loadApp();
  ctx.run(`S.user='me'; CHV={view:{querySelector:()=>null},hooks:{}}; CH.lastEventSeq=0;
    chConvKey=async()=>({}); window.QFChatCrypto={openMessage:()=> 'text'};
    chVaultAppend=async(id,other,dir,at,text)=>{CH.history[id]={id,with:other,dir,at,text};};
    cq=async(method,p)=> {const since=Number(new URL(p,'https://test').searchParams.get('since'));
      return {ok:true,hasMore:since<11,nextSince:since+1,messages:[{id:'m'+(since+1),seq:since+1,from:'peer',to:'me'}]};};`);
  assert.equal(await ctx.run('chCatchUp()'), false);
  assert.equal(ctx.run('CH.lastEventSeq'), 10);
  assert.equal(await ctx.run('chCatchUp()'), true);
  assert.equal(ctx.run('Object.keys(CH.history).length'), 12);
});

test('old API ban signals cannot lock a newly signed-in account', async () => {
  const d = deferred();
  const ctx = loadApp({ fetch: () => d.promise });
  ctx.run(`S.auth='in'; S.user='old';`);
  const pending = ctx.run('api("/license/api/me")');
  ctx.run(`S.sessGen++; S.user='new';`);
  d.resolve({ status: 403, ok: false, text: async () => JSON.stringify({ ok: false, code: 'ACCOUNT_BANNED' }) });
  await pending;
  assert.equal(ctx.run('BanLock.active()'), false);
});

test('failed chat catchup leaves the poll cursor available for retry', async () => {
  const ctx = loadApp();
  ctx.run(`S.user='me'; CHV={view:{},hooks:{}}; CH.lastEventSeq=3;
    cq=async (method,p)=>p.includes('/poll?') ? {ok:true,gap:true,maxSeq:100,events:[{seq:100,type:'tomb',msgIds:[]}]} : Promise.reject(Error('offline'));`);
  await ctx.run('chPollRound()');
  assert.equal(ctx.run('CH.lastEventSeq'), 3);
});
