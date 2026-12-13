'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createGrowthLedger} = require('./growth-ledger');
const now = Date.parse('2029-03-01T00:00:00+08:00');
const source = fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
const unavailable = {ok:false,code:'GROWTH_UNAVAILABLE',msg:'邀请活动账本暂不可用，请稍后再试。'};
// Only compile the existing read branches. All fixtures use temporary local storage.
function route(start,end) {
  const i = source.indexOf(start), j = source.indexOf(end,i);
  assert.ok(i>0 && j>i);
  const fn = new Function('req','res','p','growthLedger','Date','sendJson','authG','nowG',
    source.slice(i,j));
  return (p,ledger)=>fn({method:'GET'},{},p,ledger,{now:()=>now},(_,status,body)=>({status,body}),{user:'sample'},now);
}
const pub = route('// BEGIN growth-public-read','// END growth-public-read');
const me = route("if (req.method === 'GET' && p === '/growth/api/me')","if (req.method === 'POST' && p === '/growth/api/bind')");
const admin = route("if (!growthLedger) return sendJson(res, 503, { ok: false, code: 'GROWTH_UNAVAILABLE' });\n        const nowGA", 'const bodyGA');
function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),'qfr-invite-'));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  const open = ()=>createGrowthLedger({dataDir,lic:{},launched:true});
  return {dataDir,open,file:path.join(dataDir,'growth.json')};
}
for (const [name,suffix,raw] of [
  ['invalid JSON','','{'],
  ['invalid map','',JSON.stringify({version:1,codes:null,relations:[]})],
  ['legacy quarantine','.corrupt-123','{'],
  ['interrupted initial write','.tmp-123','{}']
]) test('growth unavailable across two launches: '+name,t=>{
  const {open,file,dataDir} = fixture(t);
  fs.writeFileSync(file+suffix,raw);
  for (let i=0;i<2;i++) {
    const ledger = open();
    assert.equal(pub('/growth/api/activity',ledger).status,503);
    assert.deepEqual(me('/growth/api/me',ledger),{status:503,body:unavailable});
    for (const p of ['/admin/api/growth/overview','/admin/api/growth/official-codes']) {
      assert.deepEqual(admin(p,ledger),{status:503,body:unavailable});
    }
    assert.deepEqual(ledger.viewOf('sample',now),unavailable);
    assert.deepEqual(ledger.adminOverview(now),unavailable);
    assert.deepEqual(ledger.ensureInviteCode('sample',now),unavailable);
    assert.deepEqual(fs.readdirSync(dataDir),['growth.json'+suffix]);
    assert.equal(fs.readFileSync(file+suffix,'utf8'),raw);
  }
});
test('clean first launch and valid restart: read views do not allocate counters, write a file, or change records',t=>{
  const {open,file} = fixture(t);
  const ledger = open();
  assert.equal(pub('/growth/api/activity',ledger).body.state,'open');
  assert.equal(ledger.viewOf('sample',now).ok,true);
  assert.equal(admin('/admin/api/growth/overview',ledger).body.codes,0);
  assert.equal(fs.existsSync(file),false);
  assert.deepEqual(ledger._store().counters,{});
  const saved = structuredClone(ledger._store());
  saved.codes.EXAMPLE = {code:'EXAMPLE',official:true,owner:null,createdAt:now};
  const raw = JSON.stringify(saved);
  fs.writeFileSync(file,raw);
  const again = open();
  assert.equal(again.adminOverview(now).officialCodes.length,1);
  assert.equal(again.viewOf('sample',now).ok,true);
  assert.deepEqual(again._store(),saved);
  assert.equal(fs.readFileSync(file,'utf8'),raw);
});
