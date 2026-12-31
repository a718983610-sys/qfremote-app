'use strict';

const http = require('node:http');
const {randomBytes} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Only the service can map an enrolled node to the pre-existing assistant
// credential. Do not accept an origin, socket path, token or node from an
// API caller. The ordinary bridge independently verifies the role and node.
function localBridge({socketPath, bindingsFile, ownsDevice, grants, resolveLicensedPc}) {
  if (!socketPath || (!bindingsFile && !grants)) return null;
  if (!path.isAbsolute(socketPath) || (bindingsFile && !path.isAbsolute(bindingsFile))) return null;
  const automatic=!bindingsFile && grants && typeof resolveLicensedPc==='function';
  const live=new Map();
  let lastPublished=0;
  function publish(force) {
    if (!automatic || (!force && (!live.size || performance.now()-lastPublished<750))) return;
    grants.publish([...live.values()]);
    lastPublished=performance.now();
  }
  function release(binding) {
    if (live.delete(binding.tokenId)) publish(true);
  }
  const agent = new http.Agent({keepAlive:true, maxFreeSockets:3});
  const unavailable = () => Object.assign(new Error('bridge unavailable'), {code:'QFR_BRIDGE_UNAVAILABLE'});
  let last;
  function resolve(account, nodeId, keyId, existing) {
    if (automatic) {
      const deviceId=resolveLicensedPc(account,nodeId);
      if (!deviceId || !keyId || !ownsDevice(account,deviceId)) return null;
      if (existing) return existing.account===account && existing.nodeId===nodeId &&
          existing.deviceId===deviceId && existing.keyId===keyId ? existing : null;
      const tokenId='lea_'+randomBytes(16).toString('hex');
      return {account,nodeId,keyId,deviceId,tokenId,token:tokenId+'.'+randomBytes(32).toString('hex'),
        numberedInput:false,localOnly:true};
    }
    const st = fs.lstatSync(bindingsFile, {bigint:true});
    if (!st.isFile() || st.size > 1048576n || (st.mode & 0o077n) ||
        (st.uid !== 0n && st.uid !== BigInt(process.geteuid()))) throw unavailable();
    const stamp = [st.dev,st.ino,st.ctimeNs,st.mtimeNs,st.size].join('/');
    if (!last || last.stamp !== stamp) {
      const fd = fs.openSync(bindingsFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const current = fs.fstatSync(fd,{bigint:true});
        if (current.ino !== st.ino || current.dev !== st.dev || current.ctimeNs !== st.ctimeNs) throw unavailable();
        const { rows } = JSON.parse(fs.readFileSync(fd,'utf8'));
        if (!Array.isArray(rows) || rows.length > 1000) throw unavailable();
        last = {stamp, rows};
      } finally { fs.closeSync(fd); }
    }
    const matches = last.rows.filter(r => r?.account === account && r.nodeId === nodeId);
    if (matches.length !== 1) return null;
    const row = matches[0];
    if (typeof row.token !== 'string' || !/^[a-zA-Z0-9_-]{1,64}\.[a-f0-9]{32}$/.test(row.token) ||
        typeof row.deviceId !== 'string' || !/^[a-f0-9]{64}$/.test(row.deviceId) ||
        !ownsDevice(account,row.deviceId)) return null;
    return {account, nodeId, token:row.token, tokenId:row.token.split('.')[0], deviceId:row.deviceId,
      numberedInput:row.numberedInput === true};
  }

  function request(binding, endpoint, body, options={}) {
    const headers = { authorization:'Bearer ' + binding.token };
    if (options.ticket) headers['x-qfr-entitlement'] = options.ticket;
    if (options.refs) headers['x-qfr-frame-format']='rect-refs-v1';
    const encoded = body ? Buffer.from(JSON.stringify(body)) : null;
    if (encoded) {
      headers['content-type']='application/json';
      headers['content-length']=String(encoded.length);
    }
    return new Promise((resolve,reject)=>{
      const req = http.request({socketPath, agent, method:encoded?'POST':'GET', path:endpoint,
        headers,signal:options.signal}, res=>{
        if (options.stream && res.statusCode === 200 && /^application\/x-ndjson\b/.test(res.headers['content-type'] || '')) {
          req.setTimeout(0);
          resolve({status:200,stream:res,refs:options.refs===true && res.headers['x-qfr-frame-format']==='rect-refs-v1'});
          return;
        }
        const parts=[];
        let bytes=0;
        res.on('data',b=>{
          bytes+=b.length;
          if (bytes>32*1024*1024) res.destroy(unavailable());
          else parts.push(b);
        });
        res.once('error',()=>reject(unavailable()));
        res.once('end',()=>{
          try {
            const json = JSON.parse(Buffer.concat(parts).toString('utf8'));
            if (!json || typeof json !== 'object') throw unavailable();
            resolve({status:res.statusCode,json});
          } catch { reject(unavailable()); }
        });
      });
      req.setTimeout(options.timeout || 5000,()=>req.destroy(unavailable()));
      req.once('error',()=>reject(unavailable()));
      req.end(encoded);
    });
  }
  return {
    resolve,
    renew:()=>publish(false),
    async open(binding,signal) {
      try {
        if (automatic) {live.set(binding.tokenId,binding);publish(true);}
        const result=await request(binding,'/session/open',{nodeId:binding.nodeId,deferFirstFrame:true},{timeout:15000,signal});
        if (result.status!==200 || !/^sess_[a-f0-9]{16}$/.test(result.json?.sessionId)) release(binding);
        return result;
      } catch(e) {release(binding);throw e;}
    },
    async close(s) {
      try {return await request(s.binding,s.path+'/close',{}, {timeout:2500});}
      finally {release(s.binding);}
    },
    lease: s=>request(s.binding,s.path+'/lease',{reason:'app-wait',taskId:'ai-api',durationMs:120000}),
    // Explicit channel choice into the bridge /fast/open: 'video' opens the
    // continuous lane, 'snapshot' switches an open lane back to snapshot
    // transport (the bridge ends any live stream with CHANNEL_CHANGE).
    // The bridge re-decides from the signed entitlement ticket; this choice
    // is never an entitlement claim.
    openChannel: (s,ticket,channel)=>request(s.binding,s.path+'/fast/open',
      {channel:channel==='video'?'video':'snapshot'},{ticket}),
    openVideo: (s,ticket)=>request(s.binding,s.path+'/fast/open',{channel:'video'},{ticket}),
    stream: (s,ticket,signal,refs)=>request(s.binding,s.path+'/fast/stream',null,{ticket,signal,stream:true,refs}),
    frame: (s,after)=>request(s.binding,s.path+'/frame/latest?allowHistorical=1'+
      (Number.isSafeInteger(after)?'&afterSeq='+after:'')),
    input: (s,body,ticket,signal)=>request(s.binding,s.path+(ticket?'/fast/input':'/ai/op'),body,{ticket,signal}),
    receipt: (s,opId,ticket)=>request(s.binding,s.path+'/fast/receipt?opId='+encodeURIComponent(opId),null,{ticket}),
    // Clipboard: no body reads (GET), a {text} body writes (POST) — the
    // bridge route is GET|POST /session/:id/clipboard either way.
    clipboard: (s,body)=>request(s.binding,s.path+'/clipboard',body===undefined?null:body),
    destroy() {
      agent.destroy();
      if (live.size) {live.clear();publish(true);}
    },
  };
}

module.exports={localBridge};
