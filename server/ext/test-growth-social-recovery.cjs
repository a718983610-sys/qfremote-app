'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
function fixture(t,kind='friends'){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'growth-social-recovery-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'state.json'),rows={own:{user:'alice123',exp:Date.now()+60000},peer:{user:'bob12345',exp:Date.now()+60000}};
  let memory=kind==='forum'?rows:{sessions:rows,friends:{keep:true}},live=true;
  fs.writeFileSync(file,JSON.stringify(memory));let calls=0;
  const ports={file,kind,memory:()=>memory,publish:data=>{memory=data;},
    clearLive:()=>{calls++;if(!live)throw Error('temporary live channel failure');return {ok:true};}};
  async function run(){
    try{return require('./recovery-social-sessions.cjs').revokeSocialSessions('alice123',ports);}
    catch(error){
      if(error.code!=='MODULE_NOT_FOUND')throw error;
      // The existing production invalidator confirms local+MC sessions while
      // these independent social stores are untouched.
      const text=fs.readFileSync(require.resolve('./server'),'utf8');
      const start=text.indexOf('async function invalidateAllSessions('),end=text.indexOf('// 设密通道',start);
      const call=vm.runInNewContext('('+text.slice(start,end).trim()+')',{sessions:{},validateCache:new Map(),
        revokeXidsForUser:()=>0,saveSessions(){},mcForceCloseUserSessions:async()=>({pushed:true,detail:'closed-and-restored'}),
        _acctSelfMod:require('./account-selfservice-core'),log(){}});
      const out=await call('alice123');return {...out,ok:out.allRevoked};
    }
  }
  return{file,ports,run,memory:()=>memory,live:value=>{live=value;},calls:()=>calls};
}
for(const kind of ['friends','forum'])test(kind+' recovery revokes only the target with durable confirmation and no ban semantics',async t=>{
  const x=fixture(t,kind),before=fs.readFileSync(x.file,'utf8');
  assert.equal((await x.run()).ok,true);assert.notEqual(fs.readFileSync(x.file,'utf8'),before);
  const rows=kind==='forum'?x.memory():x.memory().sessions;
  assert.equal(rows.own,undefined);assert.ok(rows.peer);
  assert.equal(x.calls(),1);assert.equal((await x.run()).ok,true);
  assert.doesNotMatch(fs.readFileSync(x.file,'utf8'),/banned|accountBad/);
});
test('social persistence failure, corrupt files and unknown live cleanup never confirm recovery',async t=>{
  const x=fixture(t);x.live(false);assert.equal((await x.run()).ok,false);x.live(true);assert.equal((await x.run()).ok,true);
  const bad=fixture(t);fs.writeFileSync(bad.file,'{broken');assert.equal((await bad.run()).ok,false);assert.equal(fs.readFileSync(bad.file,'utf8'),'{broken');
  const failed=fixture(t);fs.mkdirSync(failed.file+'.recovery-tmp');assert.equal((await failed.run()).ok,false);
  assert.ok(failed.memory().sessions.own);
});
test('a different on-disk snapshot or quarantined chat file is held without overwriting it',async t=>{
  for(const artifact of [false,true]){
    const x=fixture(t);let raw=fs.readFileSync(x.file,'utf8');
    if(artifact)fs.writeFileSync(x.file+'.corrupt-fixture','bad original');
    else{const data=JSON.parse(raw);data.friends.other='keep';raw=JSON.stringify(data);fs.writeFileSync(x.file,raw);}
    assert.equal((await x.run()).ok,false);assert.equal(fs.readFileSync(x.file,'utf8'),raw);
  }
});
test('chat exposes a dedicated recovery revoker instead of swallowing failure through the ban helper',async t=>{
  const source=fs.readFileSync(require.resolve('../friends/chat/chat-server'),'utf8');
  const start=source.indexOf('  handler.revokeRecoverySessions = ');
  assert.notEqual(start,-1);
  const end=source.indexOf('\n\n',start);
  const {createRequire}=require('node:module');
  const x=fixture(t,'chat');const store={file:x.file,data:x.memory()},handler={};
  vm.runInNewContext(source.slice(start,end),{handler,store,require:createRequire(require.resolve('../friends/chat/chat-server'))});
  assert.equal(handler.revokeRecoverySessions('alice123').ok,true);
  assert.equal(store.data.sessions.own,undefined);
});
test('a never-persisted empty session authority confirms zero without inventing or overwriting a data file',async t=>{
  const x=fixture(t);fs.unlinkSync(x.file);x.ports.memory=()=>({sessions:{},friends:{keep:true}});
  assert.equal((await x.run()).ok,true);assert.equal(fs.existsSync(x.file),false);
  fs.writeFileSync(x.file+'.tmp','unfinished');assert.equal((await x.run()).ok,false);
});
test('actual neutral friends/forum route bodies enforce internal authority and leave profile status unchanged',async t=>{
  const {createRequire}=require('node:module');
  for(const kind of ['friends','forum'])for(const scenario of ['unauthorized','invalid','success']){
    const x=fixture(t,kind),file=require.resolve('../'+kind+'/server'),source=fs.readFileSync(file,'utf8');
    const name=kind==='friends'?'p':'sub';
    const route=kind==='friends'?'/internal/recovery-sessions':'/internal/recovery-sessions';
    const anchor="      if (req.method === 'POST' && "+name+" === '"+route+"') {";
    const start=source.indexOf(anchor);
    assert.notEqual(start,-1,'the neutral endpoint is implemented');
    const stop=source.indexOf(kind==='friends'?"      // 封禁联动 purge":"      if (req.method === 'POST' && sub === '/internal/purge-sessions')",start);
    let result;
    const res={writeHead:status=>{result={status};},end:text=>{result.out=JSON.parse(text);}};
    const profiles={alice123:{accountBad:false,accountStatus:'normal'}};
    const context={fs:{...fs,readFileSync:(f,...args)=>f==='test-secret'?'secret':fs.readFileSync(f,...args)},process:{env:{QFLIC_SECRET_FILE:'test-secret'}},
      stateFile:x.file,state:x.memory(),files:{sessions:x.file},sessions:x.memory(),profiles,
      p:route,sub:route,licInternalSecret:()=> 'secret',require:createRequire(file),
      ssoTokens:new Map([['own',{user:'alice123'}],['peer',{user:'bob12345'}]]),
      ssoCache:new Map([['own',{user:'alice123'}],['peer',{user:'bob12345'}]]),
      chatHandler:{revokeRecoverySessions:()=>({ok:true,allRevoked:true})},lockBridge:{purgeUser:()=>0},
      readBody:async()=>({username:scenario==='invalid'?'invalid account name':'alice123'}),
      sendJson:(r,status,out)=>{result={status,out};},
    };
    const call=vm.runInNewContext('(async function(req,res){'+source.slice(start,stop)+'})',context);
    await call({method:'POST',socket:{remoteAddress:'127.0.0.1'},headers:{'x-qf-internal-secret':scenario==='unauthorized'?'wrong':'secret'}},res);
    assert.equal(result.status,scenario==='unauthorized'?403:scenario==='invalid'?400:200);
    assert.equal(profiles.alice123.accountBad,false);
    const rows=kind==='forum'?JSON.parse(fs.readFileSync(x.file)):JSON.parse(fs.readFileSync(x.file)).sessions;
    assert.equal(!!rows.own,scenario!=='success');assert.ok(rows.peer);
    if(kind==='friends')assert.equal(context.ssoCache.has('own'),scenario!=='success');
    assert.equal(context.ssoCache.has('peer'),true);
  }
});
