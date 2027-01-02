'use strict';
// Tokyo isolated package-entity witness chain (desensitized counts only):
//  webapp static -> register -> pure-shim login (xid only) -> directory 401
//  -> ext me mints qfr_ext -> mesh/agent (Xvfb isolated desktop, NOT a real
//  machine) online -> rebind -> LEA key -> control frame -> directory 200
//  1 online -> view QFV1 frames -> logout -> old cookie me/directory 401.
const https=require('https'),http=require('http'),crypto=require('crypto'),fs=require('fs'),{spawn}=require('child_process');
const {R,P,ORIGIN}=require('./common.cjs');
const OUT=R+'/results.json';
const log=[];function rec(step,status,detail){const r={at:new Date().toISOString(),step,status,detail};log.push(r);console.log(JSON.stringify(r));fs.writeFileSync(OUT,JSON.stringify(log,null,1));}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function req(o,body){return new Promise((resolve)=>{
 const lib=o.proto==='https'?https:http;
 const r=lib.request({hostname:'127.0.0.1',port:o.port,path:o.path,method:o.method||'GET',headers:o.headers||{},rejectUnauthorized:false,timeout:o.timeout||30000},res=>{
  const c=[];res.on('data',d=>c.push(d));res.on('end',()=>{const buf=Buffer.concat(c);resolve({status:res.statusCode,headers:res.headers,buf,body:buf.toString('utf8')});});});
 r.on('timeout',()=>r.destroy(new Error('timeout')));
 r.on('error',e=>resolve({status:0,headers:{},buf:Buffer.alloc(0),body:'',err:String(e.message||e)}));
 if(body)r.write(body);r.end();});}
const J=r=>{try{return JSON.parse(r.body)}catch{return{}}};
const suffix=Date.now().toString(36).slice(-5);
const A={user:'webarch'+suffix,pass:'WebArch!'+suffix+'x9',ip:'45.10.23.41',did:crypto.randomBytes(16).toString('hex')};
fs.writeFileSync(R+'/accounts.json',JSON.stringify({A}),{mode:0o600});
function jarMerge(cookie,setCookies){
  const jar={};
  for(const c of [...(cookie?cookie.split('; '):[]),...(setCookies||[]).map(c=>c.split(';')[0])]){
    const i=c.indexOf('=');if(i>0)jar[c.slice(0,i)]=c.slice(i+1);
  }
  for(const k of Object.keys(jar))if(!jar[k])delete jar[k];
  return Object.entries(jar).map(([k,v])=>k+'='+v).join('; ');
}
async function proxyJson(cookie,method,path,bodyObj,label,headers){
  const body=bodyObj?JSON.stringify(bodyObj):null;
  const r=await req({proto:'https',port:P.proxy,path,method,timeout:30000,
    headers:{...(cookie?{Cookie:cookie}:{}),'Content-Type':'application/json',
      ...(body?{'Content-Length':Buffer.byteLength(body)}:{}),...(headers||{})}},body);
  const j=J(r);rec(label,r.status,{ok:j.ok??null,code:j.code||null,
    setCookie:(r.headers['set-cookie']||[]).map(c=>c.split('=')[0]),
    ...(r.err?{err:r.err}:{})});
  return{r,j};
}
async function extJson(cookie,method,path,bodyObj,label,headers,timeout){
  const body=bodyObj?JSON.stringify(bodyObj):null;
  const r=await req({port:P.ext,path,method,timeout:timeout||30000,
    headers:{...(cookie?{Cookie:cookie}:{}),'Content-Type':'application/json',
      ...(body?{'Content-Length':Buffer.byteLength(body)}:{}),...(headers||{})}},body);
  const j=J(r);rec(label,r.status,{ok:j.ok??null,code:j.code||null,msg:j.msg?String(j.msg).slice(0,100):null,keys:Object.keys(j).slice(0,12),...(r.err?{err:r.err}:{})});
  return{r,j};
}
const bearer=k=>({'Authorization':'Bearer '+k,'X-QFR-Timestamp':String(Math.floor(Date.now()/1000)),'X-QFR-Nonce':crypto.randomBytes(12).toString('hex'),'X-QFR-Request-Id':crypto.randomUUID()});
const WebSocket=require('/opt/meshcentral/node_modules/ws');
function mcWs(u){return new Promise((resolve,reject)=>{
 const auth=Buffer.from(u.user).toString('base64')+','+Buffer.from(u.pass).toString('base64');
 const ws=new WebSocket('wss://127.0.0.1:'+P.mc+'/control.ashx',{rejectUnauthorized:false,headers:{'x-meshauth':auth}});
 const waiters=[];ws.on('message',d=>{let m;try{m=JSON.parse(d)}catch{return}
   for(let i=waiters.length-1;i>=0;i--){if(waiters[i].pred(m)){waiters[i].res(m);waiters.splice(i,1);}}});
 ws.on('error',reject);
 ws.on('open',()=>resolve({ws,call:(obj,pred,ms=15000)=>new Promise((res,rej)=>{
   const t=setTimeout(()=>rej(new Error('mc timeout '+obj.action)),ms);
   waiters.push({pred,res:m=>{clearTimeout(t);res(m);}});ws.send(JSON.stringify(obj));})}));
});}
async function mcNodes(u,label){try{const mc=await mcWs(u);const nodes=await mc.call({action:'nodes'},m=>m.action==='nodes');mc.ws.close();
 let list=[];for(const mid in nodes.nodes||{})for(const n of nodes.nodes[mid])list.push(n);
 rec(label,200,{count:list.length,online:list.filter(n=>n.conn&1).length,list:list.map(n=>({name:n.name,conn:n.conn,idTail:String(n._id).slice(-6)}))});return list;
 }catch(e){rec(label,0,{err:String(e.message||e)});return[];}}
function start(name,cmd,args,opts={}){const out=fs.openSync(R+'/'+name+'.log','a');
 const c=spawn(cmd,args,{detached:true,stdio:['ignore',out,out],...opts});c.unref();
 fs.writeFileSync(R+'/'+name+'.pid',String(c.pid));rec('start '+name,200,{pid:c.pid});return c.pid;}
(async()=>{
 // webapp static from archive entity via front proxy
 const home=await req({proto:'https',port:P.proxy,path:'/'});
 rec('webapp index',home.status,{bytes:home.buf.length,hasHtml:/<html/i.test(home.body)});
 // register via proxy
 const regBody=JSON.stringify({username:A.user,password:A.pass,password2:A.pass});
 const reg=await req({proto:'https',port:P.proxy,path:'/api/register',method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(regBody),'CF-Connecting-IP':A.ip,Cookie:'qfr_did='+A.did}},regBody);
 rec('register via proxy',reg.status,{ok:J(reg).ok??null,code:J(reg).code||null});
 // pure-shim login
 const loginBody=new URLSearchParams({username:A.user,password:A.pass,qfrememberdevice:'1'}).toString();
 const login=await req({port:P.shim,path:'/qf-login',method:'POST',
   headers:{'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(loginBody)}},loginBody);
 let cookie=jarMerge('',login.headers['set-cookie']);
 rec('shim login',login.status,{cookieNames:cookie.split('; ').map(c=>c.split('=')[0]),
   loginResult:login.headers['x-qf-login-result']||null});
 if(cookie.includes('qfr_ext'))throw new Error('shim unexpectedly minted qfr_ext');
 const dirBefore=await proxyJson(cookie,'POST','/license/api/qfcore/directory',{},
   'directory pure shim cookie',{Origin:ORIGIN});
 const me=await proxyJson(cookie,'GET','/license/api/me',null,'ext me (SPA boot)');
 cookie=jarMerge(cookie,me.r.headers['set-cookie']);
 rec('cookie names after me',200,{names:cookie.split('; ').map(c=>c.split('=')[0])});
 if(!cookie.includes('qfr_ext='))throw new Error('ext me did not mint qfr_ext');
 fs.writeFileSync(R+'/cookie.txt',cookie,{mode:0o600});
 // mesh + agent (isolated Xvfb desktop; explicitly not a real machine)
 const mc=await mcWs(A);rec('mc ws',200,{});
 const cm=await mc.call({action:'createmesh',meshname:'webarch-'+suffix,meshtype:2,desc:''},m=>m.action==='createmesh'||m.action==='meshes');
 const meshid=cm.meshid||(cm.meshes&&Object.keys(cm.meshes)[0]);
 rec('createmesh',meshid?200:0,{meshidTail:String(meshid||'').slice(-6)});
 const meshHex=String(meshid).replace(/^mesh\/\//,'');
 const auth=Buffer.from(A.user).toString('base64')+','+Buffer.from(A.pass).toString('base64');
 const ag=await req({proto:'https',port:P.mc,path:'/meshagents?id=6&meshid='+encodeURIComponent(meshHex)+'&installflags=0',headers:{'x-meshauth':auth}});
 rec('agent download',ag.status,{bytes:ag.buf.length});
 fs.writeFileSync(R+'/meshagent',ag.buf,{mode:0o755});
 fs.writeFileSync(R+'/meshagent-install',ag.buf,{mode:0o755});
 const msh=await req({proto:'https',port:P.mc,path:'/meshsettings?id='+encodeURIComponent(meshHex),headers:{Cookie:cookie}});
 rec('msh download',msh.status,{bytes:msh.buf.length,hasServer:/MeshServer/.test(msh.body),
   serverLine:(msh.body.match(/MeshServer=[^\n]*/) || [''])[0].replace(/:[0-9a-f]{16,}/gi,':<redacted>')});
 fs.writeFileSync(R+'/meshagent.msh',msh.body);
 fs.writeFileSync(R+'/meshagent-install.msh',msh.body);
 const svc=JSON.parse(fs.readFileSync(R+'/svc.json','utf8'));
 try{const r=await mc.call({action:'addmeshuser',meshid,userid:'user//'+svc.user,meshadmin:4294967295,responseid:'webarchadd'},
   m=>m.responseid==='webarchadd'||m.action==='meshchange',8000);
   rec('addmeshuser svc full rights',200,{action:r.action,result:r.result||null});}catch(e){rec('addmeshuser svc',0,{err:String(e.message)});}
 mc.ws.close();
 // Xvfb isolated desktop + xterm window + agent
 try{fs.unlinkSync(R+'/Xauthority97');}catch{}
 fs.writeFileSync(R+'/Xauthority97','');
 const {execSync}=require('child_process');
 const xcookie=crypto.randomBytes(16).toString('hex');
 execSync('xauth -f '+R+'/Xauthority97 add :97 . '+xcookie);
 execSync('xauth -f '+R+'/Xauthority97 add "$(hostname)/unix:97" . '+xcookie);
 start('xvfb97','Xvfb',[':97','-screen','0','1280x800x24','-auth',R+'/Xauthority97']);
 await sleep(1500);
 start('xwin97','xterm',['-geometry','100x30+100+100','-title','webarchive isolated desktop 1280x800','-e','sh','-c','echo webarchive-isolated-desktop; sleep 3600'],
   {env:{...process.env,DISPLAY:':97',XAUTHORITY:R+'/Xauthority97'}});
 await sleep(1000);
 try{fs.unlinkSync(R+'/meshagent-install.db');}catch{}
 const agentEnv={...process.env,DISPLAY:':97',XAUTHORITY:R+'/Xauthority97',HOME:R+'/desktop-home'};
 for(const k of Object.keys(agentEnv))if(/proxy/i.test(k))delete agentEnv[k];
 start('agent','./meshagent-install',[],{cwd:R,env:agentEnv});
 let nodes=[];for(let i=0;i<24;i++){await sleep(4000);nodes=await mcNodes(A,'mc nodes try'+(i+1));if(nodes.some(n=>n.conn&1))break;}
 if(!nodes.length)throw new Error('no node');
 const node=nodes.find(n=>n.conn&1)||nodes[0];
 const bare=String(node._id).replace(/^node\/\//,'');
 fs.writeFileSync(R+'/state.json',JSON.stringify({meshid,bare}),{mode:0o600});
 rec('device online (isolated Xvfb desktop, not real machine)',node.conn&1?200:0,{name:node.name,conn:node.conn,idTail:bare.slice(-6)});
 await mcNodes(svc,'mc nodes svc');
 await sleep(3000);
 const rb=await extJson(cookie,'POST','/api/lea/v1/devices/'+encodeURIComponent(bare)+'/rebind',{},'rebind own device');
 rec('rebind detail',rb.r.status,{binding_epoch:rb.j.binding_epoch??null,account_id:rb.j.account_id||null});
 const devToken='webarchdev'+crypto.randomBytes(12).toString('hex');
 await extJson(cookie,'POST','/license/api/device-report',{deviceCode:devToken,platform:'pc'},'device-report');
 // rebind with license_pc_hash (bridge binding, per gate6 followup)
 try{
   const lic=JSON.parse(fs.readFileSync(R+'/lic/state.json','utf8'));
   const pcEntry=Object.entries(lic.deviceAccounts||{}).find(([,v])=>v.platform==='pc'&&v.accounts.includes(A.user));
   if(pcEntry){
     const rb2=await extJson(cookie,'POST','/api/lea/v1/devices/'+encodeURIComponent(bare)+'/rebind',
       {license_pc_hash:pcEntry[0],binding_epoch:1},'rebind with license_pc_hash');
     rec('rebind2 detail',rb2.r.status,{binding_epoch:rb2.j.binding_epoch??null});
   } else rec('pc hash found',0,{});
 }catch(e){rec('rebind2 fatal',0,{err:String(e.message||e)});}
 // isolated paid d7 key via internal endpoint (web entitlement; trial excluded)
 const licSecret=fs.readFileSync(R+'/lic/internal.secret','utf8').trim();
 const issue=await extJson(null,'POST','/internal/license/issue',
   {username:A.user,plan:'d7',source:'paid'},'internal issue paid d7 (isolated)',
   {'X-QF-Internal-Secret':licSecret});
 rec('issue detail',issue.r.status,{webEnabled:issue.j.webEnabled??null,lifecycle:issue.j.lifecycle||null});
 // restart bridge after svc mesh rights + binding (gate6 bridge-restart step)
 try{
   const oldPid=Number(fs.readFileSync(R+'/bridge.pid','utf8'));
   try{process.kill(oldPid,'SIGTERM');}catch{}
   await sleep(2000);
   try{fs.unlinkSync(R+'/bridge.sock');}catch{}
   const bsecret=fs.readFileSync(R+'/bridge/secret.txt','utf8').trim();
   const {APP}=require('./common.cjs');
   start('bridge',require('./common.cjs').NODE,[APP+'/server/assistbridge/src/bridge.js'],
     {env:{...process.env,BRIDGE_CONFIG:R+'/bridge/bridge-config.json',QFR_LEA_BRIDGE_SECRET:bsecret}});
   await sleep(3000);
   rec('bridge restarted',200,{});
 }catch(e){rec('bridge restart fatal',0,{err:String(e.message||e)});}
 const ck=await extJson(cookie,'POST','/api/lea/v1/keys',{password:A.pass,device_id:bare},'lea key create');
 const leaKey=ck.j.secret||ck.j.key||ck.j.api_key||null;
 rec('lea key detail',ck.r.status,{hasKey:!!leaKey});
 if(leaKey){
   fs.writeFileSync(R+'/lea-key.txt',leaKey,{mode:0o600});
   await extJson(null,'GET','/api/lea/v1/me',null,'lea me',bearer(leaKey));
   const cc=await extJson(null,'POST','/api/lea/v1/control/connect',{device_id:bare,channel:'snapshot'},'control/connect snapshot',bearer(leaKey),45000);
   const controlId=cc.j.control_id||null;
   rec('connect detail',cc.r.status,{channel:cc.j.channel||null,hasControlId:!!controlId,initial_frame_complete:cc.j.initial_frame_complete??null});
   if(controlId){
     const hdr=()=>({...bearer(leaKey),'X-QFR-Control-Id':controlId});
     let frameOk=false;
     for(let i=0;i<12&&!frameOk;i++){
       const fr=await extJson(null,'GET','/api/lea/v1/control/frame',null,'control/frame #'+i,hdr(),20000);
       const f=fr.j.frame||{};
       rec('frame detail #'+i,fr.r.status,{current:f.current??null,width:f.width??null,height:f.height??null,seq:f.seq??null,rects:Array.isArray(f.rects)?f.rects.length:null});
       if(fr.r.status===200&&(f.current===true||f.width))frameOk=true;else await sleep(1500);
     }
     rec('frame ok',frameOk?200:0,{frameOk});
     await extJson(null,'POST','/api/lea/v1/control/close',{},'control/close',hdr(),20000);
   }
 }
 // presence + directory through front proxy
 let stats=null;
 for(let i=0;i<15;i++){
   stats=await proxyJson(cookie,'GET','/home/api/stats',null,'proxy home stats try'+(i+1));
   rec('stats detail',stats.r.status,{deviceCount:stats.j.deviceCount??null,onlineCount:stats.j.onlineCount??null});
   if(stats.j.onlineCount>=1)break;
   await sleep(4000);
 }
 const dir=await proxyJson(cookie,'POST','/license/api/qfcore/directory',{},'directory after me',{Origin:ORIGIN});
 rec('directory detail',dir.r.status,{devices:Array.isArray(dir.j.devices)?
   dir.j.devices.map(d=>({name:d.name,platform:d.platform,online:d.online,busy:d.busy,idTail:String(d.id).slice(-4)})):null,
   nextAfter:dir.j.nextAfter??null});
 if(!Array.isArray(dir.j.devices)||!dir.j.devices[0])throw new Error('directory empty');
 const devId=dir.j.devices[0].id;
 const sess=await proxyJson(cookie,'POST','/license/api/qfcore/session',{deviceId:devId},'session preflight',{Origin:ORIGIN});
 rec('session detail',sess.r.status,{code:sess.j.code||null});
 // view stream QFV1 records
 const viewBody=JSON.stringify({deviceId:devId,channel:'snapshot'});
 const view=await new Promise((resolve)=>{
   const r=https.request({hostname:'127.0.0.1',port:P.proxy,path:'/license/api/qfcore/view',
     method:'POST',rejectUnauthorized:false,timeout:20000,
     headers:{Cookie:cookie,'Content-Type':'application/json',
       'Content-Length':Buffer.byteLength(viewBody),
       Origin:ORIGIN,Accept:'application/vnd.qfr.view-rgba.v1'}},res=>{
     const chunks=[];let bytes=0;
     const done=()=>resolve({status:res.statusCode,headers:res.headers,buf:Buffer.concat(chunks)});
     const timer=setTimeout(()=>{r.destroy();done();},12000);
     res.on('data',d=>{chunks.push(d);bytes+=d.length;
       if(bytes>6*1024*1024){clearTimeout(timer);r.destroy();done();}});
     res.on('end',()=>{clearTimeout(timer);done();});
     res.on('error',()=>{clearTimeout(timer);done();});
   });
   r.on('error',e=>resolve({status:0,headers:{},buf:Buffer.alloc(0),err:String(e.message||e)}));
   r.write(viewBody);r.end();
 });
 const records=[];let off=0;
 while(off+20<=view.buf.length){
   if(view.buf.toString('ascii',off,off+4)!=='QFV1')break;
   const seq=Number(view.buf.readBigUInt64BE(off+4));
   const w=view.buf.readUInt32BE(off+12),h=view.buf.readUInt32BE(off+16);
   if(off+20+w*h*4>view.buf.length)break;
   const rgba=view.buf.subarray(off+20,off+20+w*h*4);
   const distinct=new Set();for(let i=0;i<rgba.length;i+=997)distinct.add(rgba[i]);
   records.push({seq,w,h,distinctSample:distinct.size});
   off+=20+w*h*4;
 }
 rec('view stream',view.status,{ctype:view.headers['content-type']||null,
   channel:view.headers['x-qfr-channel']||null,
   channelReason:view.headers['x-qfr-channel-reason']||null,
   bytes:view.buf.length,records:records.length,
   first:records[0]||null,last:records[records.length-1]||null,
   ...(view.err?{err:view.err}:{})});
 // logout, then old cookie must be rejected
 const oldCookie=cookie;
 const lo=await proxyJson(cookie,'POST','/license/api/logout',{},'logout');
 rec('logout detail',lo.r.status,{ok:lo.j.ok??null,code:lo.j.code||null,
   setCookie:(lo.r.headers['set-cookie']||[]).map(c=>c.split('=')[0])});
 const meAfter=await proxyJson(oldCookie,'GET','/license/api/me',null,'old cookie me after logout');
 const dirAfter=await proxyJson(oldCookie,'POST','/license/api/qfcore/directory',{},
   'old cookie directory after logout',{Origin:ORIGIN});
 rec('logout rejection',meAfter.r.status===401&&dirAfter.r.status===401?200:0,
   {meStatus:meAfter.r.status,directoryStatus:dirAfter.r.status});
 rec('walk done',records.length&&meAfter.r.status===401&&dirAfter.r.status===401?200:0,{frames:records.length});
 if(!records.length||meAfter.r.status!==401||dirAfter.r.status!==401)process.exit(1);
})().catch(e=>{rec('fatal',0,{err:String(e&&e.message||e)});process.exit(1);});
