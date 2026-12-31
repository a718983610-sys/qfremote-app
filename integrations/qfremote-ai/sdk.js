'use strict';
// Dependency-free Node 18.17+ client. A lost input, batch, command, or
// charged frame is never replayed. A proven pre-dispatch retirement is
// handled separately, within the same bounded rollover wait.
const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const prefix='/api/lea/v1';

function error(code, message=code) {
  return Object.assign(new Error(message),{code});
}
function createClient({baseUrl,apiKey,accountId,deviceId,keyId,fetchImpl=fetch,
    requestTimeoutMs=10000,streamTimeoutMs=16000,resumeWaitMs=1500,tileReferences=true,onState=()=>{},onCursor=()=>{}}={}) {
  if (!baseUrl || !apiKey) throw Error('baseUrl/apiKey 必填');
  if (!Number.isSafeInteger(resumeWaitMs) || resumeWaitMs<0 || resumeWaitMs>2147483647) {
    throw error('QFR_BAD_RESUME_WAIT');
  }
  const base=new URL(baseUrl);
  if (base.username || base.password || base.search || base.hash ||
      (base.protocol!=='https:' && !(base.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(base.hostname)))) {
    throw error('QFR_BAD_ORIGIN','远程 API 只允许 HTTPS');
  }
  const root=base.origin+prefix;
  let lifetime=new AbortController(), key=apiKey, record=null, control=null, renewal=null;
  let identity=null, opening=null, openingId=null, choice='auto', wanted=false, requiredReplacement=null;
  let bound={accountId,deviceId,keyId};
  let watching=null, snapshotWait=null, previouslyConnected=false;
  let cursorSink=null;
  function cursorEvent(value){try{onCursor(value);}catch{}try{cursorSink?.(value);}catch{}}
  let resumeOnReplacement=false, retryDelay=350, renewalDue=0;
  const recoverable=new Set(['QFR_CONTROL_GONE','QFR_CONTROL_RECONNECT','session-closing','session-replaced','session-ending','session-not-live']);
  const manual=new Set(['USER_DISCONNECT','USER_TAKEOVER']);
  const lastError=(result)=>Object.assign(error(result.json?.code || 'QFR_HTTP_'+result.status,result.json?.msg),{status:result.status});
  const temporaryStatus=status=>status>=500 || status===408 || status===429;
  const temporaryError=e=>temporaryStatus(e?.status) || ['QFR_NETWORK','QFR_TIMEOUT','QFR_BRIDGE_UNAVAILABLE'].includes(e?.code);
  function exhausted() {
    resumeOnReplacement ||= wanted;
    wanted=false;
    clearTimeout(renewal);
    renewalDue=0;
    if (record) record={...record,status:'quota_exhausted',quota_remaining:0};
    event('key-required','QFR_QUOTA_EXHAUSTED');
  }
  function event(state,code,retryInMs) {
    try { onState({state,code,...(retryInMs==null?{}:{retryInMs}),deviceId:bound.deviceId,keyId:bound.keyId,channel:control?.channel}); } catch {}
  }
  function active(signal) {
    if (signal.aborted || signal!==lifetime.signal) throw error('QFR_CLIENT_CLOSED','连接已关闭');
  }
  function stop(state='closed',code) {
    cursorEvent({reset:true,visible:false,hostPositionKnown:false,position:null});
    if (state==='key-required') resumeOnReplacement ||= wanted;
    else if (state!=='replacing' && state!=='identity-mismatch') resumeOnReplacement=false;
    wanted=false;
    clearTimeout(renewal);
    renewalDue=0;
    retryDelay=350;
    lifetime.abort();
    watching=null;
    previouslyConnected=false;
    control=null;
    record=null;
    identity=null;
    opening=null;
    openingId=null;
    event(state,code);
  }
  async function call(path,{body,idem,async=false,stream=false,requestRefs=false,streamSignal,controlId,signal=lifetime.signal,secret=key,
      timeout=requestTimeoutMs,detached=false}={}) {
    if (!detached) active(signal);
    const headers={Authorization:'Bearer '+secret,'X-QFR-Nonce':randomUUID(),
      'X-QFR-Timestamp':String(Math.floor(Date.now()/1000)),'X-QFR-Request-Id':randomUUID()};
    if (body) headers['Content-Type']='application/json';
    if (async) headers.Prefer='respond-async';
    if (idem) headers['Idempotency-Key']=idem;
    if (controlId) headers['X-QFR-Control-Id']=controlId;
    if (stream && requestRefs) headers['X-QFR-Frame-Format']='rect-refs-v1';
    const deadline=new AbortController();
    const timer=setTimeout(()=>deadline.abort(),timeout);
    const requestSignal=AbortSignal.any([streamSignal || signal,deadline.signal]);
    try {
      const response=await fetchImpl(root+path,{method:body?'POST':'GET',headers,
        redirect:'error',cache:'no-store',body:body?JSON.stringify(body):undefined,signal:requestSignal});
      if (!detached) active(signal);
      if (stream && response.status===200) return response;
      const json=await response.json().catch(()=>null);
      if (!detached) active(signal);
      if (!detached && manual.has(json?.code) && controlId && controlId===control?.control_id) {
        stop('stopped',json.code);
      } else if (!detached && ['QFR_API_KEY_EXPIRED','QFR_API_KEY_REVOKED','QFR_GRANT_REVOKED','QFR_BINDING_CHANGED'].includes(json?.code)) {
        stop('key-required',json.code);
      } else if (!detached && (json?.code==='QFR_QUOTA_EXHAUSTED' || json?.quota_remaining===0)) {
        exhausted();
      }
      return {status:response.status,json};
    } catch (e) {
      if (signal.aborted) throw error('QFR_CLIENT_CLOSED','连接已关闭');
      const write=body && !['/control/connect','/control/keepalive','/control/close'].includes(path);
      const reason=write?'QFR_OUTCOME_UNKNOWN':deadline.signal.aborted?'QFR_TIMEOUT':'QFR_NETWORK';
      throw Object.assign(error(reason,write?'操作结果不明，请查询结果，不要自动重发。':'暂时无法连接到 API 服务。'),
        {requestId:headers['X-QFR-Request-Id'],idempotencyKey:idem,opId:body?.opId});
    } finally {clearTimeout(timer);}
  }
  async function verify(signal=lifetime.signal) {
    const response=await call('/me',{signal});
    if (response.status!==200) return response;
    active(signal);
    const r=response.json?.record;
    if (!r?.account_id || !r.key_id || !r.device_scope ||
        (bound.keyId && r.key_id!==bound.keyId) || (bound.accountId && r.account_id!==bound.accountId) ||
        (bound.deviceId && r.device_scope!==bound.deviceId) ||
        (requiredReplacement && r.replaces_key_id!==requiredReplacement)) {
      stop('identity-mismatch','QFR_IDENTITY_MISMATCH');
      throw error('QFR_IDENTITY_MISMATCH','账号、设备或换钥记录与说明书不符。');
    }
    bound={keyId:r.key_id,deviceId:r.device_scope,accountId:r.account_id};
    record=r;
    requiredReplacement=null;
    if (r.status==='quota_exhausted') {
      exhausted();
    } else event('verified');
    return response;
  }
  function connect() {
    if (lifetime.signal.aborted) lifetime=new AbortController();
    if (!identity) {
      const pending=verify().finally(()=>{if(identity===pending) identity=null;});
      identity=pending;
    }
    return identity;
  }
  async function ready(signal,allowExhausted=false) {
    active(signal);
    if (!record) {
      const r=await connect();
      if (r.status!==200) throw lastError(r);
    }
    active(signal);
    if (!allowExhausted && record.status!=='active') throw error('QFR_QUOTA_EXHAUSTED','请更换新密钥和新说明书。');
  }
  async function replaceKey(nextKey,{keyId:nextId}={}) {
    if (!nextKey || !(requiredReplacement || bound.keyId) || !bound.deviceId || !bound.accountId) {
      throw error('QFR_IDENTITY_REQUIRED','请先校验旧说明书的账号、设备和密钥编号。');
    }
    // An unsuccessful replacement did not supersede the verified
    // predecessor. A corrected secret must still prove the same rotation.
    const previous=requiredReplacement || bound.keyId;
    const reopen=resumeOnReplacement || wanted;
    resumeOnReplacement=reopen;
    stop('replacing');
    key=nextKey;
    requiredReplacement=previous;
    bound={...bound,keyId:nextId};
    const pending=connect();
    const signal=lifetime.signal;
    const result=await pending;
    if (result.status===200) active(signal);
    if (result.status===200 && reopen && record?.status==='active') result.control=await openControl({channel:choice});
    return result;
  }
  async function execute(command,params={},options={}) {
    const signal=lifetime.signal;
    await ready(signal);
    return call('/execute',{signal,async:options.async!==false,idem:options.idempotencyKey||randomUUID(),
      body:{device_id:bound.deviceId,command,params,confirmed:options.confirmed===true,timeout_ms:options.timeoutMs}});
  }
  async function batch(steps,{idempotencyKey=randomUUID(),confirmed=false}={}) {
    const signal=lifetime.signal;
    await ready(signal);
    return call('/batches',{signal,idem:idempotencyKey,body:{device_id:bound.deviceId,steps,confirmed}});
  }
  function job(jobId,options) {
    return call('/jobs/'+encodeURIComponent(jobId),options);
  }
  async function waitForJob(jobId,{timeoutMs=30000}={}) {
    const signal=lifetime.signal, until=Date.now()+timeoutMs;
    for(let pause=60;Date.now()<until;pause=Math.min(1000,pause*2)) {
      try {
        const r=await job(jobId,{signal,timeout:Math.min(requestTimeoutMs,until-Date.now())});
        if (r.status<500 && (r.status!==200 || !['RUNNING','PENDING'].includes(r.json?.job?.status))) return r;
      } catch(e) {
        if (!['QFR_TIMEOUT','QFR_NETWORK'].includes(e.code)) throw e;
      }
      await delay(Math.max(0,Math.min(pause,until-Date.now())),null,{signal});
    }
    throw error('QFR_JOB_TIMEOUT','任务仍待确认，请用原 job_id 查询。');
  }
  function schedule(signal,ms) {
    if (!wanted || signal.aborted || signal!==lifetime.signal) return;
    clearTimeout(renewal);
    renewalDue=performance.now()+ms;
    renewal=setTimeout(async()=>{
      renewalDue=0;
      try {
        if (control) await keepalive();
        else await openControl({channel:choice});
      } catch (e) {
        if (signal.aborted || !wanted || !control) return;
        if (temporaryError(e)) retry(signal,e.code);
        else stop('stopped',e.code);
      }
    },ms);
    renewal.unref?.();
  }
  function retry(signal,code) {
    if (signal.aborted || signal!==lifetime.signal || !wanted) return;
    // A busy caller may report many lost replies in a row. Do not keep
    // postponing the first lease probe behind every subsequent failure.
    if (renewalDue && renewalDue<=performance.now()+retryDelay) return;
    event('reconnecting',code);
    schedule(signal,retryDelay);
    retryDelay=Math.min(8000,retryDelay*2);
  }
  function acceptControl(result,signal) {
    active(signal);
    const data=result.json;
    if (result.status===200) {
      if (data?.ok!==true || typeof data.control_id!=='string' || !data.control_id ||
          data.device_id!==bound.deviceId || data.key_id!==bound.keyId || !['snapshot','video'].includes(data.channel)) {
        stop('identity-mismatch','QFR_CONTROL_IDENTITY_MISMATCH');
        throw error('QFR_CONTROL_IDENTITY_MISMATCH','控制会话缺少有效编号或与原账号设备不符。');
      }
      if (!wanted || record?.status!=='active') return result;
      resumeOnReplacement=false;
      retryDelay=350;
      previouslyConnected=true;
      control={...data};
      if (control.channel==='video') snapshotWait?.abort();
      openingId=null;
      schedule(signal,Math.min(30000,Math.max(1000,Math.floor((data.lease_ms ?? 120000)/3))));
      event('connected');
    } else if (temporaryStatus(result.status) || recoverable.has(data?.code)) {
      if (recoverable.has(data?.code)) control=null;
      retry(signal,data?.code);
    } else if (wanted) {
      stop('stopped',data?.code);
    }
    return result;
  }
  async function openControl({channel='auto'}={}) {
    const signal=lifetime.signal;
    active(signal);
    if (opening) return opening;
    if (record?.status==='quota_exhausted') throw error('QFR_QUOTA_EXHAUSTED','请更换新密钥和新说明书。');
    choice=channel;
    wanted=true;
    // Coalesce verification as well as the open. A dropped first /me is
    // recoverable, even when there is no control ID or renewal timer yet.
    const pending=(async()=>{
      await ready(signal);
      active(signal);
      // Keep the same cancellation handle through lost replies and retries.
      openingId ||= randomUUID();
      const result=await call('/control/connect',{body:{device_id:bound.deviceId,channel,opening_id:openingId},signal,timeout:17000});
      if (signal.aborted) return result;
      return acceptControl(result,signal);
    })().catch(e=>{
      if (!signal.aborted && wanted) {
        if (temporaryError(e)) retry(signal,e.code);
        else stop('stopped',e.code);
      }
      throw e;
    }).finally(()=>{if(opening===pending) opening=null;});
    opening=pending;
    return pending;
  }
  function onControl(path,options={}) {
    if (!control) throw error('QFR_NO_CONTROL','请先连接原设备。');
    return call('/control/'+path,{...options,controlId:control.control_id});
  }
  async function keepalive() {
    const signal=lifetime.signal;
    const old=control;
    const response=await onControl('keepalive',{body:{},signal});
    if (signal.aborted || control!==old) return response;
    return acceptControl(response,signal);
  }
  // A dead lease may have been observed by the stream or the heartbeat
  // while the replacement ID is still in flight. Join that one open before
  // dispatch. There is no queue of operations to replay after the deadline.
  async function waitForResume(signal, remaining=resumeWaitMs) {
    const done=new AbortController();
    const pending=()=>Object.assign(error('QFR_RESUME_PENDING','原设备仍在恢复，本次操作未发出。'),{dispatched:false});
    const deadline=delay(remaining,null,{signal:AbortSignal.any([signal,done.signal])})
      .then(()=>{throw pending();},()=>active(signal));
    try {
      await Promise.race([opening || openControl({channel:choice}),deadline]);
      active(signal);
      if (!control || !wanted) throw pending();
    } finally {done.abort();}
  }
  async function controlOperation(path,options) {
    const signal=lifetime.signal;
    if (record?.status==='quota_exhausted') throw error('QFR_QUOTA_EXHAUSTED','请更换新密钥和新说明书。');
    if (!control && wanted && previouslyConnected && resumeWaitMs>0) {
      await waitForResume(signal);
      active(signal);
    }
    const id=control?.control_id;
    const current=()=>id && !signal.aborted && signal===lifetime.signal && wanted && control?.control_id===id;
    try {
      const result=await onControl(path,options);
      if (current()) {
        if (recoverable.has(result.json?.code)) {
          control=null;
          retry(signal,result.json.code);
        } else if (temporaryStatus(result.status)) {
          // Probe the existing lease. Only a proven dead session can be
          // replaced. Neither a charged frame nor a write is ever repeated.
          retry(signal,result.json?.code);
        }
      }
      return result;
    } catch (e) {
      if (current() && (temporaryError(e) || e.code==='QFR_OUTCOME_UNKNOWN')) retry(signal,e.code);
      throw e;
    }
  }
  async function input(action,{awaitReceipt=false,confirmed=false}={}) {
    const opId=action.opId || randomUUID();
    const body={...action,opId,awaitReceipt,confirmed};
    const signal=lifetime.signal, previous=control?.control_id;
    const until=performance.now()+resumeWaitMs;
    let result=await controlOperation('input',{body});
    // Only the private bridge's definite pre-dispatch refusal permits
    // a first delivery to the replacement ID. Never repeat an accepted
    // or ambiguous write, or queue it across a manual stop or key change.
    if (previous && result.status===409 && ['QFR_CONTROL_GONE','QFR_CONTROL_RECONNECT'].includes(result.json?.code) &&
        result.json.dispatched===false && wanted && previouslyConnected && performance.now()<until) {
      active(signal);
      if (!control) await waitForResume(signal,Math.max(1,Math.ceil(until-performance.now())));
      active(signal);
      if (wanted && control && control.control_id!==previous && performance.now()<until) {
        result=await controlOperation('input',{body});
      }
    }
    return {opId,...result};
  }
  async function* frames({signal:external,snapshotIntervalMs=0}={}) {
    if (!Number.isSafeInteger(snapshotIntervalMs) || snapshotIntervalMs<0 || snapshotIntervalMs>2147483647) {
      throw error('QFR_BAD_SNAPSHOT_INTERVAL');
    }
    if (watching) throw error('QFR_STREAM_ACTIVE','此客户端已有画面订阅。');
    const owner=watching=Symbol();
    try {
      yield* readFrames(external,snapshotIntervalMs);
    } finally {
      if (watching===owner) watching=null;
    }
  }
  async function* chunks(response,controller) {
    const reader=response.body.getReader();
    try {
      for (;;) {
        // The bridge sends an idle heartbeat every five seconds. Run the
        // deadline only while awaiting network input, never during yield.
        const timer=setTimeout(()=>controller.abort(),Math.max(100,streamTimeoutMs));
        let item;
        try { item=await reader.read(); } finally { clearTimeout(timer); }
        if (item.done) return;
        yield item.value;
      }
    } finally { reader.releaseLock(); }
  }
  function frameDecoder(references) {
    // The baseline is private to this response. Callers can annotate their
    // own frame without corrupting future pictures. JPEG strings are shared.
    let previous=null, lastSeq=0;
    return item=>{
      const f=item.frame;
      if (!Number.isSafeInteger(f?.seq) || f.seq<=lastSeq) throw error('QFR_STREAM_RESYNC');
      lastSeq=f.seq;
      const dependent=Object.hasOwn(item,'baseSeq');
      if (!references && !dependent && !f?.rects?.some?.(Number.isInteger)) return f;
      if (!references || !Number.isSafeInteger(f?.seq) || !Array.isArray(f.rects) ||
          f.rects.length===0 || f.rects.length>512 || (dependent && (!previous ||
          item.baseSeq!==previous.seq || previous.width!==f.width || previous.height!==f.height))) {
        throw error('QFR_STREAM_RESYNC');
      }
      const used=new Set();
      const rects=f.rects.map(r=>{
        if (Number.isInteger(r)) {
          if (!dependent || r<0 || r>=previous.rects.length || used.has(r)) throw error('QFR_STREAM_RESYNC');
          used.add(r);
          return previous.rects[r];
        }
        if (!r || typeof r.jpegBase64!=='string') throw error('QFR_STREAM_RESYNC');
        return r;
      });
      previous={seq:f.seq,width:f.width,height:f.height,rects};
      return {...f,rects:rects.map(r=>({...r}))};
    };
  }
  async function* readFrames(external,snapshotIntervalMs) {
    const signal=external?AbortSignal.any([external,lifetime.signal]):lifetime.signal;
    let retry=150, requestRefs=tileReferences===true;
    let after=0, cursorId;
    let nextResubscribe=0,nextRollover=0,grantRetries=0;
    while (wanted && !signal.aborted) {
      let streamController,delivered=false,retired=false,awaitingGrant=false;
      try {
        if (!control) {
          const opened=await openControl({channel:choice});
          if (opened.status!==200) {
            if (temporaryStatus(opened.status) || recoverable.has(opened.json?.code)) throw error('QFR_NETWORK');
            throw lastError(opened);
          }
        }
        if (!wanted || signal.aborted || !control) return;
        if (control.channel!=='video') {
          // A snapshot consumes quota. Poll only when explicitly requested,
          // and only if this server understands no-charge conditional reads.
          if (!snapshotIntervalMs) return;
          if (control.conditional_snapshots!==true) throw error('QFR_CONDITIONAL_UNAVAILABLE');
          const id=control.control_id;
          if (cursorId!==id) { after=0; cursorId=id; }
          let result;
          try {
            result=await controlOperation('frame?after_seq='+after,{streamSignal:signal});
          } catch (e) {
            if (temporaryError(e)) throw error('QFR_SNAPSHOT_UNKNOWN','快照结果不明，已暂停轮询，请核对剩余额度。');
            throw e;
          }
          if (signal.aborted) return;
          if (recoverable.has(result.json?.code)) throw error('QFR_NETWORK');
          if (result.status!==200) {
            if (temporaryStatus(result.status)) throw error('QFR_SNAPSHOT_UNKNOWN');
            throw lastError(result);
          }
          if (control?.control_id!==id) continue;
          if (result.json?.mode==='video' && control.channel!=='video') {
            await keepalive();
          }
          if (result.json?.unchanged!==true) {
            const f=result.json?.frame;
            if (f?.current!==true || f.complete!==true || !Number.isSafeInteger(f.seq) ||
                f.seq<=after) throw error('QFR_SNAPSHOT_UNKNOWN');
            after=f.seq;
            yield f;
          }
          retry=150;
          if (!wanted || signal.aborted) return;
          if (control?.channel==='snapshot') {
            const wake=snapshotWait=new AbortController();
            const waitSignal=AbortSignal.any([signal,wake.signal]);
            try { await delay(snapshotIntervalMs,null,{signal:waitSignal}).catch(()=>{}); }
            finally { if (snapshotWait===wake) snapshotWait=null; }
          }
          continue;
        }
        const streamId=control.control_id;
        streamController=new AbortController();
        const response=await onControl('stream',{stream:true,requestRefs,signal:lifetime.signal,streamSignal:AbortSignal.any([signal,streamController.signal])});
        if (control?.control_id!==streamId) continue;
        if (response.status!==200) {
          if (recoverable.has(response.json?.code)) {
            control=null;
            retired=true;
          } else if (response.status===503 && response.json?.code==='ENTITLEMENT_UNAVAILABLE') {
            awaitingGrant=true;
          }
          else if (response.json?.code==='QFR_SNAPSHOT_ONLY') {
            await keepalive();
            if (control?.channel!=='video') {
              if (snapshotIntervalMs) continue;
              return;
            }
          } else if (!temporaryStatus(response.status)) throw lastError(response);
          throw error('QFR_NETWORK');
        }
        const decodeFrame=frameDecoder(requestRefs && response.headers?.get?.('x-qfr-frame-format')==='rect-refs-v1');
        let lastCursorSeq=0;
        cursorEvent({reset:true,visible:false,hostPositionKnown:false,position:null});
        const decoder=new TextDecoder();
        let text='';
        streamData: for await (const chunk of chunks(response,streamController)) {
          if (control?.control_id!==streamId) break;
          if (signal.aborted || !wanted) return;
          text+=decoder.decode(chunk,{stream:true});
          if (text.length>32*1024*1024) throw error('QFR_FRAME_TOO_LARGE');
          let index;
          while ((index=text.indexOf('\n'))>=0) {
            if (signal.aborted || !wanted) return;
            if (control?.control_id!==streamId) break streamData;
            const line=text.slice(0,index);
            text=text.slice(index+1);
            if (!line) continue;
            const item=JSON.parse(line);
            if (item.type==='cursor') {
              const c=item.cursor;
              if (Number.isSafeInteger(c?.seq)&&c.seq>lastCursorSeq&&typeof c.shape==='string'&&
                  ['default','progress','crosshair','pointer','help','text','no-drop','move','nesw-resize','ns-resize',
                   'nwse-resize','w-resize','alias','wait','none','not-allowed','col-resize','row-resize','copy','zoom-in','zoom-out'].includes(c.shape)) {
                lastCursorSeq=c.seq;
                cursorEvent({...c,visible:c.shape!=='none',hostPositionKnown:false,position:null});
              }
              continue;
            }
            if (item.type==='end') {
              if (manual.has(item.code)) {
                stop('stopped',item.code);
                return;
              }
              // Do not wait for the TCP FIN after a terminal stream line.
              throw error('QFR_NETWORK');
            }
            if (item.type==='frame') {
              const frame=decodeFrame(item);
              if (frame?.current===true && frame.complete===true) {
                delivered=true;
                retry=150;
                grantRetries=0;
                yield frame;
              }
            }
          }
        }
      } catch (e) {
        if (signal.aborted || !wanted) return;
        if (e.code==='QFR_STREAM_RESYNC') requestRefs=false;
        else if (typeof e.code==='string' && e.code.startsWith('QFR_') && !temporaryError(e)) throw e;
      } finally { streamController?.abort(); }
      if (!wanted || signal.aborted) return;
      // An established socket may be replaced immediately. If its first
      // GET finds a retired session, join the new open without a second
      // delay. Limit both shortcuts independently when sockets flap.
      // No operation, paid snapshot or input is replayed on this path.
      const now=performance.now();
      let wait=retry;
      if (delivered && now>=nextResubscribe) {
        wait=0;
        nextResubscribe=now+1000;
      } else if (retired && now>=nextRollover) {
        wait=0;
        nextRollover=now+1000;
      } else if (awaitingGrant && grantRetries++<8) {
        // Signed status is published every 250ms. During a brief stall,
        // seek the next issue, then back off normally if it stays absent.
        wait=250;
        retry=500;
      } else {
        retry=Math.min(5000,retry*2);
      }
      event('reconnecting',undefined,wait);
      if (wait) await delay(wait,null,{signal}).catch(()=>{});
    }
  }
  async function paint(renderer,{signal,snapshotIntervalMs=0}={}) {
    if(cursorSink||!renderer||typeof renderer.submit!=='function')throw error('QFR_RENDERER_UNAVAILABLE');
    const controller=new AbortController();let failure=null,lastPaint=Promise.resolve();
    cursorSink=c=>{if(c.reset)renderer.reset?.();renderer.cursor?.(c);};
    try{
      for await(const frame of frames({signal:signal?AbortSignal.any([signal,controller.signal]):controller.signal,snapshotIntervalMs})){
        if(failure)throw failure;
        // Continue resolving references while the decoder works; only the
        // renderer's one newest complete recipe is retained. Never drop raw
        // dependent wire records before the SDK has expanded them.
        lastPaint=Promise.resolve(renderer.submit(frame)).catch(e=>{failure=e;controller.abort();});
      }
      await lastPaint;if(failure)throw failure;
    }finally{cursorSink=null;renderer.dispose?.();}
  }
  async function close() {
    const id=control?.control_id || (openingId && 'opening:'+openingId);
    const secret=key;
    stop();
    if (!id) return {status:200,json:{ok:true,closed:true}};
    return call('/control/close',{secret,body:{},controlId:id,detached:true,timeout:3500,signal:new AbortController().signal});
  }
  return {
    connect,replaceKey,execute,batch,job,waitForJob,openControl,keepalive,input,frames,paint,close,
    frame:()=>controlOperation('frame'),
    receipt:opId=>onControl('receipt?opId='+encodeURIComponent(opId)),
    cancelJob:jobId=>call('/jobs/'+encodeURIComponent(jobId)+'/cancel',{body:{}}),
    async devicePresence() {
      const signal=lifetime.signal;
      await ready(signal);
      return call('/devices/'+encodeURIComponent(bound.deviceId)+'/status',{signal});
    },
    // Legacy calls require an authenticated console transport.
    listKeys:()=>call('/keys'),
    revokeKey:id=>call('/keys/'+encodeURIComponent(id)+'/revoke',{body:{}}),
  };
}
module.exports={createClient};
