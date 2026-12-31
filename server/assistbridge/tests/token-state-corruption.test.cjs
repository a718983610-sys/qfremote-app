'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {TokenStore}=require('../src/tokens');
const {fixture,NODE}=require('./control-fixture.cjs');const {Readable}=require('node:stream');
function file(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-token-state-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return path.join(dir,'tokens.json');}
test('bad JSON, invalid root and ambiguous credential envelopes cannot be replaced or authorize a newly added token',t=>{
 for(const raw of ['{broken\n','[]','{"tokens":[],"records":[]}',
   '{"records":[{"id":"broken","role":"assistant","plaintextHash":"bad"}]}']){
  const target=file(t);fs.writeFileSync(target,raw);const store=new TokenStore(target),made=TokenStore.generate('assistant');
  assert.throws(()=>store.add(made.record),{code:'TOKEN_STORE_INVALID'});
  assert.equal(fs.readFileSync(target,'utf8'),raw);assert.equal(store.verify(made.plaintext),null);
 }
});
test('damage after load is preserved, existing authorization is not health-gated, and restoration permits a retry',t=>{
 const target=file(t),store=new TokenStore(target),old=TokenStore.generate('assistant');store.add(old.record);
 const before=fs.readFileSync(target),made=TokenStore.generate('assistant');fs.writeFileSync(target,'{damaged-after-load');
 assert.throws(()=>store.add(made.record),{code:'TOKEN_STORE_CHANGED'});
 assert.equal(fs.readFileSync(target,'utf8'),'{damaged-after-load');assert.ok(store.verify(old.plaintext));assert.equal(store.verify(made.plaintext),null);
 fs.writeFileSync(target,before);store.add(made.record);assert.ok(new TokenStore(target).verify(made.plaintext));
});
test('a stale writer cannot erase a token another store has already committed',t=>{
 const target=file(t),first=new TokenStore(target),one=TokenStore.generate('assistant');first.add(one.record);
 const second=new TokenStore(target),two=TokenStore.generate('assistant');second.add(two.record);
 const before=fs.readFileSync(target),three=TokenStore.generate('assistant');
 assert.throws(()=>first.add(three.record),{code:'TOKEN_STORE_CHANGED'});assert.deepEqual(fs.readFileSync(target),before);
 assert.ok(new TokenStore(target).verify(two.plaintext));assert.equal(first.verify(three.plaintext),null);
});
test('damage during connect cannot produce a successful connection response or overwrite the damaged file',async t=>{
 const {b,token,file:target}=await fixture(t,{open:false});const factory=b.kvmFactory;let host;
 b.kvmFactory=options=>{const k=factory(options),connect=k.connect;host=k;k.connect=async()=>{await connect();fs.writeFileSync(target('tokens'),'{damaged-during-connect');};return k;};
 const req=Readable.from([Buffer.from(JSON.stringify({nodeId:NODE}))]);req.method='POST';req.url='/session/open';req.headers={authorization:'Bearer '+token.plaintext};
 const res={writeHead(code){this.code=code;},end(text){this.body=JSON.parse(text);}};await b._handle(req,res);
 assert.notEqual(res.code,200);assert.equal(b.session,null);assert.equal(host.closed,true);
 assert.equal(fs.readFileSync(target('tokens'),'utf8'),'{damaged-during-connect');
});
test('credential-file damage during an existing authorized session does not veto actual input dispatch',async t=>{
 const {b,k}=await fixture(t);const raw='{damaged-while-connected';fs.writeFileSync(b.tokens.filePath,raw);
 const input=await b.fastSendInput({opId:'authorized-during-file-damage',tier:'snapshot',kind:'key',code:65});
 assert.equal(input.ok,true,JSON.stringify(input));assert.equal(input.status,'SENT_UNCONFIRMED');assert.equal(k.closed,false);
 assert.equal(fs.readFileSync(b.tokens.filePath,'utf8'),raw);
});
