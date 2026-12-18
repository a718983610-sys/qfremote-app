'use strict';
// In-memory parser/renderer test only. Never loaded by product startup.
const {Readable}=require('node:stream'), {randomBytes}=require('node:crypto');
const SCHEMA='qfr.product-native.v1',AUD='qfr.product-native.readonly.v1',FRAME='application/vnd.qfr.view-rgba.v1';
const card=(id,opts={})=>({id,name:'同名测试设备',platform:'Windows',online:true,busy:false,...opts});
function scope(id,until,override={}){
  return {id,binding_revision:12,access_revision:'4.17.8.23',valid_until_unix:Math.floor(until/1000),...override};
}
function frame(seq=1,w=1,h=1){
  const b=Buffer.alloc(24);
  b.write('QFV1');b.writeBigUInt64BE(BigInt(seq),4);b.writeUInt32BE(w,12);b.writeUInt32BE(h,16);b.writeUInt32BE(0xc97b3eff,20);
  return b;
}
function packet(q, value, opts={}){
  const isView=q.action==='view';
  const chunks=(Array.isArray(value)?value:[value]).map(i=>Buffer.from(i));
  const base=[['content-type',isView?FRAME:'application/json; charset=utf-8'],['cache-control','no-store, private'],
    ['cross-origin-resource-policy','same-origin']];
  if(!isView)base.push(['content-length',String(chunks.reduce((n,v)=>n+v.length,0))]);
  const headers=new Map([...base,...Object.entries(opts.headers||{})]);
  const body=new Readable({read(){}});
  for(const b of chunks)body.push(b);
  if(!opts.hold)body.push(null);
  return {nonce:q.nonce,headers,body};
}
function jsonReply(q, data={}){
  const {lease}=q, {account_id,login_id,login_generation,expiresAtMs:expires_at_ms}=lease;
  return {ok:true,schema:SCHEMA,audience:AUD,channel:'software',request_nonce:q.nonce,
    login:{account_id,login_id,login_generation,expires_at_ms},view_available:true,...data};
}
function page(q,devices,nextAfter=null,view_available=true){
  return jsonReply(q,{view_available,devices:devices.map(d=>({...d,...scope(d.id,q.lease.expiresAtMs)})),nextAfter});
}
function mockClient(leaseOverrides={}){
  let lease=Object.freeze({schema:SCHEMA,account_id:'account-A',login_id:'login-A',login_generation:1,
    channel:'software',origin:'https://app.qfremote.top',expiresAtMs:(Math.floor(Date.now()/1000)+40)*1000,...leaseOverrides});
  const requests=[], callbacks=new Set();
  const fake={requests,current:()=>lease,
    subscribe(fn){callbacks.add(fn);return ()=>callbacks.delete(fn);},
    change(overrides={}){lease=Object.freeze({...lease,...overrides});for(const fn of callbacks)fn();},
    async post(l,action,signal){
      if(l!==lease)throw Error('incorrect internal scope');
      const q={...action,lease,signal,nonce:randomBytes(32).toString('hex')};requests.push(q);
      return fake.reply(q);
    },
    default(q){
      if(q.action==='view')return packet(q,frame());
      const data=q.action==='revalidate'?jsonReply(q,{device:scope(q.deviceId,q.lease.expiresAtMs)}):
        page(q,[card('dev-01'),card('dev-02')]);
      return packet(q,JSON.stringify(data));
    },
    reply(q){return fake.default(q);},
    media(fn){fake.reply=q=>q.action==='view'?fn(q):fake.default(q);},
  };
  return fake;
}
module.exports={SCHEMA,AUD,FRAME,card,scope,frame,packet,jsonReply,page,mockClient};
