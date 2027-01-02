'use strict';

const {randomUUID, randomBytes} = require('node:crypto');
const {composeWebFrame} = require('./web-readonly-frame');
const {pipeline} = require('node:stream/promises');
const {setTimeout:delay} = require('node:timers/promises');

const UNSENT = new Set(['OP_BUDGET','bad-pointer','bad-screen','display-outside-screen','pointer-outside','DUPLICATE_OP']);
const RETIRE_TRANSPORT = new Set(['session-replaced','session-closing','transport-unhealthy','session-deadline-exceeded','no-input','send-failed']);
const OP_ID = /^[A-Za-z0-9._-]{1,128}$/;
const OPENING = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const PATHS = new Set(['POST connect','POST keepalive','POST input','GET receipt','GET frame','GET stream','POST close']);
function problem(status,code,msg=code,extra) {
  return Object.assign(new Error(code),{publicFailure:{status,code,msg,...extra}});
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
  // A caller can stop between our write and receipt of the server's ID.
  // Its random attempt name can only cancel that opening, never authorize
  // input, media or a different client's already attached session.
  const cancelled = new Map();
  function isCancelled(key,attempt) {
    return !!attempt && cancelled.get(key.key_id+':'+attempt)>performance.now();
  }
  async function cancelOpening(key,attempt) {
    if (!OPENING.test(attempt)) throw problem(400,'QFR_BAD_OPENING_ID');
    const name=key.key_id+':'+attempt;
    if (!cancelled.has(name) && cancelled.size>=1024) cancelled.delete(cancelled.keys().next().value);
    cancelled.set(name,performance.now()+300000);
    const s=live.get(key.key_id);
    if (!s || (s.attached && s.attachedBy!==attempt)) return;
    s.attached=false;
    // Another pending connect can still claim this session. If it leaves,
    // the last waiter releases the host as usual.
    if ([...s.waiters].some(w=>!isCancelled(key,w.attempt))) return;
    rememberStop(s);
    await close(s);
  }
  const finalReceipts = new Map();
  function discardFinal(id) {
    const entry=finalReceipts.get(id);
    if (entry) clearTimeout(entry.expiry);
    finalReceipts.delete(id);
  }
  // One already admitted, numbered action may be waiting for its host ACK
  // when it uses the last unit. Stop media immediately. Save only the result
  // so that reading it never keeps the host slot or the Pro authority alive.
  async function finishLastReceipt(s,opId,pending) {
    if (finalReceipts.size>=256) discardFinal(finalReceipts.keys().next().value);
    const entry={keyId:s.key.key_id,opId,status:202,json:pending};
    entry.expiry=setTimeout(()=>discardFinal(s.id),60000);
    entry.expiry.unref?.();
    finalReceipts.set(s.id,entry);
    const deadline=performance.now()+2000;
    try {
      for (let ms=25;performance.now()<deadline;ms=Math.min(200,ms*2)) {
        await delay(ms,null,{signal:s.connectAbort.signal});
        current(s,true);
        const ticket=signed(s);
        if (!ticket || !s.video) break;
        const reply=await link.receipt(s,opId,ticket);
        current(s,true);
        if (reply.status===202) continue;
        if (reply.status===200 && reply.json?.opId===opId && reply.json.pending===false) {
          entry.status=200;
          entry.json=reply.json;
          return;
        }
        break;
      }
    } catch { /* lost receipts never imply execution */ }
    entry.status=502;
    entry.json={ok:false,code:'QFR_INPUT_UNKNOWN',opId,pending:false,hostReceipt:false,hostAck:false,replayed:false};
  }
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
  function check(key, command='ui.snapshot', {reserved=false,params,confirmed,permission=command}={}) {
    const a=core.admit({key,deviceId:key.device_scope,command,params,quotaReserved:reserved});
    if (!a.ok) throw problem(a.status,a.code,a.msg);
    if (command!=='ui.snapshot' || params) {
      const setting=permissionFor(key.account_id,permission,params,confirmed);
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
  function signed(s,forSnapshotNotice=false) {
    // A snapshot notice only ever closes the video lane, so it may carry a
    // ticket even when the user chose snapshot or turned video permission
    // off; opening video still requires choice + permission + Pro ticket.
    if (!forSnapshotNotice && (s.choice==='snapshot' ||
        !permissionStore.check(s.key.account_id,'screen.video').ok)) return null;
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
        current(s,s.inputs.size>0);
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
      for (const [session,entry] of finalReceipts) if (entry.keyId===id) discardFinal(session);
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
        // A reservation admits only work already charged. Revocation,
        // expiry, ownership, master permissions and stop still apply.
        current(s,s.inputs.size>0);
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
  function validate(s,reply,extra) {
    const reason=reply.json?.code || reply.json?.error;
    if (reason==='USER_DISCONNECT' || reason==='USER_TAKEOVER') {
      rememberStop(s);
      void close(s);
      throw problem(410,reason,reason,extra);
    }
    if ((reply.status===404 && reason==='session-not-found') ||
        ['session-ending','session-not-live','session-replaced'].includes(reason)) {
      void close(s);
      throw problem(409,'QFR_CONTROL_GONE','连接已结束，请重新连接原设备。',extra);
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
      initial_frame_complete:s.initialFrameComplete,conditional_snapshots:true,
      keepalive_ms:30000,...extra};
  }
  async function negotiate(s) {
    const ticket=signed(s);
    if (!ticket) {
      if (s.video) {
        // Switching to snapshot (user choice, expiry or permission off)
        // must reach the bridge, not just stop the local stream: tell
        // /fast/open channel:'snapshot' so the bridge transport itself
        // leaves the video lane. Best-effort: snapshot frames keep working
        // via frame/latest even if this notice cannot be delivered, and a
        // failed notice never blocks the downgrade.
        const notice=signed(s,true);
        // Notify BEFORE stopMedia/publish: publishing first removes this
        // session's fast-authority row, and the bridge would then refuse
        // the very snapshot notice that closes its video lane.
        if (notice && typeof link.openChannel==='function') {
          try { await link.openChannel(s,notice,'snapshot'); } catch { /* downgrade stands */ }
        }
        stopMedia(s); publish?.();
      }
      return;
    }
    if (s.video) return;
    s.video=true;
    try {
      publish?.();
      const opened=typeof link.openChannel==='function'
        ? await link.openChannel(s,ticket,'video')
        : await link.openVideo(s,ticket);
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
      connectAbort:new AbortController(),waiters:new Set(),choice:choice || 'auto',video:false,seen:new Set(),held:new Set(),inputs:new Set()};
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
    if (s.seen.size>=100000) {
      // A reusable but permanently full session leaves every subsequent
      // attempt stuck on the same ID. Retire it before asking for a reopen.
      await close(s);
      throw problem(409,'QFR_CONTROL_RECONNECT');
    }
    const ticket=s.video && s.binding.numberedInput ? signed(s) : null;
    const charge=core.reserveControlInput(s.key.key_id);
    if (!charge.ok) throw problem(charge.status,charge.code,charge.msg);
    if (charge.record.quota_remaining===0) {
      s.spent=true;
      s.stream?.abort();
    }
    s.seen.add(input.opId);
    const abort=new AbortController();
    s.inputs.add(abort);
    const cancel=()=>abort.abort();
    res.once?.('close',cancel);
    try {
      const reply=await link.input(s,input,ticket,abort.signal);
      // Only the private router's exact *pre-dispatch* errors prove that
      // the old session no longer existed. A transport timeout or an
      // interrupted host receipt may still have delivered the operation.
      const retired=(reply.status===404 && reply.json?.error==='session-not-found') ||
        (reply.status===410 && reply.json?.error==='USER_DISCONNECT') ||
        (!ticket && reply.status===409 && reply.json?.error==='session-replaced');
      if (retired) {
        charge.releaseUnsent();
        s.spent=false;
        validate(s,reply,{dispatched:false});
      }
      current(s,true);
      check(s.key,command,{...opts,reserved:true});
      const rejected=reply.status===409 && reply.json?.code==='HOST_REJECTED' &&
        reply.json.detail==='send-failed' && reply.json.uncertain===false && reply.json.hostAck===false;
      if (rejected || (reply.status===409 && UNSENT.has(reply.json?.code))) {
        charge.releaseUnsent();
        s.spent=false;
        if (reply.json.code==='OP_BUDGET' || (rejected && RETIRE_TRANSPORT.has(reply.json.reason))) {
          await close(s);
          throw problem(409,'QFR_CONTROL_RECONNECT','动作未发出，连接已释放，请重连原设备。');
        }
        if (rejected && ['input-locked','input-lock-unknown'].includes(reply.json.reason)) {
          throw problem(409,reply.json.reason==='input-locked'?'QFR_INPUT_LOCKED':'QFR_INPUT_LOCK_UNKNOWN',
            '电脑端输入处于锁定或尚未确认状态，动作未发出。');
        }
      }
      validate(s,reply);
      const {kind,code}=input;
      if (kind==='key-down') s.held.add(code);
      if (kind==='key-up') s.held.delete(code);
      if (kind==='down') s.held.add('pointer');
      if (kind==='up') s.held.delete('pointer');
      const {ok,hostReceipt,hostAck,pending,receiptStatus,transport,effectVerified}=reply.json;
      const result={ok,opId:input.opId,code:reply.json.code,hostReceipt:hostReceipt===true,
        hostAck:hostAck===true,pending:pending===true,receiptStatus,transport,effectVerified:effectVerified===true,
        replayed:false,quota_remaining:charge.record.quota_remaining};
      sendJson(res,reply.status,result);
      if (charge.record.quota_remaining===0 && ticket && pending===true && !s.held.size) {
        res.removeListener?.('close',cancel);
        await finishLastReceipt(s,input.opId,result);
      }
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
      if (s.spent && (!s.inputs.size || s.held.size)) void close(s);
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
        const attempt=body.opening_id;
        if (attempt!==undefined && (typeof attempt!=='string' || !OPENING.test(attempt))) throw problem(400,'QFR_BAD_OPENING_ID');
        if (isCancelled(key,attempt)) throw problem(409,'USER_DISCONNECT');
        const pending=connect(key,body.channel);
        const candidate=live.get(key.key_id);
        const waiter={attempt};
        candidate?.waiters.add(waiter);
        let released=false;
        const release=()=>{
          if (released || !candidate) return;
          released=true;
          candidate.waiters.delete(waiter);
          if (!candidate.waiters.size && !candidate.attached) void close(candidate);
        };
        res.once?.('close',release);
        if (res.destroyed) release();
        try {
          const data=await pending;
          if (res.destroyed) return;
          if (!candidate || live.get(key.key_id)!==candidate) throw problem(409,'QFR_CONTROL_GONE');
          if (isCancelled(key,attempt)) throw problem(409,'USER_DISCONNECT');
          if (!candidate.attached) candidate.attachedBy=attempt;
          else if (candidate.attachedBy!==attempt) candidate.attachedBy=null;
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
      if (action==='close' && typeof id==='string' && id.startsWith('opening:')) {
        await cancelOpening(key,id.slice('opening:'.length));
        return sendJson(res,200,{ok:true,cancelled:true});
      }
      const final=finalReceipts.get(id);
      if (final?.keyId===key.key_id) {
        if (action==='receipt') {
          check(key,'ui.snapshot',{reserved:true});
          if (url.searchParams.get('opId')!==final.opId) throw problem(404,'RECEIPT_UNKNOWN');
          return sendJson(res,final.status,final.json);
        }
        if (action==='close') {
          discardFinal(id);
          if (s?.id===id) { rememberStop(s); await close(s); }
          return sendJson(res,200,{ok:true,closed:true});
        }
      }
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
        check(s.key,'ui.snapshot',{params:{},permission:'screen.snapshot'});
        const values=url.searchParams.getAll('after_seq');
        const after=values.length ? Number(values[0]) : null;
        if (values.length && (values.length!==1 || !/^(0|[1-9]\d{0,15})$/.test(values[0]) ||
            !Number.isSafeInteger(after))) throw problem(400,'QFR_BAD_FRAME_CURSOR');
        // Conditional polls are the ordinary-channel fallback. A Pro
        // renewal can race the poll on either side of the private socket.
        const upgraded=()=>sendJson(res,200,{ok:true,mode:'video',unchanged:true});
        if (after!==null && s.video) return upgraded();
        const reply=await link.frame(s,after);
        current(s);
        check(s.key,'ui.snapshot',{params:{},permission:'screen.snapshot'});
        validate(s,reply);
        if (res.destroyed) return;
        if (after!==null) {
          if (s.video) return upgraded();
          // Older bridges may return the same or a historical picture.
          // A conditional poll charges only for a new complete image.
          const picture=reply.json?.frame;
          if (reply.json?.unchanged || picture?.current!==true || picture.complete!==true ||
              !Number.isSafeInteger(picture.seq) || picture.seq<=after) {
            return sendJson(res,200,{ok:true,mode:'snapshot',unchanged:true});
          }
        }
        const charge=core.reserveControlInput(s.key.key_id);
        if (!charge.ok) throw problem(charge.status,charge.code,charge.msg);
        if (charge.record.quota_remaining===0) {
          s.spent=true;
          s.stream?.abort();
          if (!s.inputs.size) void close(s);
        }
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
        const refs=req.headers['x-qfr-frame-format']==='rect-refs-v1';
        const reply=await link.stream(s,ticket,controller.signal,refs);
        validate(s,reply);
        current(s);
        if (!signed(s) || s.stream!==controller || !reply.stream) throw problem(409,'QFR_SNAPSHOT_ONLY');
        res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store','X-Accel-Buffering':'no',
          ...(refs && reply.refs ? {'X-QFR-Frame-Format':'rect-refs-v1'} : {})});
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
      const {status,code,msg,dispatched}=err.publicFailure || {status:503,code:'QFR_BRIDGE_UNAVAILABLE',msg:'视频桥暂不可用，可用普通命令和快照。'};
      return sendJson(res,status,{ok:false,code,msg,replayed:false,...(dispatched===false?{dispatched:false}:{})});
    }
  }
  // Web (browser) readonly view source for the product gateway
  // (openReadonly). The gateway has already verified the ext session, the
  // signed authority grant, device ownership and the license tier/channel;
  // this opener re-checks the account permission switches and the licensed
  // bridge binding, then pulls real bridge frames (frame/latest) and
  // composes them to the gateway RGBA contract. No input path is exposed:
  // the returned object only has next/close. No LEA key is required and no
  // LEA quota is charged -- this is the account's own web view, not an API
  // key session. Failure at any step throws; frames are never invented.
  async function openReadonly({username, leaDeviceId, channel, signal} = {}) {
    if (!link || typeof username !== 'string' || !username ||
        typeof leaDeviceId !== 'string' || !leaDeviceId) {
      throw problem(503,'QFR_BRIDGE_UNAVAILABLE','本机视频桥未配置，画面暂不可用。');
    }
    const checkPerm = () => {
      const setting = typeof permissionFor === 'function'
        ? permissionFor(username,'screen.snapshot',{},true)
        : permissionStore.check(username,'screen.snapshot');
      if (!setting.ok) {
        throw problem(setting.status || 403,
          setting.code || 'QFR_PERMISSION_OFF', setting.msg || '画面权限已关闭。');
      }
      if (!permissionStore.get(username).settings.master) {
        throw problem(403,'QFR_PERMISSION_OFF','画面总开关已关闭。');
      }
    };
    checkPerm();
    const nodeId = 'node//' + core.bareNodeId(leaDeviceId);
    const keyId = 'web:' + username;
    const binding = link.resolve(username, nodeId, keyId);
    if (!binding) {
      throw problem(503,'QFR_BRIDGE_NOT_BOUND','该设备尚无可用的视频桥绑定，画面暂不可用。');
    }
    const s = {binding, path: null};
    const opened = await link.open(binding, signal);
    const reason = opened.json?.code || opened.json?.error;
    if (opened.status !== 200 || !/^sess_[a-f0-9]{16}$/.test(opened.json?.sessionId || '')) {
      throw problem(opened.status >= 400 ? opened.status : 502,
        typeof reason === 'string' && /^[a-z0-9_-]{1,80}$/i.test(reason)
          ? reason : 'QFR_BRIDGE_REFUSED', '画面会话未能打开。');
    }
    s.path = '/session/' + opened.json.sessionId;
    const relayId = randomBytes(16).toString('hex');
    let closed = false, lastSourceSeq = null, deliverySeq = 0, latest = null;
    // Bridge grants live 5s; renew while this view is open (the LEA control
    // review timer only runs for LEA key sessions). Lease likewise.
    const renewTimer = setInterval(() => { try { link.renew?.(); } catch {} }, 2000);
    renewTimer.unref?.();
    const leaseTimer = setInterval(() => {
      link.lease?.(s)?.catch?.(() => {});
    }, 30000);
    leaseTimer.unref?.();
    async function close() {
      if (closed) return;
      closed = true;
      clearInterval(renewTimer); clearInterval(leaseTimer);
      await link.close(s).catch(() => {});
    }
    signal?.addEventListener?.('abort', () => { void close(); }, {once: true});
    async function next(pullSignal) {
      if (closed) return null;
      checkPerm();
      const still = link.resolve(username, nodeId, keyId, binding);
      if (!still || still.token !== binding.token) {
        throw problem(409,'QFR_BINDING_CHANGED','设备绑定已变化，画面已停止。');
      }
      // First frame may take a while (host keyframe); later pulls wait only
      // briefly for a newer source frame, then redeliver the current real
      // raster so a static desktop keeps the view alive. The gateway paces
      // the snapshot channel itself; video pulls return as frames arrive.
      const waitMs = latest ? (channel === 'video' ? 700 : 900) : 7000;
      const deadline = Date.now() + waitMs;
      while (true) {
        if (closed) return null;
        if (pullSignal?.aborted || signal?.aborted) {
          throw problem(503,'QFR_BRIDGE_UNAVAILABLE','画面已停止。');
        }
        let frame = null;
        try {
          const reply = await link.frame(s, lastSourceSeq ?? 0);
          const r = reply.json?.code || reply.json?.error;
          if (r === 'USER_DISCONNECT' || r === 'USER_TAKEOVER') {
            throw problem(410, r, r);
          }
          if (reply.status >= 400) {
            throw problem(reply.status,
              typeof r === 'string' && /^[a-z0-9_-]{1,80}$/i.test(r)
                ? r : 'QFR_BRIDGE_REFUSED', '画面暂不可用。');
          }
          const candidate = reply.json?.frame;
          if (candidate && candidate.current === true &&
              candidate.complete === true &&
              Number.isSafeInteger(candidate.seq) &&
              candidate.seq !== lastSourceSeq) frame = candidate;
        } catch (e) {
          if (!latest || Date.now() >= deadline) throw e;
        }
        if (frame) {
          latest = composeWebFrame(frame);
          lastSourceSeq = frame.seq;
          break;
        }
        if (Date.now() >= deadline) {
          if (latest) break;
          throw problem(503,'QFR_FRAME_UNAVAILABLE','画面暂未就绪，请稍后重试。');
        }
        try { await delay(60, null, {signal: pullSignal}); }
        catch { throw problem(503,'QFR_BRIDGE_UNAVAILABLE','画面已停止。'); }
      }
      checkPerm();
      deliverySeq += 1;
      return {relayId, generation: 1, sequence: deliverySeq,
        width: latest.width, height: latest.height, rgba: latest.rgba};
    }
    return {next, close};
  }
  return {handle,rows,changed,revoke,review,openReadonly,shutdown:async()=>{
    await Promise.all([...live.values()].map(close));
    for (const id of finalReceipts.keys()) discardFinal(id);
    link?.destroy?.();
  }};
}

module.exports={createControlSessions};
