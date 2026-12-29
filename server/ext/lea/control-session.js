'use strict';

const {randomUUID} = require('node:crypto');
const {pipeline} = require('node:stream/promises');

const OP_ID = /^[A-Za-z0-9._-]{1,128}$/;
const PATHS = new Set(['POST connect','POST keepalive','POST input','GET receipt','GET frame','GET stream','POST close']);
function problem(status,code,msg=code) {
  return Object.assign(new Error(code),{publicFailure:{status,code,msg}});
}
function parseAction(body) {
  const {opId,kind,x,y,code,deltaY} = body;
  if (typeof opId !== 'string' || !OP_ID.test(opId)) throw problem(400,'QFR_BAD_OP_ID');
  const keyboard = ['key','key-up','key-down'].includes(kind);
  if (keyboard) {
    if (!Number.isInteger(code) || code<1 || code>255) throw problem(400,'QFR_BAD_KEY_CODE');
  } else {
    if (!['move','click','up','down','wheel'].includes(kind) || !Number.isFinite(x) || !Number.isFinite(y) ||
        (kind==='wheel' && (!Number.isFinite(deltaY) || !deltaY))) throw problem(400,'QFR_BAD_POINTER');
  }
  return {command:keyboard?'ui.input':'ui.click',
    input:{opId,kind,...(keyboard?{code}:{x,y,...(kind==='wheel'?{deltaY}:{})}),
      awaitReceipt:body.awaitReceipt===true,includeFrame:false}};
}

// The outward ID belongs to one LEA key and one specific live bridge session.
// Only typed actions cross this boundary. Never forward an internal token,
// an observe link, a caller-supplied route, or the raw open response.
function createControlSessions({core,link,permissionStore,permissionFor,issueTicket,publish,sendJson}) {
  const live = new Map();
  const stopped = new Map();
  const ttlMs=125000;
  function refresh(s) { s.activeUntil=performance.now()+ttlMs; }
  function rememberStop(s) {
    if (stopped.size>=256) stopped.delete(stopped.keys().next().value);
    stopped.set(s.id,{keyId:s.key.key_id,until:performance.now()+300000});
  }
  let timer;
  function bindingFor(key,existing) {
    if (!link || key.self_bind || !key.device_scope) throw problem(503,'QFR_BRIDGE_UNAVAILABLE','本机视频桥未配置，可用普通命令和快照。');
    const binding = link.resolve(key.account_id,'node//'+core.bareNodeId(key.device_scope),key.key_id,existing);
    if (!binding) throw problem(503,'QFR_BRIDGE_NOT_BOUND','该设备尚无可用的视频桥绑定，可用普通命令和快照。');
    return binding;
  }
  function check(key, command='ui.snapshot', {reserved=false,params,confirmed}={}) {
    const a=core.admit({key,deviceId:key.device_scope,command,params,quotaReserved:reserved});
    if (!a.ok) throw problem(a.status,a.code,a.msg);
    if (command!=='ui.snapshot' || params) {
      const setting=permissionFor(key.account_id,command,params,confirmed);
      if (!setting.ok) throw problem(setting.status,setting.code,setting.msg);
    } else if (!permissionStore.get(key.account_id).settings.master) throw problem(403,'QFR_PERMISSION_OFF');
  }
  function current(s,reserved=false) {
    if (live.get(s.key.key_id)!==s) throw problem(409,'QFR_CONTROL_GONE');
    check(s.key,'ui.snapshot',{reserved});
    const b=bindingFor(s.key,s.binding);
    if (b.token!==s.binding.token || b.deviceId!==s.binding.deviceId || b.numberedInput!==s.binding.numberedInput) {
      throw problem(409,'QFR_BINDING_CHANGED');
    }
  }
  function signed(s) {
    if (s.choice==='snapshot' || !permissionStore.check(s.key.account_id,'screen.video').ok) return null;
    try {
      const result=issueTicket(s.key,s.binding);
      return result?.fast===true && result.ticket || null;
    } catch { return null; }
  }
  function rows() {
    const out=[];
    for (const s of live.values()) {
      if (!s.path || !s.video) continue;
      try {
        current(s);
        if (!signed(s)) continue;
        const {account,deviceId,nodeId,tokenId}=s.binding;
        out.push({account,deviceId,nodeId,tokenId,keyId:s.key.key_id});
      } catch { /* invalid bindings are never published */ }
    }
    return out;
  }
  function stopMedia(s) {
    s.stream?.abort();
    s.stream=null;
    s.video=false;
  }
  async function close(s) {
    if (live.get(s.key.key_id)!==s) return;
    live.delete(s.key.key_id);
    s.activeUntil=0;
    s.connectAbort.abort();
    stopMedia(s);
    for (const signal of s.inputs) signal.abort();
    if (!live.size) { clearInterval(timer); timer=null; }
    publish?.();
    if (s.path) await link.close(s).catch(()=>{});
  }
  function revoke(ids) {
    for (const id of ids || []) {
      const s=live.get(id);
      if (s) void close(s);
    }
  }
  function review() {
    for (const s of live.values()) {
      try {
        // Publishing a Pro authority row or reading a cached frame must
        // never keep a deserted connection alive. Only a live owner renews.
        if (performance.now()>=s.activeUntil) { void close(s); continue; }
        current(s);
        if (s.video && !signed(s)) { stopMedia(s); publish?.(); }
      } catch { void close(s); }
    }
    try {link?.renew?.();} catch {for (const s of live.values()) void close(s);}
  }
  function changed(account) {
    for (const s of live.values()) {
      if (s.key.account_id!==account) continue;
      // A pending press must have a release path even if its permission
      // is disabled while the host is still answering.
      if (s.inputs.size || s.held.size) void close(s);
    }
    review();
  }
  function validate(s,reply) {
    const reason=reply.json?.code || reply.json?.error;
    if (reason==='USER_DISCONNECT' || reason==='USER_TAKEOVER') {
      rememberStop(s);
      void close(s);
      throw problem(410,reason);
    }
    if ((reply.status===404 && reason==='session-not-found') ||
        ['session-ending','session-not-live','session-replaced'].includes(reason)) {
      void close(s);
      throw problem(409,'QFR_CONTROL_GONE','连接已结束，请重新连接原设备。');
    }
    if (reply.status>=400) {
      const code=reply.json?.code || reply.json?.error;
      throw problem(reply.status,typeof code==='string' && /^[a-z0-9_-]{1,80}$/i.test(code)?code:'QFR_BRIDGE_REFUSED');
    }
  }
  function describe(s,extra={}) {
    return {ok:true,control_id:s.id,device_id:s.key.device_scope,key_id:s.key.key_id,
      channel:s.video?'video':'snapshot',format:s.video?'ndjson-tiles':'frame',
      numbered_input:s.video && s.binding.numberedInput,screen:s.screen,
      initial_frame_complete:s.initialFrameComplete,
      keepalive_ms:30000,...extra};
  }
  async function negotiate(s) {
    const ticket=signed(s);
    if (!ticket) {
      if (s.video) { stopMedia(s); publish?.(); }
      return;
    }
    if (s.video) return;
    s.video=true;
    try {
      publish?.();
      const opened=await link.openVideo(s,ticket);
      current(s);
      validate(s,opened);
      if (!opened.json.fast || !signed(s)) throw problem(409,'QFR_VIDEO_UNAVAILABLE');
      s.fallback=null;
    } catch (error) {
      stopMedia(s);
      publish?.();
      current(s);
      s.fallback=error.publicFailure?.code || 'QFR_VIDEO_UNAVAILABLE';
    }
  }
  async function connect(key,choice) {
    if (choice!=null && !['snapshot','video','auto'].includes(choice)) throw problem(400,'QFR_BAD_CHANNEL');
    check(key);
    let s=live.get(key.key_id);
    if (s) {
      current(s);
      if (s.opening) return s.opening;
      s.choice=choice || 'auto';
      const lease=await link.lease(s);
      validate(s,lease);
      current(s);
      refresh(s);
      await negotiate(s);
      return describe(s,{reused:true,fallback_reason:s.fallback});
    }
    s={id:randomUUID(),binding:bindingFor(key),key:{key_id:key.key_id,account_id:key.account_id,device_scope:key.device_scope},
      connectAbort:new AbortController(),choice:choice || 'auto',video:false,seen:new Set(),held:new Set(),inputs:new Set()};
    refresh(s);
    live.set(key.key_id,s);
    if (!timer) { timer=setInterval(review,250); timer.unref(); }
    s.opening=(async()=>{
      try {
        const opened=await link.open(s.binding,s.connectAbort.signal);
        validate(s,opened);
        if (!/^sess_[a-f0-9]{16}$/.test(opened.json.sessionId)) throw problem(502,'QFR_BAD_BRIDGE_RESPONSE');
        s.path='/session/'+opened.json.sessionId;
        if (live.get(key.key_id)!==s) {
          await link.close(s).catch(()=>{});
          throw problem(409,'QFR_CONTROL_GONE');
        }
        current(s);
        s.initialFrameComplete=opened.json.frameComplete===true;
        s.screen={width:opened.json.screen?.width,height:opened.json.screen?.height};
        await negotiate(s);
        current(s);
        return describe(s,{reused:false,fallback_reason:s.fallback});
      } catch (e) {
        await close(s);
        throw e;
      } finally { s.opening=null; }
    })();
    return s.opening;
  }
  async function dispatch(s,body,res) {
    const {command,input}=parseAction(body);
    const opts={params:body,confirmed:body.confirmed};
    check(s.key,command,opts);
    if (s.seen.has(input.opId)) throw problem(409,'DUPLICATE_OP','该操作已提交，请查回执，切勿重复执行。');
    if (s.seen.size>=100000) throw problem(409,'QFR_CONTROL_RECONNECT');
    const ticket=s.video && s.binding.numberedInput ? signed(s) : null;
    const charge=core.consumeKeyQuota(s.key.key_id);
    if (!charge.ok) throw problem(charge.status,charge.code,charge.msg);
    s.seen.add(input.opId);
    const abort=new AbortController();
    s.inputs.add(abort);
    const cancel=()=>abort.abort();
    res.once?.('close',cancel);
    try {
      const reply=await link.input(s,input,ticket,abort.signal);
      current(s,true);
      check(s.key,command,{...opts,reserved:true});
      validate(s,reply);
      const {kind,code}=input;
      if (kind==='key-down') s.held.add(code);
      if (kind==='key-up') s.held.delete(code);
      if (kind==='down') s.held.add('pointer');
      if (kind==='up') s.held.delete('pointer');
      const {ok,hostReceipt,hostAck,pending,receiptStatus,transport,effectVerified}=reply.json;
      sendJson(res,reply.status,{ok,opId:input.opId,code:reply.json.code,hostReceipt:hostReceipt===true,
        hostAck:hostAck===true,pending:pending===true,receiptStatus,transport,effectVerified:effectVerified===true,
        replayed:false,quota_remaining:charge.record.quota_remaining});
    } catch (error) {
      if (!error.publicFailure) {
        // The wire may have accepted even a down with a lost reply. Closing
        // the lane releases its held inputs and invalidates the control ID.
        void close(s);
        throw problem(502,'QFR_INPUT_UNKNOWN','操作结果不明，请先核对画面，不要自动重试。');
      }
      throw error;
    } finally {
      res.removeListener?.('close',cancel);
      s.inputs.delete(abort);
      if (charge.record.quota_remaining===0) {
        stopMedia(s);
        publish?.();
        if (s.held.size) void close(s);
      }
    }
  }
  async function handle({req,res,url,action,key,body}) {
    try {
      if (!PATHS.has(req.method+' '+action)) throw problem(404,'NOT_FOUND');
      if (body?.__tooLarge || !body || Array.isArray(body) || typeof body!=='object') throw problem(400,'QFR_VALIDATION');
      if (body.device_id!=null && core.bareNodeId(body.device_id)!==core.bareNodeId(key.device_scope)) {
        throw problem(403,'QFR_SCOPE_DENIED');
      }
      if (action==='connect') {
        const pending=connect(key,body.channel);
        const candidate=live.get(key.key_id);
        if (candidate) candidate.waiters=(candidate.waiters || 0)+1;
        let released=false;
        const release=()=>{
          if (released || !candidate) return;
          released=true;
          if (--candidate.waiters===0 && !candidate.attached) void close(candidate);
        };
        res.once?.('close',release);
        if (res.destroyed) release();
        try {
          const data=await pending;
          if (res.destroyed) return;
          if (!candidate || live.get(key.key_id)!==candidate) throw problem(409,'QFR_CONTROL_GONE');
          candidate.attached=true;
          return sendJson(res,200,data);
        } finally {
          // If every waiting caller cancelled before receiving an ID,
          // release this opening. A late cancel cannot kill a reused one.
          res.removeListener?.('close',release);
          release();
        }
      }
      const s=live.get(key.key_id);
      const id=req.headers['x-qfr-control-id'];
      if (!s || !s.path || id!==s.id) {
        const last=stopped.get(id);
        if (last?.keyId===key.key_id && last.until>performance.now()) throw problem(409,'USER_DISCONNECT');
        throw problem(409,'QFR_CONTROL_GONE');
      }
      if (action==='close') { rememberStop(s); await close(s); return sendJson(res,200,{ok:true,closed:true}); }
      current(s,action==='receipt');
      if (action==='input') return await dispatch(s,body,res);
      if (action==='keepalive') {
        const reply=await link.lease(s);
        validate(s,reply);
        current(s);
        refresh(s);
        await negotiate(s);
        current(s);
        return sendJson(res,200,describe(s,{lease_ms:reply.json.lease?.expiresInMs,fallback_reason:s.fallback}));
      }
      if (action==='frame') {
        check(s.key,'ui.snapshot',{params:{}});
        const reply=await link.frame(s);
        current(s);
        check(s.key,'ui.snapshot',{params:{}});
        validate(s,reply);
        const charge=core.consumeKeyQuota(s.key.key_id);
        if (!charge.ok) throw problem(charge.status,charge.code,charge.msg);
        return sendJson(res,200,{...reply.json,quota_remaining:charge.record.quota_remaining});
      }
      if (action==='receipt') {
        const opId=url.searchParams.get('opId');
        if (!opId || !OP_ID.test(opId) || !s.seen.has(opId)) throw problem(404,'RECEIPT_UNKNOWN');
        const ticket=signed(s);
        if (!ticket || !s.binding.numberedInput) throw problem(404,'RECEIPT_UNKNOWN');
        const reply=await link.receipt(s,opId,ticket);
        current(s,true);
        validate(s,reply);
        return sendJson(res,reply.status,reply.json);
      }
      const ticket=s.video && signed(s);
      if (!ticket) throw problem(409,'QFR_SNAPSHOT_ONLY','当前为快照通道。');
      const controller=new AbortController();
      s.stream?.abort();
      s.stream=controller;
      const cancel=()=>controller.abort();
      res.once('close',cancel);
      try {
        const reply=await link.stream(s,ticket,controller.signal);
        validate(s,reply);
        current(s);
        if (!signed(s) || s.stream!==controller || !reply.stream) throw problem(409,'QFR_SNAPSHOT_ONLY');
        res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store','X-Accel-Buffering':'no'});
        res.flushHeaders?.();
        await pipeline(reply.stream,res,{signal:controller.signal});
      } finally {
        res.removeListener('close',cancel);
        if (s.stream===controller) s.stream=null;
        controller.abort();
      }
    } catch (err) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      const {status,code,msg}=err.publicFailure || {status:503,code:'QFR_BRIDGE_UNAVAILABLE',msg:'视频桥暂不可用，可用普通命令和快照。'};
      return sendJson(res,status,{ok:false,code,msg,replayed:false});
    }
  }
  return {handle,rows,changed,revoke,review,shutdown:async()=>{
    await Promise.all([...live.values()].map(close));
    link?.destroy?.();
  }};
}

module.exports={createControlSessions};
