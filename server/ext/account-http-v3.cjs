'use strict';
const {COMMANDS}=require('./lea/lea-core.js');
const BASE='/license/api/account/v3/';
const check=ok=>{if(!ok)throw Error('ACCOUNT_UNAVAILABLE');};

function manual(user,device) {
  const commands=Object.entries(COMMANDS).map(([name,spec])=>
    '| `'+name+'` | '+spec.scope+' | '+(spec.dangerous?'需要额外授权':'按设备授权')+' | '+spec.maxTimeoutMs+' |');
  return [
    '# QFRemote · AI 助手设备接入说明书','',
    '账号 `'+user+'`　设备 ID `'+device+'`','',
    '请将本说明书一并交给可信的 AI 助手。密钥只存入助手的凭据设置，请勿粘贴到聊天或脚本。','',
    '接口使用 HTTPS。操作前核对设备 ID、在线状态与用户同意的范围。下表是服务端命令目录，列出命令不意味着已授权。','',
    '参数应交由 JSON 序列化器编码。引号、反斜杠、换行、$、&、|、<、> 等特殊字符需要正确转义，不要直接拼接 shell 命令。','',
    '| 命令 | 权限 | 使用条件 | 最长等待（毫秒） |','| --- | --- | --- | ---: |',...commands,''
  ].join('\n');
}

// Same-origin HTTPS only. The session and current enrollment must agree with
// LEA before any operation. Never take an account name from a key request.
function createAccountHttp({runtime,origin,lea,allowExecution=false}){
  const site=new URL(origin);
  check(site.protocol==='https:'&&site.origin===origin);
  const cookie='__Host-qfr3=';
  const rates=new Map();
  let busy=0;
  const available=()=>!!lea&&allowExecution===true;
  return async function handle(req,res){
    function reply(status,data,session){
      const headers={'content-type':'application/json','cache-control':'no-store, private','x-content-type-options':'nosniff'};
      if(session!==undefined)headers['set-cookie']=cookie+session+'; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age='+(session?3600:0);
      res.writeHead(status,headers);res.end(JSON.stringify(data));
    }
    const h=req.headersDistinct;
    const one=(k,v)=>h[k]?.length===1&&h[k][0]===v;
    if(!req.socket.encrypted||!one('host',site.host))return reply(403,{ok:false});
    if(req.method==='GET'&&req.url===BASE+'status')return reply(200,{enabled:true});
    if(req.method!=='POST'||!one('origin',origin)||!one('content-type','application/json')||
       h['transfer-encoding']||h['content-encoding']||h['content-length']?.length!==1||
       !(Number(h['content-length'][0])<=4096))return reply(400,{ok:false});
    const ip=req.socket.remoteAddress,action=req.url.slice(BASE.length);
    for(const [k,v] of rates)if(v.end<=Date.now())rates.delete(k);
    const rate=rates.get(ip)??{count:0,end:Date.now()+60000};
    if(busy>=12||rates.size>=4096||++rate.count>120)return reply(429,{ok:false});
    rates.set(ip,rate);busy++;
    try{
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      const data=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
      if(action==='login'||action==='register'){
        const {user,token}=await runtime.signIn({action,ip,account:data.account,password:data.password});
        return reply(200,{ok:true,user},token);
      }
      const matches=(req.headers.cookie??'').split(/;\s*/).filter(s=>s.startsWith(cookie));
      check(matches.length===1);
      const token=matches[0].slice(cookie.length);
      const user=runtime.userFor(token);
      if(action==='logout'){runtime.logout(token);return reply(200,{ok:true},'');}
      if(action==='password'){
        const updated=await runtime.changePassword(token,data.oldPassword,data.newPassword);
        return reply(200,{ok:true,user:updated.user},updated.token);
      }
      if(action==='recovery'){
        check(Object.keys(data).sort().join(',')==='loginPassword,request');
        const receipt=await runtime.authorizeRecovery(token,data.request,data.loginPassword);
        return reply(200,{ok:true,receipt});
      }
      if(action==='delete'){
        const receipt=await runtime.requestDeletion(token,data.confirmText);
        check(receipt.status==='pending');return reply(200,{ok:true,executeAfter:receipt.executeAfter});
      }
      if(action==='me')return reply(200,{ok:true,user,devices:runtime.list(token),apiReady:available()});
      const device=data.device;
      const {revision}=runtime.owned(token,device);
      if(action==='manual')return reply(200,{ok:true,manual:manual(user,device)});
      check(lea);
      const binding=lea.getBinding(device);
      check(binding?.account_id===user&&binding.state==='ACTIVE'&&binding.binding_epoch===revision);
      if(action==='generate'){
        check(available()&&data.consent===true);
        if(!lea.hasGrant(user))lea.grantMuse(user,user,{});
        const result=lea.generateKey(user,{device_scope:device,scopes:['muse.execute'],confirmMethod:'owner-session'});
        return reply(200,{ok:true,id:result.record.key_id,secret:result.key});
      }
      const keys=lea.listKeys(user).filter(k=>k.device_scope===device&&k.status==='active'&&k.binding_epoch===revision).map(k=>k.key_id);
      if(action==='list')return reply(200,{ok:true,keys});
      if(action==='revoke'&&keys.includes(data.id)){
        check(lea.revokeKey(data.id,user,'owner-revoke')?.ok);
        return reply(200,{ok:true});
      }
      return reply(400,{ok:false});
    }catch{return reply(403,{ok:false});}
    finally{busy--;}
  };
}
module.exports={BASE,createAccountHttp,manual};
