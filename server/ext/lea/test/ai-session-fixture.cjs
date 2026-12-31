'use strict';
const {randomUUID,generateKeyPairSync}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {createLeaCore}=require('../lea-core');
const {createLeaRoutes}=require('../lea-routes');
const {createStore}=require('../../permission-settings');

const device='TESTFIXTURE123456';
const prefix='/api/lea/v1';
const ok=JSON.stringify({ok:true,code:'done',result:{fixture:true}});
function fixture(t, options={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-keys-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const signingKeyFile=path.join(dir,'fixture-signing');
  fs.writeFileSync(signingKeyFile,Buffer.concat([
    privateKey.export({format:'der',type:'pkcs8'}).subarray(-32),
    publicKey.export({format:'der',type:'spki'}).subarray(-32),
  ]).toString('base64'));
  const state={now:Date.now(),pro:{permanent:true},sent:[],handshakes:0};
  const coreOptions={dir,signingKeyFile,enableSweeps:false,now:()=>state.now,keyPlanFor:options.plan};
  const core=createLeaCore(coreOptions);
  core.recordBinding(device,'alice','test');
  fs.writeFileSync(path.join(dir,'permissions.json'),'{}'); // GAP-FIX: explicit ledger provisioning
  const permissionStore=createStore(path.join(dir,'permissions.json'));
  const channel={
    nodeOnline:async()=>true,
    async runCommand(id,cmd) {
      if (!cmd.includes(' dispatch ')) return ok;
      const env=JSON.parse(Buffer.from(cmd.split(/\s+/).at(-1),'base64'));
      if (env.command==='sys.handshake') {
        state.handshakes++;
        return state.onHandshake ? state.onHandshake() : ok;
      }
      state.sent.push(env.command);
      return state.onSend ? state.onSend(env) : ok;
    },
  };
  const deps={
    proFor:()=>state.pro,
    permissionStore,
    sendJson:(res,status,json)=>{
      assert.equal(res.status,undefined,'respond exactly once');
      Object.assign(res,{status,json});
    },
    readJsonBody:async req=>req.body,
    resolveConsoleAuth: async req=>req.user ? {user:req.user} : null,
    ...options.deps,
  };
  const routes=createLeaRoutes(core,channel,deps);
  async function call(url,{user='alice',body,key,idem=randomUUID(),async=false,nonce=randomUUID()}={}) {
    const headers={'x-qfr-timestamp':String(Math.floor(state.now/1000)),'x-qfr-nonce':nonce,
      'idempotency-key':idem,'x-qfr-request-id':randomUUID()};
    if (key) headers.authorization='Bearer '+key;
    if (async) headers.prefer='respond-async';
    const req={method:body?'POST':'GET',url:prefix+url,user:key?null:user,body,headers};
    const res={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v;}};
    assert.equal(await routes.handle(req,res),true);
    assert.equal(res.headers['cache-control'],'no-store');
    return res;
  }
  async function issue(body={}) {
    const r=await call('/keys',{body});
    assert.equal(r.status,200,r.json.code);
    return r.json;
  }
  const exec=(key,opts={})=>call('/execute',{body:{command:'ui.click',device_id:device,params:{target:{x:1,y:1}}},key,...opts});
  return {state,coreOptions,core,channel,deps,call,issue,exec,device,permissionStore,dir};
}
module.exports={fixture,device,prefix,ok};
