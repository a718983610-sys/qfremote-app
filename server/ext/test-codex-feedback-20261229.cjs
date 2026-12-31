'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { createFeedbackStore } = require('./account-feedback.cjs');
const { createFeedbackHandler } = require('./account-feedback-http.cjs');
function setup(t) { const dir=fs.mkdtempSync(path.join(os.tmpdir(),'codex-fb-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); return {dir,file:path.join(dir,'account-feedback.jsonl'),store:createFeedbackStore({dataDir:dir})}; }

test('same ticket retries validation and deduplicates across restart per account', t => {
 const {dir,store}=setup(t);
 assert.equal(store.submit('ALICE','x',{ticket:'tick_01'}).code,'VALIDATION');
 assert.equal(store.submit('alice','valid',{ticket:'tick_01'}).ok,true);
 assert.equal(store.submit('alice','different',{ticket:'tick_01'}).duplicate,true);
 assert.equal(store.submit('bob','bob text',{ticket:'tick_01'}).ok,true);
 const reload=createFeedbackStore({dataDir:dir});
 assert.equal(reload.list('alice').length,1); assert.equal(reload.get('alice','tick_01').text,'valid');
 assert.equal(reload.get('carol','tick_01'),null);
 assert.equal(reload.submit('alice','valid',{ticket:'bad ticket'}).code,'BAD_TICKET');
});
test('append failure never creates a successful in-memory duplicate', t => {
 const {dir,file,store}=setup(t); fs.mkdirSync(file);
 assert.equal(store.submit('alice','feedback',{ticket:'tick_01'}).code,'FEEDBACK_IO');
 assert.equal(store.get('alice','tick_01'),null); fs.rmdirSync(file);
 assert.equal(store.submit('alice','feedback',{ticket:'tick_01'}).ok,true);
 assert.equal(createFeedbackStore({dataDir:dir}).get('alice','tick_01').status,'stored');
});
test('rewrite failure preserves failed ticket and deletion failure preserves rows', t => {
 const {file,store}=setup(t);
 store.submit('alice','x',{ticket:'tick_01'}); fs.mkdirSync(file+'.tmp-'+process.pid);
 assert.equal(store.submit('alice','feedback',{ticket:'tick_01'}).code,'FEEDBACK_IO');
 assert.equal(store.get('alice','tick_01').status,'failed');
 assert.equal(store.purge('alice').code,'FEEDBACK_IO'); assert.equal(store.list('alice').length,1);
 fs.rmdirSync(file+'.tmp-'+process.pid);
 assert.equal(store.submit('alice','feedback',{ticket:'tick_01'}).ok,true);
 assert.equal(store.purge('alice').removed,1);
});
test('legacy duplicate log rows load once with last status and tolerate torn tail', t => {
 const {dir,file}=setup(t);
 fs.writeFileSync(file,[{account:'alice',id:'tick_01',status:'failed'},{account:'alice',id:'tick_01',status:'stored',text:'kept'}].map(JSON.stringify).join('\n')+'\n{torn');
 const store=createFeedbackStore({dataDir:dir}); assert.equal(store.list('alice').length,1);assert.equal(store.get('alice','tick_01').text,'kept');
});
test('real HTTP preserves ticket, current-session ownership and IO failure status', async t => {
 const {store,file}=setup(t);
 const handler=createFeedbackHandler({store,resolveAuth:async req=>req.headers['x-user']?{user:req.headers['x-user']}:null,readJsonBody:async req=>{let s='';for await(const c of req)s+=c;return JSON.parse(s);},sendJson:(res,status,body)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));}});
 const server=http.createServer((req,res)=>handler(req,res,new URL(req.url,'http://local'))); await new Promise(r=>server.listen(0,'127.0.0.1',r)); t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port;
 const req=async(method,user,body,query='')=>{const r=await fetch(base+'/'+query,{method,headers:{'x-user':user||'','content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,body:await r.json()};};
 assert.equal((await req('GET','')).status,401);
 assert.equal((await req('POST','alice',{text:'text',account:'bob'})).body.code,'ACCOUNT_MISMATCH');
 assert.equal((await req('POST','alice',{text:'x',ticket:'tick_01'})).status,400);
 assert.equal((await req('POST','alice',{text:'text',ticket:'tick_01'})).status,200);
 assert.equal((await req('GET','alice',null,'?id=tick_01')).body.item.status,'stored');
 assert.equal((await req('GET','bob',null,'?id=tick_01')).status,404);
 fs.mkdirSync(file+'.tmp-'+process.pid);
 assert.equal((await req('POST','alice',{text:'new feedback',ticket:'tick_02'})).status,503);
});
