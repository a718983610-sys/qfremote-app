'use strict';

// Isolated Linux adapter for the CA-only qfcore-web-view executable. The
// operator supplies the binary (SHA pinned), public trust and a real, separate
// scoped issuer. No default, remote shell, browser token or user-supplied URL.
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {isIP}=require('node:net');
const path=require('node:path');
const MAX_WIDTH=960,MAX_HEIGHT=540,MAX_RASTER=MAX_WIDTH*MAX_HEIGHT*4;
const MAX_EXE_BYTES=128*1024*1024;
const MAX_TIME_MS=20_000;
const id=s=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(s)&&s!=='constructor';
const digest=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const fault=()=>new Error('QFCore Web view worker unavailable');

function inspectWorker(workerPath,hash) {
  if(process.platform!=='linux'||typeof workerPath!=='string'||!path.isAbsolute(workerPath)||!digest(hash))
    throw fault();
  const fd=fs.openSync(workerPath,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const info=fs.fstatSync(fd);
    if(!info.isFile()||info.size>MAX_EXE_BYTES||info.size<1||
       (info.mode&0o022)!==0||(info.mode&0o111)===0) throw fault();
    const buffer=Buffer.allocUnsafe(64*1024);
    const h=createHash('sha256');
    for(let p=0;p<info.size;){
      const size=fs.readSync(fd,buffer,0,Math.min(buffer.length,info.size-p),p);
      if(size<=0) throw fault();
      h.update(buffer.subarray(0,size));p+=size;
    }
    const after=fs.fstatSync(fd);
    if(info.size!==after.size||info.mtimeMs!==after.mtimeMs||info.ctimeMs!==after.ctimeMs||
       h.digest('hex')!==hash) throw fault();
    return fd;
  } catch(e){fs.closeSync(fd);throw e;}
}

function encodeJob(identity,access,context,token) {
  return encodeWorkerJob(identity,access,context,token,false);
}
const SOFTWARE_DOMAIN=Buffer.from('QFCORE-SOFTWARE-VIEW-TOKEN-v1').toString('hex');
function encodeSoftwareJob(identity,access,context,token) {
  if(identity.channel!=='software'||context.channel!=='software'||
     !positive(context.mappingRevision)||!positive(context.directoryRevision)||
     typeof token!=='string'||!token.startsWith(SOFTWARE_DOMAIN)) throw fault();
  return encodeWorkerJob(identity,access,context,token,true);
}
function encodeWorkerJob(identity,access,context,token,software) {
  if(!id(identity.account_id)||!id(identity.login_id)||!id(access.device_id)||
     identity.account_id!==access.account_id||identity.login_id!==access.login_id||
     identity.login_generation!==access.login_generation||
     ![identity.login_generation,access.binding_revision,context.licenseRevision,context.revocationSequence,
       access.session_expires_at].every(positive)||
     !Array.isArray(access.capabilities)||access.capabilities.length!==1||access.capabilities[0]!=='ViewDesktop'||
     typeof token!=='string'||token.length<130||token.length>4096||token.length%2!==0||
     /[^0-9a-f]/.test(token)) throw fault();
  const budget=Math.min(MAX_TIME_MS,access.session_expires_at*1000-Date.now());
  if(!positive(budget))throw fault();
  const bytes=Buffer.from([identity.account_id,access.device_id,identity.login_id,identity.login_generation,
    access.binding_revision,context.licenseRevision,context.revocationSequence,budget,token].join('\n'),'ascii');
  if(bytes.length>4608)throw fault();
  const packet=Buffer.allocUnsafe(8+bytes.length);
  packet.write(software?'QFSJ':'QFWJ');packet.writeUInt32BE(bytes.length,4);bytes.copy(packet,8);
  bytes.fill(0);
  return packet;
}

// Additional *rejection* fence, not an authorization parser. Rust still
// verifies the token signature, independent current ACL, exact role and
// relay, and decodes the first frame before any media can be delivered.
function grantFence(token,identity,access,startedAt){
  const raw=Buffer.from(token,'hex');
  let at=SOFTWARE_DOMAIN.length/2;
  const u32=()=>{const n=raw.readUInt32BE(at);at+=4;return n;};
  const u64=()=>{const n=Number(raw.readBigUInt64BE(at));at+=8;if(!positive(n))throw fault();return n;};
  const text=()=>{
    const size=u32();
    if(size<1||size>96||at+size>raw.length)throw fault();
    const s=raw.toString('latin1',at,at+size);at+=size;
    if(!id(s))throw fault();
    return s;
  };
  try{
    const kid=text(),key=text();
    if(text()!==identity.account_id||text()!==identity.login_id)throw fault();
    const issued=u64(),until=u64(),now=Math.floor(Date.now()/1000);
    if(issued<startedAt||issued>now||now>=until||until>access.session_expires_at||
      until-issued>MAX_TIME_MS/1000||u32()!==1||text()!==access.device_id||u32()!==1||
      at+2+64!==raw.length||raw.readUInt16BE(at)!==1)throw fault();
    const tag=createHash('sha256').update('qfr-lab-grant/v1\n'+kid+'\n'+key).digest('hex');
    return Object.freeze({tag,until});
  }finally{raw.fill(0);}
}

function socketAddress(s) {
  if(typeof s!=='string')return false;
  const m=/^(?:\[([\da-f:]+)\]|([\d.]+)):(\d{1,5})$/i.exec(s);
  return !!(m&&isIP(m[1]||m[2])&&+m[3]>0&&+m[3]<=65535);
}

function wait(promise,signal) {
  if(signal.aborted)return Promise.reject(fault());
  let onAbort;
  const cancel=new Promise((_,reject)=>{
    onAbort=()=>reject(fault());
    signal.addEventListener('abort',onAbort,{once:true});
  });
  return Promise.race([promise,cancel]).finally(()=>signal.removeEventListener('abort',onAbort));
}

const softwareOnly=new WeakMap();
function createReadonlyProcessTransport(opts) {
  return openProcess(opts,false);
}
// The native gateway accepts only a handle actually constructed here, not
// a Web transport or a caller-provided generic open function.
function createSoftwareReadonlyProcessTransport(opts) {
  const transport=openProcess({...opts,authorizeView:opts.authorizeSoftwareView},true);
  const wrapper=Object.freeze({signerSha256:opts.signerSha256,dispose(){
    if(softwareOnly.delete(wrapper))transport.dispose();
  }});
  softwareOnly.set(wrapper,transport);
  return wrapper;
}
function bindSoftwareReadonlyProcessTransport(handle) {
  if(!softwareOnly.has(handle))return null;
  return (...args)=>{
    const configured=softwareOnly.get(handle);
    if(!configured)throw fault();
    return configured.openReadonly(...args);
  };
}
function openProcess(opts,software) {
  const {workerPath,workerSha256,serverAddress,caPolicyPath,leafPin,authorizeView}=opts;
  if(!socketAddress(serverAddress)||typeof caPolicyPath!=='string'||!path.isAbsolute(caPolicyPath)||
     !digest(leafPin)||typeof authorizeView!=='function')throw fault();
  const fd=inspectWorker(workerPath,workerSha256);
  let disposed=false;
  async function openReadonly(identity,access,context) {
    if(disposed||context.signal.aborted)throw fault();
    // The supervised provider is the only place allowed to deliver a pinned
    // signed current Web-view ticket. This adapter cannot create one.
    const startedAt=Math.floor(Date.now()/1000);
    const token=await wait(Promise.resolve(authorizeView(identity,access,context)),context.signal);
    if(disposed||context.signal.aborted)throw fault();
    const packet=(software?encodeSoftwareJob:encodeJob)(identity,access,context,token);
    let child,grant;
    try {
      if(software&&context.acceptSegment){
        grant=grantFence(token,identity,access,startedAt);
        if(context.acceptSegment(grant)!==true||context.signal.aborted)throw fault();
      }
      // Exec the inspected inode, not a later resolution of the path.
      child=spawn('/proc/self/fd/3',[serverAddress,caPolicyPath,leafPin],
        {shell:false,env:{},stdio:['pipe','pipe','ignore',fd]});
    } catch(e){packet.fill(0);throw e;}
    const input=child.stdin,output=child.stdout;
    input.on('error',()=>{});output.on('error',()=>{});
    let workerError=false,ended=false,closed=false,pending=false,closing;
    child.once('error',()=>{workerError=true;});
    const exit=once(child,'close').catch(()=>[]);
    const iterator=output[Symbol.asyncIterator]();
    let rest=Buffer.alloc(0);
    const write=buffer=>new Promise((resolve,reject)=>input.write(buffer,e=>e?reject(fault()):resolve()));
    const sent=write(packet).finally(()=>packet.fill(0));
    sent.catch(()=>{});
    async function read(n,signal,allowEof=false) {
      const result=Buffer.allocUnsafe(n);
      let off=0;
      while(off<n){
        if(!rest.length){
          const next=await wait(iterator.next(),signal);
          if(next.done){
            ended=true;
            const [code]=await wait(exit,signal);
            if(allowEof&&off===0&&code===0&&!workerError)return null;
            throw fault();
          }
          if(!Buffer.isBuffer(next.value)||next.value.length>MAX_RASTER+48)throw fault();
          rest=next.value;
          continue;
        }
        const count=Math.min(n-off,rest.length);
        rest.copy(result,off,0,count);off+=count;rest=rest.subarray(count);
      }
      return result;
    }
    function close(){
      if(closing)return closing;
      closed=true;
      context.signal.removeEventListener('abort',abort);
      if(!ended && !input.destroyed)input.end();
      output.resume();
      closing=(async()=>{
        let timer;
        const keep=setTimeout(()=>{if(child.exitCode===null)child.kill('SIGKILL');},1050);
        keep.unref();
        try {
          const [code,signal]=await Promise.race([exit,new Promise(r=>{timer=setTimeout(()=>r([]),1150);})]);
          return code===0&&signal===null&&!workerError;
        }
        finally {clearTimeout(keep);clearTimeout(timer);}
      })();
      return closing;
    }
    const abort=()=>{void close();};
    context.signal.addEventListener('abort',abort,{once:true});
    if(context.signal.aborted)abort();
    return Object.freeze({
      ...(grant?{grant}:{}),
      async next(signal) {
        if(ended)return null;
        if(closed||pending||signal.aborted||context.signal.aborted)throw fault();
        pending=true;
        try {
          await wait(sent,signal);
          await wait(write(Buffer.from('N')),signal);
          const head=await read(48,signal,true);
          if(head===null)return null;
          if(head.subarray(0,4).toString('ascii')!==(software?'QFS1':'QFW1'))throw fault();
          const relayId=head.subarray(4,20).toString('hex'),generation=Number(head.readBigUInt64BE(20)),
            sequence=Number(head.readBigUInt64BE(28)),width=head.readUInt32BE(36),height=head.readUInt32BE(40),
            size=head.readUInt32BE(44);
          if(/^0+$/.test(relayId)||generation!==1||!positive(sequence)||width<1||height<1||
             width>MAX_WIDTH||height>MAX_HEIGHT||size!==width*height*4||size>MAX_RASTER)throw fault();
          return {relayId,generation,sequence,width,height,rgba:await read(size,signal)};
        } finally {pending=false;}
      },
      close,
    });
  }
  return Object.freeze({openReadonly,dispose(){if(!disposed){disposed=true;fs.closeSync(fd);}}});
}

module.exports={createReadonlyProcessTransport,createSoftwareReadonlyProcessTransport,
  bindSoftwareReadonlyProcessTransport,inspectWorker,encodeJob};
