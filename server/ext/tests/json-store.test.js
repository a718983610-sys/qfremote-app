const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createJsonStore,record}=require('../json-store');
function setup(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-store-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'state.json');return {file,store:()=>createJsonStore(file,()=>({users:{}}),v=>record(v.users))};}
test('D02 standalone deployment copies stay identical',()=>{const source=fs.readFileSync(require.resolve('../json-store'),'utf8');for(const service of ['friends','register','loginshim'])assert.equal(fs.readFileSync(path.join(__dirname,'../../',service,'json-store.js'),'utf8'),source);});
test('D02 initialize, save, reload and update retain old entries',t=>{const {store}=setup(t);const a=store(),v=a.read();v.users.old={};a.save(v);const b=store();b.update(x=>{x.users.new={};});assert.deepEqual(Object.keys(b.read().users),['old','new']);});
for(const raw of ['{','null','[]','{"users":[]}','{}'])test('D02 refuses damaged data and leaves bytes intact '+raw,t=>{const {file,store}=setup(t);fs.writeFileSync(file,raw);assert.throws(()=>store().read(),{code:'STORE_UNAVAILABLE'});assert.equal(fs.readFileSync(file,'utf8'),raw);});
test('D02 cannot recreate a lost initialized file in process or after restart',t=>{const {file,store}=setup(t);const a=store(),v=a.read();a.save(v);fs.unlinkSync(file);assert.throws(()=>a.save(v),{code:'STORE_UNAVAILABLE'});assert.throws(()=>store().read(),{code:'STORE_UNAVAILABLE'});assert.equal(fs.existsSync(file),false);});
test('D02 stale writer and concurrent writer cannot overwrite newer data',t=>{const {file,store}=setup(t);const a=store(),v=a.read();a.save(v);const b=store(),old=b.read();a.update(x=>{x.users.new={};});assert.throws(()=>b.save(old),{code:'STORE_CONFLICT'});assert.ok(a.read().users.new);fs.writeFileSync(file+'.lock','fixture');assert.throws(()=>a.save(a.read()),{code:'STORE_BUSY'});});
test('D02 read error does not become an empty state',t=>{const {file,store}=setup(t);fs.mkdirSync(file);assert.throws(()=>store().read(),{code:'STORE_UNAVAILABLE'});assert.ok(fs.statSync(file).isDirectory());});
