'use strict';
const fs=require('fs'),http=require('http'),path=require('path'),vm=require('vm'),crypto=require('crypto');
const dir=process.env.TEST_LEDGER; if (!dir.startsWith(require('os').tmpdir()+path.sep+'qfr-persist-')) throw Error('temp only');
const file=path.join(dir,'state.json'),mirror=path.join(dir,'mirror','status.json');
let count=0,at=0;
const testFS=new Proxy(fs,{get(o,k){
 if(k==='renameSync')return (a,b)=>{if(b===file&&++count===at)throw Object.assign(Error('synthetic commit failure'),{code:'EIO'});return fs.renameSync(a,b)};
 if(k==='readFileSync')return (p,...x)=>p==='/etc/passwd'?'':fs.readFileSync(p,...x);
 if(k==='chownSync')return ()=>{throw Error('no system account changes permitted')};
 return o[k]}});
let mod={exports:{}};vm.runInNewContext(fs.readFileSync(process.env.CORE,'utf8'),{require:k=>({fs:testFS,path,crypto})[k],module:mod,process:{pid:process.pid},Buffer,structuredClone,console:{error(){}},Date,Intl});
const core=mod.exports.createLicenseCore({dir,mirrorFile:mirror,allowEmptyState:process.env.INIT==='1'});
if(process.env.INIT==='1'){core.save();count=0;}
let N=Date.parse('2026-12-12T04:53:12.000Z');const secret=process.env.FIXTURE_AUTH;
function brief(user){let a=core.state().accounts[user],keys=core.accountKeys(user),k=keys.find(x=>x.id===a?.trialKeyId);return {keys:keys.length,linked:!!k,active:k?.lifecycle==='activated',activated:k?.activatedAt,until:k?.expiresBaseMs,start:a?.trial?.startAt,scope:k?.plan,source:k?.source,bind:!!core.state().regLedger.byIp['127.0.0.1']}}
const server=http.createServer(async(req,res)=>{if(req.headers['x-qf-internal-secret']!==secret){res.writeHead(403);return res.end('{}')}
 let b='';for await(const x of req)b+=x;const data=JSON.parse(b);let body,code=200;
 try{if(req.url==='/internal/license/register-check')body={ok:true,...core.registerCheck(data.deviceHash,data.ip,N)};
 else if(req.url==='/internal/license/register-success'){core.registerSuccess(data.username,data.deviceHash,data.ip,N);body={ok:true}}
 else{body={ok:false};code=404}}catch{body={ok:false};code=503}
 res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(body));
});
process.on('message',m=>{if(m.advance!==undefined){N+=m.advance;process.send({advanced:true})}else if(m.fault!==undefined){count=0;at=m.fault;process.send({count})}else if(m.query)process.send({...brief(m.query),commits:count});else if(m.stop)server.close(()=>process.exit(0))});
server.listen(0,'127.0.0.1',()=>process.send({port:server.address().port}));
