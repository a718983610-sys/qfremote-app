'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const valid=()=>({users:{alice123:{totalSeconds:0,earn:{balance:5000,days:{},ledger:[],checkinDay:''}}}});
function open(file) {
  try{return require('./points-store.cjs').createPointsStore(file);}
  catch(error){
    if(error.code!=='MODULE_NOT_FOUND')throw error;
    const source=fs.readFileSync(require.resolve('./server'),'utf8');
    const start=source.indexOf('// ---------- 积分数据（'),end=source.indexOf('// 仅积分查询、福利页',start);
    return vm.runInNewContext(source.slice(start,end)+
      '\n({read:()=>pointsData,assertCurrent:()=>true,save:data=>{pointsData=data;savePoints();}})',{
      fs,path,POINTS_FILE:file,DATA_DIR:path.dirname(file),require,
    });
  }
}
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'growth-points-storage-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'points.json');fs.writeFileSync(file,JSON.stringify(valid()));return{file,store:open(file)};}
test('damage or disappearance after startup cannot be overwritten by a cached points ledger',t=>{
  for(const missing of [false,true]){
    const {file,store}=fixture(t),data=store.read();
    missing?fs.unlinkSync(file):fs.writeFileSync(file,'{torn');
    assert.throws(()=>store.save(data));if(!missing)assert.equal(fs.readFileSync(file,'utf8'),'{torn');
  }
});
test('two ledger instances reject stale writes rather than losing another account balance',t=>{
  const {file,store}=fixture(t),other=open(file),a=store.read(),b=other.read();
  a.users.bob12345={totalSeconds:0};store.save(a);
  b.users.alice123.earn.balance=9000;
  assert.throws(()=>other.save(b));assert.equal(JSON.parse(fs.readFileSync(file)).users.alice123.earn.balance,5000);
  assert.ok(JSON.parse(fs.readFileSync(file)).users.bob12345);
});
test('syntactically valid damaged wallets are held and their original bytes are preserved',t=>{
  for(const bad of [{users:[]},{users:{alice123:{totalSeconds:-1}}},{users:{alice123:{totalSeconds:0,earn:{balance:'5000',ledger:[]}}}}]){
    const {file}=fixture(t);const raw=JSON.stringify(bad);fs.writeFileSync(file,raw);
    const store=open(file);assert.throws(()=>store.read());assert.equal(fs.readFileSync(file,'utf8'),raw);
  }
});
test('a failed atomic publish preserves the original and can be retried without a duplicate update',t=>{
  const {file,store}=fixture(t),data=store.read(),before=fs.readFileSync(file,'utf8');
  data.users.alice123.earn.balance=3000;
  const rename=fs.renameSync;t.mock.method(fs,'renameSync',(a,b)=>{if(b===file)throw Error('fixture publish failure');return rename(a,b);});
  assert.throws(()=>store.save(data));assert.equal(fs.readFileSync(file,'utf8'),before);t.mock.restoreAll();
  store.save(data);assert.equal(open(file).read().users.alice123.earn.balance,3000);
});
test('an unfinished first write cannot be adopted as an empty ledger after restart',t=>{
  const {file}=fixture(t);fs.unlinkSync(file);fs.writeFileSync(file+'.tmp','{partial');
  assert.throws(()=>open(file).read());assert.equal(fs.readFileSync(file+'.tmp','utf8'),'{partial');
});
test('legacy records without an earn wallet remain readable and committed writes round trip',t=>{
  const {file}=fixture(t);fs.writeFileSync(file,JSON.stringify({users:{alice123:{totalSeconds:100}}}));
  const store=open(file),data=store.read();assert.equal(data.users.alice123.totalSeconds,100);
  store.save(data);assert.equal(JSON.stringify(open(file).read()),JSON.stringify(data));
});
test('a known failed first publish releases only its own temporary file so a live retry can finish',t=>{
  const {file}=fixture(t);fs.unlinkSync(file);const store=open(file);store.read();
  const rename=fs.renameSync;t.mock.method(fs,'renameSync',(a,b)=>{if(b===file)throw Error('first publish failed');return rename(a,b);});
  assert.throws(()=>store.save({users:{}}));t.mock.restoreAll();
  store.save({users:{}});assert.equal(JSON.stringify(open(file).read()),'{"users":{}}');
});
