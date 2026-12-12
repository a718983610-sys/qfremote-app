import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, deferred, tick } from './load-app.mjs';

test('late device lookup cannot refill an invalidated account cache', async (t) => {
  const { w, run } = loadApp(t); const d = deferred(); w.lookup = d.promise;
  run('lockApi=()=>lookup; startSlowProbe=()=>{};');
  const pending = run('fetchNodeMap({deferSlow:true})'); run('invalidateNodeMap()');
  d.resolve({ status: 200, json: { devices: [{ id: 'old-node', name: 'old' }] } }); await pending;
  assert.equal(run('nodeIdFor("old")'), ''); assert.equal(run('ensureNodeMap().at'), 0);
});

test('late rejected lookup cannot stamp the new account cache', async (t) => {
  const { w, run } = loadApp(t); const d = deferred(); w.lookup = d.promise;
  run('lockApi=()=>lookup; startSlowProbe=()=>{};');
  const pending = run('fetchNodeMap({deferSlow:true})'); run('invalidateNodeMap()');
  d.resolve(Promise.reject(Error('offline'))); await pending;
  assert.equal(run('ensureNodeMap().at'), 0);
});

test('switching accounts clears old devices, profile, points and admin state even when stats fails', async (t) => {
  const { run } = loadApp(t);
  run(`S.auth='in';S.user='old';S.isAdmin=true;S.points={balance:99};S.stats={devices:[{name:'old'}]};MyProfile={username:'old'};
    applyLockDevices([{id:'old-node',name:'old'}]);
    api=async p=>p==='/license/api/me'?{status:200,json:{ok:true,username:'new'}}:{status:0};`);
  await run('checkSessionInner(true)');
  assert.equal(run('S.user'), 'new'); assert.equal(run('S.isAdmin'), false);
  assert.equal(run('S.stats'), null); assert.equal(run('S.points'), null); assert.equal(run('MyProfile'), null);
  assert.equal(run('nodeIdFor("old")'), '');
});

test('a late profile response cannot rename a new account', async (t) => {
  const { w, run } = loadApp(t); const d = deferred(); w.reply = d.promise;
  run(`S.auth='in';S.user='old';api=()=>reply;`); const pending = run('refreshMyProfile()');
  run(`S.sessGen++;S.user='new';`); d.resolve({ status: 200, json: { ok: true, username: 'old', effectiveNickname: 'Old' } }); await pending;
  assert.equal(run('S.user'), 'new'); assert.equal(run('MyProfile'), null);
});

test('a late ban response cannot lock the next account', async (t) => {
  const d = deferred(); const { run } = loadApp(t, { fetch: () => d.promise });
  run(`S.auth='in';S.user='old';`); const pending = run('api("/license/api/me")');
  run(`S.sessGen++;S.user='new';`); d.resolve({ status: 403, ok: false, text: async () => '{"ok":false,"code":"ACCOUNT_BANNED"}' }); await pending;
  assert.equal(run('BanLock.active()'), false);
});

test('new account checks do not share the old account single flight', async (t) => {
  const { w, run } = loadApp(t); const a = deferred(), b = deferred(); w.a = a.promise; w.b = b.promise;
  run('checkSessionInner=()=>a;'); const first = run('checkSession(true)');
  run('S.sessGen++;checkSessionInner=()=>b;'); const second = run('checkSession(true)');
  let result; Promise.resolve(second).then((v) => { result = v; }); b.resolve('new'); await tick();
  a.resolve('old'); await first; assert.equal(result, 'new');
});

test('logout completion cannot erase an account signed in while logout was pending', async (t) => {
  const { w, run } = loadApp(t); const d = deferred(); w.reply = d.promise;
  run(`S.auth='in';S.user='old';confirmModal=(a,b,c,fn)=>{window.confirmLogout=fn;};api=()=>reply;`);
  await run('doLogout()'); const pending = w.confirmLogout();
  run(`S.sessGen++;S.auth='in';S.user='new';S._manualLogout=false;ManualLogout.clear();`);
  d.resolve({ status: 200 }); await pending;
  assert.equal(run('S.user'), 'new'); assert.equal(run('S.auth'), 'in');
});

test('remembered credentials remove legacy plaintext passwords', (t) => {
  const { w, run } = loadApp(t);
  w.localStorage.setItem('qf-console-cred', JSON.stringify({ u: 'account', p: 'test-only-password' }));
  run('SavedCred.load()'); assert.equal(JSON.parse(w.localStorage.getItem('qf-console-cred')).p, undefined);
  run(`SavedCred.save('account','test-only-password')`);
  assert.equal(JSON.parse(w.localStorage.getItem('qf-console-cred')).p, undefined);
});

function setupChat(run) {
  run(`S.auth='in';S.user='me';CH.currentWith='peer';CHV={view:document.getElementById('view'),hooks:{}};
    CHV.view.innerHTML='<input id="chInput" value="message">';
    chConvKey=async()=>({});window.QFChatCrypto={sealMessage:()=>({nonce:'test',cipher:'test'})};`);
}

test('a failed send keeps the input available for retry', async (t) => {
  const { w, run } = loadApp(t); setupChat(run); run(`cq=async()=>{throw Error('offline')};`);
  await run('chSendMessage()'); assert.equal(w.document.getElementById('chInput').value, 'message');
});

test('duplicate clicks while sending produce only one request', async (t) => {
  const { w, run } = loadApp(t); setupChat(run); const d = deferred(); w.reply = d.promise;
  run(`window.sends=0;cq=async()=>{window.sends++;return reply;};chVaultAppend=async()=>{};chAppendMessageDom=()=>{};chRefreshMeta=async()=>{};chMarkRead=async()=>{};`);
  const first = run('chSendMessage()'); await tick();
  w.document.getElementById('chInput').value = 'message'; const second = run('chSendMessage()'); await tick();
  d.resolve({ id: 'm', seq: 1, at: 1 }); await Promise.all([first, second]); assert.equal(w.sends, 1);
});

test('an account change during vault save cannot mutate new account read state', async (t) => {
  const { w, run } = loadApp(t); setupChat(run); const d = deferred(); w.reply = d.promise;
  run(`cq=async()=>({id:'m',seq:5,at:1});chVaultAppend=()=>reply;chRefreshMeta=async()=>{};`);
  const pending = run('chSendMessage()'); await tick(); run(`chatResetAll();S.user='new';`); d.resolve(); await pending;
  assert.equal(run('CH.convSeenSeq.peer'), undefined); assert.equal(run('CH.lastOutSeq.peer'), undefined);
});

test('recall confirmation opened under an old account cannot send as a new account', async (t) => {
  const { w, run } = loadApp(t);
  run(`confirmModal=(a,b,c,fn)=>{window.confirmRecall=fn;};window.calls=0;cq=async()=>{window.calls++;return {};};`);
  await run(`chRecallMessage('message')`); run('chatResetAll()'); await w.confirmRecall(); assert.equal(w.calls, 0);
});

test('malformed chat events cannot corrupt the poll cursor', async (t) => {
  const { run } = loadApp(t);
  run(`CHV={view:document.getElementById('view'),hooks:{}};CH.lastEventSeq=3;
    cq=async()=>({events:[null,{seq:Infinity},{seq:'99'},{seq:4,type:'tomb',msgIds:[]}]});`);
  await run('chPollRound()'); assert.equal(run('CH.lastEventSeq'), 4);
});

test('a truncated download cannot be saved and acknowledged as complete', async (t) => {
  const { w, run } = loadApp(t, { fetch: async () => new Response('ab', { headers: { 'Content-Length': '3' } }) });
  let saved = false; w.URL.createObjectURL = () => { saved = true; return 'blob:test'; }; w.URL.revokeObjectURL = () => {};
  await assert.rejects(run(`downloadStagedFile('id','file')`)); assert.equal(saved, false);
});

test('the upload idle timer resolves immediately on abort', async (t) => {
  let xhr, timer;
  class XHR { constructor() { xhr = this; this.upload = {}; } open() {} setRequestHeader() {} send() {} abort() {} }
  const { run } = loadApp(t, { XMLHttpRequest: XHR, setInterval: (f) => { timer = f; return 1; } });
  const pending = run('xhrSendFile({})'); let result; Promise.resolve(pending).then((r) => { result = r; });
  if (xhr.onabort) xhr.onabort(); await tick();
  // Finish the original implementation too, keeping the regression run finite.
  if (!result) { xhr.onerror(); await pending; }
  assert.equal(!!result && result.aborted, true); assert.equal(typeof timer, 'function');
});

test('an old slow node probe cannot clear the new probe single flight', async (t) => {
  const { w, run } = loadApp(t); const a = deferred(), b = deferred(); w.a = a.promise; w.b = b.promise;
  run('fetchControlNodes=()=>a;startSlowProbe();invalidateNodeMap();fetchControlNodes=()=>b;startSlowProbe();window.currentFlight=nodeMapSlowInflight;');
  a.resolve({ group: [{ _id: 'old-node', name: 'old' }] }); await tick();
  assert.equal(run('nodeIdFor("old")'), ''); assert.equal(run('nodeMapSlowInflight===window.currentFlight'), true);
  b.resolve({ group: [{ _id: 'new-node', name: 'new' }] }); await tick(); assert.equal(run('nodeIdFor("new")'), 'new-node');
});

test('a late device page cannot write stats for a new account', async (t) => {
  const { w, run } = loadApp(t); const d = deferred(); w.reply = d.promise;
  run(`fetchNodeMap=async()=>({});api=()=>reply;`);
  const pending = run(`Views.devices(document.getElementById('view'),null,renderSeq)`);
  run(`S.sessGen++;S.stats=null;`); d.resolve({ status: 200, json: { ok: true, devices: [{ name: 'old' }] } }); await pending;
  assert.equal(run('S.stats'), null);
});

test('a late points page cannot replace new account points', async (t) => {
  const { w, run } = loadApp(t); const d = deferred(); w.reply = d.promise;
  run('api=()=>reply;'); const pending = run(`Views.points(document.getElementById('view'))`);
  run('S.sessGen++;S.points=null;'); d.resolve({ status: 200, json: { ok: true, points: 99 } }); await pending;
  assert.equal(run('S.points'), null);
});

test('confirmation dialogs cannot run actions after the account changes', (t) => {
  const { w, run } = loadApp(t);
  run(`window.confirmed=false;confirmModal('test','test','confirm',()=>{window.confirmed=true});S.sessGen++;`);
  w.document.querySelector('.mops .btn:not(.grey)').click(); assert.equal(w.confirmed, false);
});

test('a stale lock panel cannot render controls for the next account', async (t) => {
  const { w, run } = loadApp(t); const d = deferred(); w.reply = d.promise;
  run(`document.getElementById('view').innerHTML='<div id="lockBody">pending</div>';fetchNodeMap=()=>reply;`);
  const pending = run(`initLockPanel(document.getElementById('view'),'device')`);
  run('S.sessGen++;'); d.resolve({ lockStatus: 'ok', lockDevices: [{ id: 'node', name: 'device', component: true, locked: false }] }); await pending;
  assert.equal(w.document.getElementById('lockBody').textContent, 'pending');
});

test('a delayed login cannot replace the account that signed in later', async (t) => {
  const d = deferred(); const { run } = loadApp(t, { fetch: () => d.promise });
  const pending = run(`doLogin('old','test-only',false)`);
  run(`S.sessGen++;S.auth='in';S.user='new';`);
  d.resolve({ headers: new Headers(), body: { cancel: async () => {} } });
  assert.equal((await pending).ok, false); assert.equal(run('S.user'), 'new');
});

test('a complete download is saved with the exact received bytes', async (t) => {
  const { w, run } = loadApp(t, { fetch: async () => new Response('abc', { headers: { 'Content-Length': '3' } }) });
  let blob; w.URL.createObjectURL = (value) => { blob = value; return 'blob:test'; }; w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = () => {};
  assert.equal(await run(`downloadStagedFile('id','file')`), 3); assert.equal(blob.size, 3);
});

test('an upload send exception resolves with failure and clears the idle timer', async (t) => {
  let cleared = false;
  class XHR { constructor() { this.upload = {}; } open() {} setRequestHeader() {} send() { throw Error('send failed'); } }
  const { run } = loadApp(t, { XMLHttpRequest: XHR, setInterval: () => 1, clearInterval: () => { cleared = true; } });
  assert.equal((await run('xhrSendFile({})')).ok, false); assert.equal(cleared, true);
});
