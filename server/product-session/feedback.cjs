'use strict';
// Only trusted startup code supplies the mail relay and transport binding.
const { createHash } = require('node:crypto');
const PATH = '/api/qfr-feedback/v1';
const TYPES = new Set(['connection','account','billing','suggestion','other']);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const WINDOW = 10 * 60_000, MAX_BODY = 720_000, MAX_ATTACHMENT = 512 * 1024;
const BUSY_RETRY_SECONDS = 5, PROCESSING_RECHECK_SECONDS = 5, INBOX_RECHECK_SECONDS = 5;
const DELIVERY_RETRY_SECONDS = 5;
function reply(res,status,code,id=null,retryAfter=null) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...(retryAfter===null?{}:{'Retry-After':String(retryAfter)})});
  res.end(JSON.stringify({ok:status===202||status===200,code,...(id?{id}:{})}));
}
function validate(value) {
  if (!value || typeof value!=='object'||Array.isArray(value)||
      Object.keys(value).sort().join(',')!=='attachment,contact,description,honey,id,title,type')return null;
  const {type,title,description,contact,id,attachment,honey}=value;
  const clean=(v,min,max)=>typeof v==='string'&&v.trim().length>=min&&v.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(v);
  if (!TYPES.has(type)||!clean(title,2,100)||/[\r\n]/.test(title)||!clean(description,5,2000)||
      !clean(contact,0,120)||/[\r\n]/.test(contact)||!(typeof id==='string'&&ID.test(id))||honey!=='')return null;
  const image=attachment===null?null:checkedImage(attachment);
  if(attachment!==null&&!image)return null;
  return {id,type,title:title.trim(),description:description.trim(),contact:contact.trim(),attachment:image};
}
function checkedImage(attachment) {
  if (typeof attachment!=='string'||attachment.length>700_000||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(attachment)||attachment.length%4!==0)return null;
  const buf=Buffer.from(attachment,'base64');
  if (buf.length>MAX_ATTACHMENT||buf.toString('base64')!==attachment)return null;
  const isPng=buf.length>=24&&buf.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
  const isJpg=buf.length>=16&&buf.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))&&buf.subarray(-2).equals(Buffer.from('ffd9','hex'));
  if(!isPng&&!isJpg)return null;
  return {filename:isPng?'screenshot.png':'screenshot.jpg',mime:isPng?'image/png':'image/jpeg',base64:attachment};
}

function createFeedback({origin, deliver, verifyPeer=null, inspectAttachment=null, clock=Date.now, relayTimeoutMs=8000, confirmInbox=null}) {
  const target=new URL(origin);
  if(target.protocol!=='https:'||target.origin!==origin||typeof deliver!=='function')throw Error('feedback configuration refused');
  if(!Number.isInteger(relayTimeoutMs)||relayTimeoutMs<1||relayTimeoutMs>8000)throw Error('feedback relay deadline refused');
  if(confirmInbox!==null&&typeof confirmInbox!=='function')throw Error('feedback inbox verifier refused');
  const rates=new Map(), receipts=new Map();let total=0, windowAt=0, active=0, checkingInbox=0;
  // A recheck hint is actionable only when an inbox verifier is configured.
  const received=(res,id)=>reply(res,202,'RECEIVED',id,confirmInbox?INBOX_RECHECK_SECONDS:null);
  async function reportReceipt(entry,res,id){
    if(entry.delivered)return reply(res,200,'DELIVERED',id);
    // Once the relay accepts, a mailbox query must not turn that receipt
    // back into a pending submission. Only the relay itself can do that.
    if(!confirmInbox||entry.checkingInbox||checkingInbox>=3)return received(res,id);
    entry.checkingInbox=true;
    checkingInbox++;
    const signal=AbortSignal.timeout(4000);
    let onDeadline;
    const deadline=new Promise(resolve=>{
      onDeadline=()=>resolve(false);
      signal.addEventListener('abort',onDeadline,{once:true});
    });
    const settled=Promise.resolve().then(()=>confirmInbox(id,signal)).then(proof=>{
      entry.delivered=!signal.aborted&&proof?.id===id&&proof.inbox===true;
      return entry.delivered;
    }).catch(()=>false).finally(()=>{
      entry.checkingInbox=false;
      entry.at=clock();
      checkingInbox--;
    });
    try {
      const delivered=await Promise.race([settled,deadline]);
      return delivered?reply(res,200,'DELIVERED',id):received(res,id);
    } finally {signal.removeEventListener('abort',onDeadline);}
  }
  return async function(req,res){
    if(req.url!==PATH)return reply(res,404,'NOT_FOUND');
    if(req.method!=='POST')return reply(res,405,'METHOD_NOT_ALLOWED');
    const h=req.headersDistinct;
    const one=(name,value)=>h[name]?.length===1&&h[name][0]===value;
    const peer=req.socket.remoteAddress;
    if (!peer||!one('origin',origin)||!one('host',target.host)||
        (h['sec-fetch-site']&&!one('sec-fetch-site','same-origin'))||
        !(req.socket.encrypted===true||(
          ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer)&&one('x-forwarded-proto','https')&&
          typeof verifyPeer==='function'&&verifyPeer(req.socket)===true)))return reply(res,403,'ACCESS_DENIED');
    if(!one('content-type','application/json')||h['content-encoding']||h['transfer-encoding']||
       h['content-length']?.length!==1||!/^\d+$/.test(h['content-length'][0]))return reply(res,400,'INVALID_FEEDBACK');
    const length=Number(h['content-length'][0]);
    if(length>MAX_BODY)return reply(res,413,'ATTACHMENT_OR_BODY_TOO_LARGE');
    const now=clock();
    if(now-windowAt>=WINDOW||windowAt===0){rates.clear();total=0;windowAt=now;}
    for(const [key,item] of receipts)if(!item.pending&&!item.checkingInbox&&now-item.at>WINDOW)receipts.delete(key);
    const count=rates.get(peer)||0;
    // Keep the existing admission limits; distinguish a known rate reset
    // from temporary saturation, where the retry time is only a hint.
    if(count>=12||total>=45||rates.size>=256&&!rates.has(peer)){
      const wait=Math.min(WINDOW, Math.max(1,windowAt+WINDOW-now));
      return reply(res,429,'TRY_LATER',null,Math.ceil(wait/1000));
    }
    if(active>=3)return reply(res,429,'TRY_LATER',null,BUSY_RETRY_SECONDS);
    rates.set(peer,count+1);total++;active++;
    let releaseAfterRelay=false;
    try {
      const chunks=[];let read=0;
      for await(const chunk of req){read+=chunk.length;if(read>length||read>MAX_BODY)return reply(res,413,'ATTACHMENT_OR_BODY_TOO_LARGE');chunks.push(chunk);}
      if(read!==length)return reply(res,400,'INVALID_FEEDBACK');
      let content;try{content=validate(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))));}
      catch{return reply(res,400,'INVALID_FEEDBACK');}
      if(!content)return reply(res,400,'INVALID_FEEDBACK');
      const fingerprint=createHash('sha256').update(JSON.stringify(content)).digest('hex');
      const previous=receipts.get(content.id);
      if(previous){
        if(previous.fingerprint!==fingerprint||previous.peer!==peer)return reply(res,409,'INVALID_RECEIPT');
        if(previous.pending)return reply(res,409,'STILL_PROCESSING',content.id,PROCESSING_RECHECK_SECONDS);
        // Return the promise without awaiting it here: finally releases the
        // intake slot now. reportReceipt enforces its own mailbox limit.
        return reportReceipt(previous,res,content.id);
      }
      if(receipts.size>=256)return reply(res,429,'TRY_LATER',null,WINDOW/1000);
      const entry={fingerprint,peer,at:now,pending:true};receipts.set(content.id,entry);
      if(content.attachment) {
        // The trusted processor must decode, apply pixel/metadata policy, and
        // return a re-encoded base64 image. A boolean never authorizes forwarding
        // the original upload. Recheck the replacement's type and byte budget.
        let clean=null;
        if(typeof inspectAttachment==='function'){
          const signal=AbortSignal.timeout(2000);
          let stop;
          try {
            const expired=new Promise(resolve=>{stop=()=>resolve(null);signal.addEventListener('abort',stop,{once:true});});
            const replacement=await Promise.race([expired,Promise.resolve().then(()=>inspectAttachment(Object.freeze({...content.attachment}),signal))]);
            if(!signal.aborted)clean=checkedImage(replacement);
          } catch {} finally {if(stop)signal.removeEventListener('abort',stop);}
        }
        if(!clean){receipts.delete(content.id);return reply(res,422,'ATTACHMENT_NOT_ACCEPTED');}
        content={...content,attachment:clean};
      }
      const signal=AbortSignal.timeout(relayTimeoutMs);
      let onDeadline;
      const deadline=new Promise(resolve=>{
        onDeadline=()=>resolve('processing');
        signal.addEventListener('abort',onDeadline,{once:true});
      });
      const failed=()=>{receipts.delete(content.id);return 'failed';};
      const settled=Promise.resolve().then(()=>deliver(content,signal)).then(accepted=>{
        if(accepted!==true)return failed();
        entry.at=clock();entry.pending=false;
        return 'received';
      }).catch(failed);
      try {
        const outcome=await Promise.race([settled,deadline]);
        if(outcome==='processing'){
          // Return before an unresponsive relay. Keep the original receipt and
          // admission slot until it settles; checking the same ID cannot resend it.
          releaseAfterRelay=true;
          void settled.then(()=>{active--;});
          return reply(res,409,'STILL_PROCESSING',content.id,PROCESSING_RECHECK_SECONDS);
        }
        // A newly accepted submission should not wait for a mailbox query.
        // Only a retry of the same receipt checks the inbox; it never resends.
        if(outcome==='received')return received(res,content.id);
        // A configured relay did not acknowledge this attempt. The delay is
        // manual recovery guidance, not a receipt or a scheduled delivery.
        return reply(res,503,'NOT_DELIVERED',content.id,DELIVERY_RETRY_SECONDS);
      } finally {signal.removeEventListener('abort',onDeadline);}
    } finally {if(!releaseAfterRelay)active--;}
  };
}
function configuredRelay({url,apiKey,to}) {
  const relay=new URL(url);
  if(relay.protocol!=='https:'||relay.username||relay.password||relay.hash||!apiKey||
     !/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(to||''))throw Error('feedback relay configuration refused');
  return async (content,signal)=>{
    const response=await fetch(relay,{method:'POST',redirect:'error',signal,headers:{
      'Content-Type':'application/json','Authorization':'Bearer '+apiKey,'Idempotency-Key':content.id
    },body:JSON.stringify({to,reference:content.id,subject:'QFRemote 反馈',type:content.type,
      title:content.title,description:content.description,contact:content.contact,attachment:content.attachment})});
    // The relay body is outside the receipt contract. Cancel it so an
    // unused stream does not linger; do not delay or override the status.
    void response.body?.cancel().catch(()=>{});
    return response.status===202;
  };
}
// Only a trusted launcher supplies this absolute path. The default CLI never reads it.
function windowsCredentialAclRestricted(file) {
  // POSIX mode bits do not exist on Windows. Require the actual NTFS ACL to
  // grant access only to this user, SYSTEM, and Administrators (the same
  // three trustees a fresh user-owned temp file inherits). Any other trustee,
  // explicit Deny, or an owner outside that set is refused.
  const {spawnSync}=require('node:child_process');
  const script=[
    "$ErrorActionPreference='Stop'",
    "function ToSid([string]$id){ if($id -match '^S-\\d'){ return ([System.Security.Principal.SecurityIdentifier]::new($id)).Value }; return ([System.Security.Principal.NTAccount]::new($id)).Translate([System.Security.Principal.SecurityIdentifier]).Value }",
    "$acl=Get-Acl -LiteralPath $env:QFR_FEEDBACK_ACL_TARGET",
    "$rules=@($acl.Access | ForEach-Object { [pscustomobject]@{ sid=(ToSid $_.IdentityReference.Value); type=$_.AccessControlType.ToString() } })",
    "[pscustomobject]@{ current=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; owner=(ToSid $acl.Owner); rules=$rules } | ConvertTo-Json -Compress -Depth 4",
  ].join('; ');
  let result;
  try {
    result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{
      env:{...process.env,QFR_FEEDBACK_ACL_TARGET:file},encoding:'utf8',timeout:8000,windowsHide:true,maxBuffer:65536,
    });
  } catch { return false; }
  if(result.error||result.status!==0)return false;
  let acl;
  try { acl=JSON.parse(String(result.stdout).trim()); } catch { return false; }
  if(!acl||typeof acl.current!=='string'||!Array.isArray(acl.rules))return false;
  const allowed=new Set([acl.current,'S-1-5-18','S-1-5-32-544']);
  if(acl.owner!==acl.current)return false;
  let currentGranted=false;
  for(const rule of acl.rules){
    if(!rule||rule.type!=='Allow'||!allowed.has(rule.sid))return false;
    if(rule.sid===acl.current)currentGranted=true;
  }
  return currentGranted;
}
function loadFeedbackCredential(file, {verifyPeer=null, inspectAttachment=null, confirmInbox=null}={}) {
  const fs=require('node:fs'), path=require('node:path');
  let fd;
  try {
    const windows=process.platform==='win32';
    if(typeof file!=='string'||!path.isAbsolute(file)||(!windows&&!fs.constants.O_NOFOLLOW)||
       (confirmInbox!==null&&typeof confirmInbox!=='function'))throw Error();
    if(windows&&fs.lstatSync(file).isSymbolicLink())throw Error();
    const flags=windows?fs.constants.O_RDONLY:(fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    fd=fs.openSync(file,flags);
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.size>4096)throw Error();
    if(windows){
      const linked=fs.lstatSync(file);
      if(linked.isSymbolicLink()||linked.ino!==stat.ino||linked.dev!==stat.dev||!windowsCredentialAclRestricted(file))throw Error();
    }else{
      const uid=process.getuid();
      if((stat.uid!==uid&&stat.uid!==0)||(stat.mode&0o077)!==0)throw Error();
    }
    const buf=Buffer.alloc(4097);
    let used=0,n;
    while(used<buf.length&&(n=fs.readSync(fd,buf,used,buf.length-used,null))>0)used+=n;
    if(used===0||used>4096)throw Error();
    const cfg=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,used)));
    if(!cfg||typeof cfg!=='object'||Object.keys(cfg).sort().join(',')!=='apiKey,origin,recipient,relayUrl'||
       !Object.values(cfg).every(v=>typeof v==='string')||!(/^[!-~]{1,1024}$/).test(cfg.apiKey))throw Error();
    const site=new URL(cfg.origin);
    if(site.protocol!=='https:'||site.origin!==cfg.origin)throw Error();
    const deliver=configuredRelay({url:cfg.relayUrl, apiKey:cfg.apiKey, to:cfg.recipient});
    return Object.freeze({origin:cfg.origin,deliver,verifyPeer,inspectAttachment,confirmInbox});
  } catch {
    // Never include file paths, parse context, URLs, or credential values in errors.
    throw Error('FEEDBACK_CREDENTIAL_REFUSED');
  } finally {if(fd!==undefined)fs.closeSync(fd);}
}
module.exports={ PATH,createFeedback,configuredRelay,loadFeedbackCredential,validate };
