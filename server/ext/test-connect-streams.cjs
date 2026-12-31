'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {createProductGateway}=require('./product-session/gateway.cjs');
async function fixture(t){
 const now=()=>Math.floor(Date.now()/1000),exp=Date.now()+120000,handle={},streams=[];
 // One published authority snapshot stays immutable across repeated reads.
 const snapshotAt=now();
 const pins={kind:'isolated',coordinator:'coord',mapping:'map',login:'login',binding:'binding',revocation:'revocation',license:'license'};
 const identity={account_id:'account-A',login_id:'login-A',login_generation:1};
 const checkpoint=(h,id)=>({schema:'qfr.account-authority.checkpoint.v1',kind:'isolated',source_id:'coord',...identity,device_id:id,mapping_revision:1,binding_revision:1,license_revision:1,revocation_sequence:1,observed_at_unix:snapshotAt,valid_until_unix:snapshotAt+25});
 const grant=(h,id)=>({schema:'qfr.account-authority.read.v1',kind:'isolated',
  mapping:{source_id:'map',account_id:'account-A',revision:1,status:'verified'},
  login:{source_id:'login',account_id:'account-A',login_id:'login-A',generation:1,status:'active',expires_at_unix:Math.floor(exp/1000)},
  binding:{source_id:'binding',account_id:'account-A',device_id:id,revision:1,grant:'owner'},
  revocation:{source_id:'revocation',...identity,device_id:id,binding_revision:1,sequence:1,state:'clear'},
  license:{schema:'qfr.license-snapshot.v1',kind:'isolated',source_id:'license',license_revision:1,account_id:'account-A',channel:'web',state:'active',tier:'standard',quota:{pc_max:2,mobile_max:2},entitlement_expires_at_ms:null,observed_at_ms:snapshotAt*1000,valid_until_ms:(snapshotAt+25)*1000},
 });
 const gateway=createProductGateway({origin:'https://app.qfremote.top',pins,verifyHttpsPeer:()=>true,
  ports:{clock:now,resolveVerifiedLogin:()=>({loginHandle:handle,...identity}),
   readBindingPage:()=>({...identity,revision:1,ids:['device-A'],hasMore:false}),readCheckpoint:checkpoint,readVerifiedGrant:grant,fetchSelected:()=>{}},
  openReadonly:()=>{
   const s={closed:0,seq:0,resolve:null,next(){if(!this.seq)return Promise.resolve(this.frame());return new Promise(r=>this.resolve=r);},
    frame(){return{relayId:'b'.repeat(32),generation:1,sequence:++this.seq,width:1,height:1,rgba:Buffer.from([1,2,3,255])};},
    emit(){const r=this.resolve;this.resolve=null;if(r)r(this.frame());},close(){this.closed++;if(this.resolve)this.resolve(null);return true;}};
   streams.push(s);return s;
  }},()=>({user:'alice',exp}));assert.ok(gateway);
 const server=http.createServer(gateway.handle);await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const clients=[];t.after(()=>new Promise(r=>{for(const req of clients)req.destroy();server.closeAllConnections();server.close(r);}));
 const request=()=>new Promise((resolve,reject)=>{
  const body='{"deviceId":"device-A"}';const req=http.request({host:'127.0.0.1',port:server.address().port,path:'/license/api/qfcore/view',method:'POST',
   headers:{origin:'https://app.qfremote.top',host:'app.qfremote.top','x-forwarded-proto':'https',cookie:'qfr_ext='+'a'.repeat(64),'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{
    const chunks=[];res.on('data',b=>chunks.push(b));res.on('error',()=>{});resolve({status:res.statusCode,req,res,chunks});
   });clients.push(req);req.on('error',e=>{if(!req.destroyed)reject(e);});req.end(body);
 });
 return{request,streams};
}
test('the same authenticated account can receive two independent views of the same device',async t=>{
 const f=await fixture(t),a=await f.request(),b=await f.request();assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(f.streams.length,2);
});
test('native software view resource isolation also permits parallel authorized views and closes only its slot',async()=>{
 // Execute the actual resource loop with pre-authorized ports; this is not a
 // native signed-wire or real-host test. Authentication remains outside it.
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
 const source=fs.readFileSync(path.join(__dirname,'product-session/native-gateway.cjs'),'utf8');
 const a=source.indexOf('    async function softwareView('),b=source.indexOf('    async function perform(',a);assert.ok(a>=0&&b>a);
 const resources=[],viewing=new Set(),faults={noView:Error('noView')};
 const waitFor=(p,signal)=>Promise.race([p,new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(faults.noView),{once:true}))]);
 const context={performance,Date,Symbol,AbortSignal,AbortController,Promise,Object,viewing,VIEWS_MAX:4,VIEW_DEADLINE_MS:20000,CLOSE_MS:100,CHECK_MS:100,PULL_MS:10000,VIEW_MIME:'test/rgba',faults,
  check:(v)=>{if(!v)throw faults.noView;},fail:()=>{throw faults.noView;},waitFor,current:()=>({}),permission:()=>({access:{}}),sameAccess:()=>true,page:()=>({revision:1}),
  setInterval:()=>({unref(){}}),clearInterval:()=>{},setTimeout:()=>({unref(){}}),
  frameRecord:(raw)=>({out:Buffer.from([raw.sequence]),sequence:raw.sequence,relayId:'test'}),
  softwareOpen:()=>{const resource={closed:0,resolve:null,next(){return new Promise(r=>this.resolve=r);},close(){this.closed++;if(this.resolve)this.resolve(null);return true;}};resources.push(resource);return resource;},
 };
 vm.createContext(context);vm.runInContext(source.slice(a,b)+';this.open=softwareView;',context);
 const res=()=>({destroyed:false,writableEnded:false,headersSent:false,draws:0,writeHead(){this.headersSent=true;},write(){this.draws++;return true;},end(){this.writableEnded=true;},destroy(){this.destroyed=true;}});
 const stopA=new AbortController(),stopB=new AbortController(),ra=res(),rb=res(),identity={account_id:'account-A'};
 const pa=context.open(identity,'device-A',{},1,stopA.signal,ra).catch(e=>e);
 for(let i=0;i<10&&resources.length<1;i++)await new Promise(setImmediate);
 const pb=context.open(identity,'device-A',{},1,stopB.signal,rb).catch(e=>e);
 try {
  for(let i=0;i<10&&resources.length<2;i++)await new Promise(setImmediate);
  assert.equal(resources.length,2);stopA.abort();await pa;assert.equal(resources[0].closed,1);assert.equal(resources[1].closed,0);
  resources[1].resolve({sequence:1});for(let i=0;i<10&&rb.draws===0;i++)await new Promise(setImmediate);assert.equal(rb.draws,1);
 }finally{stopA.abort();stopB.abort();await Promise.all([pa,pb]);}
 assert.equal(viewing.size,0);
});
test('closing one view releases only its own resource while the other continues drawing',async t=>{
 const f=await fixture(t),a=await f.request(),b=await f.request();assert.equal(b.status,200);
 a.req.destroy();for(let i=0;i<30&&f.streams[0].closed===0;i++)await new Promise(setImmediate);
 assert.equal(f.streams[0].closed,1);assert.equal(f.streams[1].closed,0);
 f.streams[1].emit();for(let i=0;i<30&&b.chunks.reduce((n,c)=>n+c.length,0)<48;i++)await new Promise(setImmediate);
 assert.ok(b.chunks.reduce((n,c)=>n+c.length,0)>=48);assert.equal(f.streams[1].closed,0);
});
