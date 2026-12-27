'use strict';
// node --test server/ext/test-b16-welfare.cjs
// Exercise the actual storage block and route bodies with a temporary ledger.
// No service startup, transport, production account, payment or redemption.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const pointsCore = require('./points-core');
const src = fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
const now = Date.UTC(2026,11,14,1), user = 'fixture', dev = 'fixture-device';
const me = '/points/api/me', welfare = '/points/api/welfare', checkin = '/points/api/checkin';
const id = 'welfare-'+'1'.repeat(32), second = 'welfare-'+'2'.repeat(32);
function slice(from,to) {
  const start = src.indexOf(from), end = src.indexOf(to,start);
  assert.ok(start >= 0 && end > start);
  return src.slice(start,end);
}
const storage = slice('let pointsData = ', '// X-17：');
const routes = slice("if (req.method === 'GET' && p === '/points/api/me')", "if (req.method === 'POST' && p === '/points/api/welfare/redeem')");
function fixture(t, initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'qf-b16-points-')), file = path.join(dir,'points.json');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  if (initial !== undefined) fs.writeFileSync(file, typeof initial === 'string' ? initial : JSON.stringify(initial));
  let clock = now, failWrites = false;
  // D02d: production now uses the shared strict store with a PID/random temp
  // name, so a fixed points.json.tmp directory no longer injects a disk fault.
  // Refuse writes on the actual fs object (also seen by the required shared
  // store) and restore the original method afterwards.
  const originalWrite = fs.writeFileSync;
  t.after(()=>{ fs.writeFileSync = originalWrite; });
  return {file, setNow(ms){clock=ms;}, boot(){
    const ctx = {
      pointsCore, fs, DATA_DIR:dir, POINTS_FILE:file, structuredClone, Date:class extends Date {static now(){return clock;}},
      require:(id)=>require(id.startsWith('.') ? path.resolve(__dirname,id) : id),
      resolveAuth:async req => req.signedOut ? null : {user}, denyIfBanned:()=>false, log(){},
      sendJson:(_,status,json)=>structuredClone({status,json})
    };
    return vm.runInNewContext(storage+'\n(async (p, signedOut=false) => {const req={method:p.endsWith("/checkin")?"POST":"GET",signedOut},res={};\n'+routes+'\n})',ctx);
  }, setFailWrites(v){failWrites=v; fs.writeFileSync = v ? function(){ throw Object.assign(new Error('fixture write refused'), { code: 'EIO' }); } : originalWrite;}};
}
function sample() {
  const rec = pointsCore.newRecord(now);
  pointsCore.ensureEarn(rec,now).balance=600;
  return {users:{[user]:rec},devices:{[user]:dev},deviceDays:{[dev]:{day:pointsCore.shanghaiDayKey(now),granted:9,usageSec:0,usageGranted:0}}};
}
function unavailable(r) {
  assert.equal(r.status,503);
  assert.equal(r.json.ok,false);
  assert.equal(r.json.code,'POINTS_UNAVAILABLE');
  for (const k of ['balance','points','earn','summary','records','offers']) assert.ok(!Object.hasOwn(r.json,k));
}

test('corrupt JSON and incomplete replacement do not become zero, empty history or +1 on either boot',async t=>{
  for (const data of ['{"users":', {users:[]}, undefined]) {
    const f=fixture(t,data);
    if(data===undefined) fs.writeFileSync(f.file+'.tmp','unfinished');
    const existing=data===undefined ? f.file+'.tmp' : f.file;
    const original=fs.readFileSync(existing);
    for(let i=0;i<2;i++){
      const run=f.boot();
      for(const p of [me,welfare,checkin]) {
        assert.equal((await run(p,true)).status,401);
        unavailable(await run(p));
      }
      assert.deepEqual(fs.readFileSync(existing),original);
      if(data===undefined) assert.equal(fs.existsSync(f.file),false);
    }
  }
});
test('failed first save is not cached as a valid account; retry after repair shows real zero',async t=>{
  const f=fixture(t), run=f.boot();
  f.setFailWrites(true);
  for(const p of [me,welfare,checkin]) unavailable(await run(p));
  assert.equal(fs.existsSync(f.file),false);
  f.setFailWrites(false);
  const first=await run(me);
  assert.equal(first.json.daysUsed,1);
  assert.equal(first.json.earn.balance,0);
  assert.ok(fs.existsSync(f.file));
  const good=await f.boot()(welfare);
  assert.equal(good.status,200);
  assert.deepEqual(good.json.summary,{balance:0,todayGranted:0,todayCap:10,checkinDone:false});
  assert.deepEqual(good.json.records,[]);
  assert.deepEqual(good.json.offers.map(o=>o.cost),[200,500,2000]);
});
test('check-in disk fault rolls back the account, ledger and shared device cap; exactly one subsequent grant survives restart',async t=>{
  const f=fixture(t,sample()), run=f.boot();
  const original=fs.readFileSync(f.file);
  f.setFailWrites(true);
  unavailable(await run(checkin));
  assert.deepEqual(fs.readFileSync(f.file),original);
  const view=(await run(me)).json.earn;
  assert.equal(view.deviceGrantedToday,9);
  assert.equal(view.checkinDone,false);
  assert.equal(view.balance,600);
  assert.deepEqual(view.ledger,[]);
  f.setFailWrites(false);
  const result=(await run(checkin)).json;
  assert.equal(result.ok,true);
  assert.equal(result.balance,601);
  assert.equal(result.earn.deviceGrantedToday,10);
  assert.equal(result.earn.checkinDone,true);
  const restart=f.boot();
  assert.equal((await restart(checkin)).json.code,'ALREADY_CHECKED_IN');
  assert.deepEqual((await restart(welfare)).json.summary,{balance:601,todayGranted:1,todayCap:10,checkinDone:true});
  const final=JSON.parse(fs.readFileSync(f.file));
  assert.equal(final.users[user].earn.ledger.length,1);
  assert.equal(final.deviceDays[dev].granted,10);
});
test('legacy usage migrates, shared-device cap is still binding and unrelated buckets are retained',async t=>{
  const data=sample(), rec=pointsCore.newRecord(now);
  rec.totalSeconds=7200*3;
  data.users[user]=rec;
  data.deviceDays[dev].granted=10;
  data.deviceDays.other={day:pointsCore.shanghaiDayKey(now),granted:4,usageSec:0,usageGranted:0};
  const f=fixture(t,data), run=f.boot();
  assert.equal((await run(me)).json.points,3);
  assert.equal((await run(welfare)).json.summary.balance,3);
  assert.equal((await run(checkin)).json.code,'DAILY_CAP');
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file)).deviceDays,data.deviceDays);
});
test('malformed existing balances and histories are not repaired into authoritative empty snapshots',async t=>{
  for(const broken of [{ledger:{}},{ledger:[null]},{balance:-2},{balance:'5'},{days:[]},{ledger:[{kind:'spend',delta:1,at:now}]}]) {
    const data=sample();
    Object.assign(data.users[user].earn,broken);
    const f=fixture(t,data),run=f.boot();
    for(const p of [me,welfare,checkin]) unavailable(await run(p));
    assert.deepEqual(JSON.parse(fs.readFileSync(f.file)),data);
  }
});
test('read-only spend facts require matching pending or later equal return; old or ambiguous entries never imply fulfillment',async t=>{
  const debit={kind:'spend',at:now-100,delta:-200,balance:400,welfareId:id,note:'福利兑换'};
  const refund={kind:'welfare_refund',at:now,delta:200,balance:600,welfareId:id};
  const pending={id,username:user,plan:'d1',cost:200};
  for(const [rows,intent,state] of [
    [[debit,refund],null,'refunded'], [[debit],pending,'pending'], [[debit],null,undefined],
    [[debit,{...refund,welfareId:second}],null,undefined], [[debit,{...refund,delta:500}],null,undefined],
    [[debit,refund,refund],null,undefined], [[refund,debit],null,undefined], [[debit,debit,refund],null,undefined],
    [[debit,refund],pending,undefined], [[debit],{...pending,cost:500},undefined],
    [[{...debit,welfareId:undefined,welfareState:'refunded'}],null,undefined]
  ]){
    const data=sample(), rec=data.users[user];
    rec.earn.ledger=rows;
    if(intent) rec.welfarePending=intent;
    const f=fixture(t,data), before=fs.readFileSync(f.file);
    const r=(await f.boot()(welfare)).json;
    assert.equal(r.records[0].welfareState,state);
    assert.equal(r.records[0].delta,-200);
    assert.ok(!Object.hasOwn(r,'welfarePending'));
    assert.deepEqual(fs.readFileSync(f.file),before);
  }
});
test('welfare history remains newest 20 spends; no inference from clipped history',async t=>{
  const data=sample();
  data.users[user].earn.ledger=Array.from({length:23},(_,i)=>({kind:'spend',at:now-i,delta:-200,balance:600,note:'记录'+i}));
  const {records}= (await fixture(t,data).boot()(welfare)).json;
  assert.equal(records.length,20);
  assert.equal(records[0].note,'记录22');
  assert.equal(records.at(-1).note,'记录3');
});

test('default empty check-in day, fractional usage and old day buckets without a high-water key remain readable',async t=>{
  const data=sample(), rec=data.users[user];
  rec.totalSeconds=7200.75;
  delete rec.earn.earnDayHigh;
  assert.equal(rec.earn.checkinDay,'');
  const run=fixture(t,data).boot();
  const r=(await run(me)).json;
  assert.equal(r.totalSeconds,7200);
  assert.equal(r.points,600);
  assert.equal(r.earn.checkinDone,false);
  assert.equal((await run(welfare)).json.summary.balance,600);
});
test('PT-D1: a successful read advances the in-memory high water even if the clock subsequently rolls back',async t=>{
  const f=fixture(t,sample()), run=f.boot(), next=now+86400000;
  f.setNow(next);
  assert.equal((await run(welfare)).json.summary.checkinDone,false);
  f.setNow(now);
  assert.equal((await run(checkin)).json.ok,true);
  const saved=JSON.parse(fs.readFileSync(f.file));
  assert.equal(saved.users[user].earn.checkinDay,pointsCore.shanghaiDayKey(next));
  f.setNow(next);
  assert.equal((await run(checkin)).json.code,'ALREADY_CHECKED_IN');
});
