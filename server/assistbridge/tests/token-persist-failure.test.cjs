'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {TokenStore}=require('../src/tokens');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-token-eio-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'tokens.json'),store=new TokenStore(file),old=TokenStore.generate('assistant');store.add(old.record);return {root,file,store,old};}
function failRename(t,file){const rename=fs.renameSync;t.mock.method(fs,'renameSync',(from,to)=>{if(to===file)throw Object.assign(new Error('simulated disk rename failure'),{code:'EIO'});return rename(from,to);});}
test('failed credential creation cannot report success or authorize an in-memory ghost; retry commits once',t=>{
 const {root,file,store,old}=fixture(t),before=fs.readFileSync(file),made=TokenStore.generate('assistant');failRename(t,file);
 assert.throws(()=>store.add(made.record),{code:'TOKEN_STORE_PERSIST_FAILED'});
 assert.equal(store.verify(made.plaintext),null);assert.ok(store.verify(old.plaintext));assert.deepEqual(fs.readFileSync(file),before);
 assert.equal(fs.readdirSync(root).some(f=>f.includes('.tmp-')),false,'failed writes do not leave temporary credentials');
 t.mock.restoreAll();store.add(made.record);assert.ok(new TokenStore(file).verify(made.plaintext));
 assert.equal(new TokenStore(file).inventory().length,2);
});
test('failed revocation is an error with unchanged persisted state; a later retry revokes durably',t=>{
 const {file,store,old}=fixture(t),before=fs.readFileSync(file);failRename(t,file);
 assert.throws(()=>store.revoke(old.record.id),{code:'TOKEN_STORE_PERSIST_FAILED'});
 assert.deepEqual(fs.readFileSync(file),before);assert.ok(store.verify(old.plaintext));
 t.mock.restoreAll();assert.equal(store.revoke(old.record.id),true);assert.equal(new TokenStore(file).verify(old.plaintext),null);assert.equal(store.revoke(old.record.id),false);
});
test('a failed file sync is reported before replacement and leaves neither a ghost token nor a temporary file',t=>{
 const {root,file,store}=fixture(t),before=fs.readFileSync(file),made=TokenStore.generate('assistant');
 t.mock.method(fs,'fsyncSync',()=>{throw Object.assign(new Error('simulated sync failure'),{code:'EIO'});});
 assert.throws(()=>store.add(made.record),{code:'TOKEN_STORE_PERSIST_FAILED'});
 assert.deepEqual(fs.readFileSync(file),before);assert.equal(store.verify(made.plaintext),null);
 assert.equal(fs.readdirSync(root).some(f=>f.includes('.tmp-')),false);
});
