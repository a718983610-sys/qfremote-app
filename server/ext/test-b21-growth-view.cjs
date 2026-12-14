'use strict';
// node --test server/ext/test-b21-growth-view.cjs
// Exercise the existing GET handler and persisted synthetic records only.
// No server, account, reward, manual claim or review action is started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const G = require('./growth-core');
const {createGrowthLedger} = require('./growth-ledger');
const source = fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
const start = source.indexOf("if (req.method === 'GET' && p === '/growth/api/me')");
const end = source.indexOf("if (req.method === 'POST' && p === '/growth/api/bind')",start);
assert.ok(start > 0 && end > start);
const get = new Function('req','p','res','growthLedger','authG','nowG','sendJson',source.slice(start,end));
const DAY = 86400000, at = G.ACTIVITY_END_EXCLUSIVE_MS - DAY, deadline = at + G.PERMANENT_PRO_CLAIM_WINDOW_MS;
const personal = {code:'SAMPLE11',owner:'sample',official:false,countAs:'user',beneficiary:'sample',
  createdAt:at - DAY,disabledAt:null,expiresAt:null};
const eligible = {username:'sample',status:'eligible',eligibleAt:at,deadlineMs:deadline,claimedAt:null,finalReview:null};
function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),'b21-read-'));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  const file = path.join(dataDir,'growth.json');
  const blank = createGrowthLedger({dataDir,lic:{}})._store();
  return (now,{entry=eligible,code=personal,founder=80,launched=true,penalty}={})=>{
    const record = structuredClone(blank);
    if (entry) record.eligibility.sample = entry;
    if (code) { record.codes.SAMPLE11 = code; record.codeByOwner.sample = 'SAMPLE11'; }
    if (penalty) record.penalties.sample = penalty;
    record.counters.sample = {normal:founder,founder};
    const original = JSON.stringify(record);
    fs.writeFileSync(file,original);
    const ledger = createGrowthLedger({dataDir,launched,lic:{}});
    const reply = get({method:'GET'},'/growth/api/me',{},ledger,{user:'sample'},now,
      (_,status,data)=>({status,data:JSON.parse(JSON.stringify(data))}));
    assert.equal(reply.status,200);
    assert.equal(reply.data.ok,true);
    assert.equal(fs.readFileSync(file,'utf8'),original);
    assert.deepEqual(ledger._store(),record);
    return reply.data;
  };
}

test('future eligibility is not yet claimable; start and 30-day endpoint are inclusive',t=>{
  const read=fixture(t);
  for (const now of [at-1,at,at+1,deadline-1,deadline,deadline+1]) {
    const row = read(now).eligibility;
    assert.equal(row.claimable,G.permanentProClaim(at,now).claimable);
    assert.equal(row.deadlineMs,deadline);
    assert.equal(row.status,'eligible');
  }
});
test('ordinary eligibility cannot borrow a stray extended deadline or a mismatched stored window',t=>{
  const read=fixture(t);
  const stale=read(deadline+1,{entry:{...eligible,extendedDeadlineMs:deadline+DAY}}).eligibility;
  assert.equal(stale.claimable,false);
  assert.equal(stale.deadlineMs,deadline);
  for (const broken of [{eligibleAt:null},{eligibleAt:0},{eligibleAt:String(at)},
    {deadlineMs:String(deadline)},{deadlineMs:deadline+DAY},{deadlineMs:null}]) {
    const e=read(at,{entry:{...eligible,...broken}}).eligibility;
    assert.equal(e.claimable,false);
    assert.equal(e.deadlineMs,null);
  }
});
test('only an explicit valid extension is usable, never a fallback to the ordinary deadline',t=>{
  const read=fixture(t), extended={...eligible,status:'eligible-extended'};
  for (const extendedDeadlineMs of [null,0,'later',String(deadline),at-1,1e20]) {
    const e=read(at,{entry:{...extended,extendedDeadlineMs}}).eligibility;
    assert.equal(e.claimable,false);
    assert.equal(e.deadlineMs,null);
  }
  const entry={...extended,extendedDeadlineMs:deadline+DAY};
  for (const now of [at-1,at,deadline+1,deadline+DAY,deadline+DAY+1]) {
    const e=read(now,{entry}).eligibility;
    assert.equal(e.claimable,now>=at && now<=deadline+DAY);
    assert.equal(e.deadlineMs,deadline+DAY);
  }
});
test('activity cutoff closes promotion, not historical after-sales; terminal receipt stays intact',t=>{
  const read=fixture(t);
  const closed=read(G.ACTIVITY_END_EXCLUSIVE_MS);
  assert.equal(closed.activity.state,'ended');
  assert.equal(closed.promotable,false);
  assert.equal(closed.code,null);
  assert.equal(closed.eligibility.claimable,true);
  for (const status of ['claimed','expired','revoked']) {
    const entry={...eligible,status,finalReview:status==='claimed'?'pending':null,
      claimedAt:status==='claimed'?at:null,extendedDeadlineMs:deadline+DAY};
    const e=read(at+1,{entry}).eligibility;
    assert.equal(e.claimable,false);
    assert.equal(e.status,status);
    assert.equal(e.finalReview,entry.finalReview);
    assert.equal(e.claimedAt,entry.claimedAt);
    assert.equal(e.deadlineMs,deadline+DAY);
  }
});
test('a foreign, official, expired, disabled or malformed mapping is not a promotable personal code',t=>{
  const read=fixture(t);
  for (const bad of [{owner:'another'},{official:true},{code:'OTHER123'},{expiresAt:at},
    {expiresAt:'later'},{disabledAt:at},{createdAt:at+1}]) {
    const view=read(at,{code:{...personal,...bad},founder:12,entry:null});
    assert.equal(view.promotable,false);
    assert.equal(view.code,null);
    assert.equal(view.eligibility,null);
    assert.equal(view.counts.founder,12);
  }
});
test('healthy code, 80th invite, suspension and closed entry keep independent display rules',t=>{
  const read=fixture(t);
  const open=read(at,{founder:79,code:{...personal,expiresAt:at+1}});
  assert.equal(open.promotable,true);
  assert.equal(open.code,personal.code);
  assert.equal(read(at).promotable,false);
  assert.equal(read(at).code,personal.code);
  assert.equal(read(at,{founder:0,penalty:{activityBanned:true}}).promotable,false);
  const off=read(at,{launched:false,founder:0,entry:null,code:null});
  assert.equal(off.code,null);
  assert.equal(off.promotable,false);
  assert.equal(off.activity.state,'not_launched');
});
