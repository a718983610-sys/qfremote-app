'use strict';

// Isolated product directory, preflight and optional read-only native view.
// No signer, secret store, control channel, fallback or external-AI gateway.
const { createHash } = require('node:crypto');
const {newContinuity,isPage,isProof}=require('./view-continuity.cjs');
const {evaluateKeepaliveResume}=require('./web-keepalive-policy.cjs');
const { once } = require('node:events');
const { createVerifiedAccountSource } = require('./authority-boundary.cjs');
const SCHEMA = 'qfr.product-session.v1';
const DIRECTORY = '/license/api/qfcore/directory';
const SIGNIN_STATUS = '/license/api/qfcore/signin-status';
const SESSION = '/license/api/qfcore/session';
const VIEW = '/license/api/qfcore/view';
const VIEW_MIME = 'application/vnd.qfr.view-rgba.v1';
const VIEW_MAX_COUNT = 4;
const VIEW_DEADLINE_MS = 20_000;
const VIEW_REFRESH_MS = 250;
const VIEW_CLOSE_BUDGET_MS = 1200;
const VIEW_PULL_DEADLINE_MS = 8000;
// Snapshot channel pacing: one frame per interval at most. This is the
// chosen/forced channel's own semantics (定时刷新省流量), not a health or
// frame-rate gate: it never refuses a connection, and the video channel
// pulls as fast as the source yields.
const VIEW_SNAPSHOT_INTERVAL_MS = 1000;
const VIEW_MAX_WIDTH = 960;
const VIEW_MAX_HEIGHT = 540;
const MAX_BODY = 1024;
const MAX_CLOCK_DRIFT_S = 5;
const PAGE_SIZE = 32;
const MAX_IN_FLIGHT = 16;
const DEADLINE_MS = 5000;
const SOURCE_KEYS = ['coordinator', 'mapping', 'login', 'binding', 'revocation', 'license'];
const PORT_NAMES = ['clock', 'resolveVerifiedLogin', 'readBindingPage', 'readCheckpoint', 'readVerifiedGrant', 'fetchSelected'];
const validId = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(v) && v !== 'constructor';
const positive = v => Number.isSafeInteger(v) && v > 0;
const label = v => typeof v === 'string' && v.length >= 1 && v.length <= 128 && v === v.trim() &&
  !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/u.test(v);
const sameUser = (a,b) => a.account_id === b.account_id && a.login_id === b.login_id &&
  a.login_generation === b.login_generation;
const faults = Object.freeze({
  invalid: [400, 'BAD_REQUEST'], login: [401, 'UNAUTHENTICATED'], deny: [403, 'ACCESS_DENIED'],
  size: [413, 'BODY_TOO_LARGE'], unavailable: [503, 'QFCORE_UNAVAILABLE'],
  noSession: [503, 'QFCORE_SESSION_UNAVAILABLE'],
});
const fail = fault => { throw faults[fault]; };

function project(row, keys, reason='unavailable') {
  if (!row || typeof row !== 'object' || Array.isArray(row) || Reflect.ownKeys(row).length !== keys.length)
    fail(reason);
  const result = {};
  for (const k of keys) {
    const d = Object.getOwnPropertyDescriptor(row, k);
    if (!d || !Object.hasOwn(d, 'value')) fail(reason);
    result[k] = d.value;
  }
  return result;
}

function synchronous(value) {
  // Misconfigured async providers must not authorize via truthiness or leave
  // an unhandled rejection in the host extension service.
  if (value && typeof value.then === 'function') {
    Promise.resolve(value).catch(()=>{});
    return undefined;
  }
  return value;
}

function checkTransport(req, origin, host, verifyPeer) {
  const h = req.headersDistinct;
  const one = (key, value) => h[key]?.length === 1 && h[key][0] === value;
  if (!one('origin',origin) || !one('host',host) ||
      (h['sec-fetch-site'] && !one('sec-fetch-site','same-origin'))) fail('deny');
  if (h['x-forwarded-proto'] && !one('x-forwarded-proto','https')) fail('deny');
  if (req.socket.encrypted === true) return;
  // A loopback address or X-Forwarded-Proto alone is NOT proof of trusted ingress.
  if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
      !one('x-forwarded-proto','https') || !verifyPeer || synchronous(verifyPeer(req.socket, req)) !== true) fail('deny');
}

function extSessionHash(headers) {
  if (headers.authorization || headers.cookie?.length !== 1) fail('login');
  const pieces = headers.cookie[0].split(';').map(p => p.trim());
  if (pieces.some(p => /^qfr_ext_out(?:\s*=|$)/.test(p))) fail('login');
  const matches = pieces.filter(p => /^qfr_ext(?:\s*=|$)/.test(p));
  if (matches.length !== 1 || !/^qfr_ext=[0-9a-f]{64}$/.test(matches[0])) fail('login');
  return createHash('sha256').update(matches[0].slice('qfr_ext='.length)).digest('hex');
}

// No body-sourced credential, URL, grants or identities. The only body
// fields are the device selector and, on the view route, the user's channel
// choice ('video'|'snapshot'); the choice is a request, never an entitlement
// claim -- the gateway re-decides it from the verified license tier below.
// The complete small grammar also rejects duplicate property names before a
// JSON parser could discard them. Plain ASCII identifiers only.
async function readSelector(req, signal) {
  const h = req.headersDistinct;
  if (h['content-type']?.length !== 1 ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type'][0]) ||
      h['content-encoding'] || h['transfer-encoding'] || h.trailer ||
      h['content-length']?.length !== 1 || !/^[0-9]+$/.test(h['content-length'][0])) fail('invalid');
  const expected = Number(h['content-length'][0]);
  if (expected > MAX_BODY) fail('size');
  const chunks = [];
  let bytes=0;
  const stop=() => req.destroy();
  signal.addEventListener('abort',stop,{once:true});
  try {
    for await(const c of req) {
      bytes += c.length;
      if (bytes>MAX_BODY) fail('size');
      chunks.push(c);
    }
  } finally { signal.removeEventListener('abort',stop); }
  if (!req.complete || bytes!==expected) fail('invalid');
  const body=Buffer.concat(chunks).toString('utf8');
  const match = /^[ \t\r\n]*\{[ \t\r\n]*(?:"(after|deviceId)"[ \t\r\n]*:[ \t\r\n]*"([A-Za-z0-9_.-]{1,96})"(?:[ \t\r\n]*,[ \t\r\n]*"channel"[ \t\r\n]*:[ \t\r\n]*"(video|snapshot)")?|"channel"[ \t\r\n]*:[ \t\r\n]*"(video|snapshot)"[ \t\r\n]*,[ \t\r\n]*"deviceId"[ \t\r\n]*:[ \t\r\n]*"([A-Za-z0-9_.-]{1,96})")?[ \t\r\n]*\}[ \t\r\n]*$/.exec(body);
  if (!match) fail('invalid');
  const key = match[5] !== undefined ? 'deviceId' : match[1];
  const selector = match[5] ?? match[2] ?? null;
  const channel = match[3] ?? match[4] ?? null;
  if ((selector !== null && !validId(selector)) ||
      (channel !== null && req.url !== VIEW) ||
      (req.url === SIGNIN_STATUS ? key !== undefined :
          req.url === DIRECTORY ? key === 'deviceId' : key !== 'deviceId')) fail('invalid');
  return {selector, channel};
}

function card(input,id) {
  const r = project(input,['id','name','platform','online','busy','capabilities']);
  if (r.id !== id || !label(r.name) || !label(r.platform) ||
      typeof r.online !== 'boolean' || typeof r.busy !== 'boolean' ||
      !Array.isArray(r.capabilities) || !r.capabilities.includes('ViewDesktop')) fail('unavailable');
  return { id, name:r.name, platform:r.platform, online:r.online, busy:r.busy };
}

function waitFor(promise,signal) {
  if (signal.aborted) fail('unavailable');
  let stop;
  const cancelled = new Promise((_, reject) => {
    stop = () => reject(faults.unavailable);
    signal.addEventListener('abort', stop, {once:true});
  });
  return Promise.race([promise,cancelled]).finally(() => signal.removeEventListener('abort',stop));
}

function frameRecord(input, prior) {
  const frame=project(input,['relayId','generation','sequence','width','height','rgba'],'noSession');
  const {relayId,generation,sequence,width,height,rgba}=frame;
  if (typeof relayId!=='string' || !/^[0-9a-f]{32}$/.test(relayId) || /^0+$/.test(relayId) ||
      generation!==1 || !positive(sequence) || (prior && (prior.relayId!==relayId || prior.sequence>=sequence)) ||
      !positive(width) || !positive(height) || width>VIEW_MAX_WIDTH || height>VIEW_MAX_HEIGHT ||
      !Buffer.isBuffer(rgba) || rgba.length!==width*height*4) fail('noSession');
  // Only sequence and the complete sanitized pixel record cross HTTP;
  // native relay id, account, revision, and token stay inside the service.
  const bytes=Buffer.allocUnsafe(20+rgba.length);
  bytes.write('QFV1');
  bytes.writeBigUInt64BE(BigInt(sequence),4);
  bytes.writeUInt32BE(width,12);
  bytes.writeUInt32BE(height,16);
  rgba.copy(bytes,20);
  return {relayId,sequence,bytes};
}

function createProductGateway(options, readSessionByHash) {
  if (!options || typeof readSessionByHash !== 'function') return null;
  const {origin, ports, verifyHttpsPeer} = options;
  const openReadonly=typeof options.openReadonly==='function'?options.openReadonly.bind(options):null;
  if (typeof origin!=='string' || !origin.startsWith('https://') || origin.includes('*') ||
      !URL.canParse(origin) || new URL(origin).origin !== origin || !ports ||
      !PORT_NAMES.every(k=>typeof ports[k]==='function')) return null;
  const host = new URL(origin).host;
  const pins = project(options.pins,['kind',...SOURCE_KEYS]);
  if (pins.kind !== 'isolated' || !SOURCE_KEYS.every(k=>validId(pins[k]) && !/^fixture-/i.test(pins[k]))) return null;
  const p = Object.fromEntries(PORT_NAMES.map(k=>{
    const fn=ports[k].bind(ports);
    return [k,k==='fetchSelected'?fn:(...args)=>synchronous(fn(...args))];
  }));
  const upstreamClock=p.clock;
  p.clock=()=>{
    const t=upstreamClock();
    if (!positive(t) || Math.abs(t-Math.floor(Date.now()/1000))>MAX_CLOCK_DRIFT_S) fail('unavailable');
    return t;
  };
  // Explicit user-disconnect is sticky for this authenticated ext session and
  // device until a fresh login (a new cookie hash) or a new gateway process.
  // A later network/visibility keepalive header cannot undo the user's stop.
  const keepaliveStops = new Set();
  let inFlight = 0;
  const viewing=new Set(), continuation=newContinuity();

  function login(hash,now,unconfirmed='login') {
    const s = readSessionByHash(hash);
    if (!s || !label(s.user) || !positive(s.exp) || s.exp <= now*1000 || s.exp <= Date.now()) fail('login');
    const ref=Object.freeze({sessionHash:hash,subject:s.user,expiresAtMs:s.exp});
    // The ext session itself has no stable identity or login generation.
    const user=project(p.resolveVerifiedLogin(ref,now),['loginHandle','account_id','login_id','login_generation'],unconfirmed);
    if (!validId(user.account_id) || !validId(user.login_id) || !positive(user.login_generation) ||
        !user.loginHandle || typeof user.loginHandle!=='object' || Array.isArray(user.loginHandle)) fail(unconfirmed);
    return {...user,ref};
  }

  function page(user,after) {
    const result = project(p.readBindingPage(user.loginHandle,after,PAGE_SIZE),
      ['account_id','login_id','login_generation','revision','ids','hasMore']);
    if (!sameUser(result,user)) fail('deny');
    if (!positive(result.revision) || !Array.isArray(result.ids) || result.ids.length>PAGE_SIZE ||
        typeof result.hasMore!=='boolean' || (result.hasMore && result.ids.length!==PAGE_SIZE)) fail('unavailable');
    const ids = [...result.ids];
    if (ids.some((id,i)=>!validId(id) || (i>0?ids[i-1]>=id:after!==null && after>=id))) fail('unavailable');
    return {...result,ids};
  }

  function check(user,id) {
    let mapping,license,tier=null;
    const source = createVerifiedAccountSource(pins,{
      clock:p.clock,
      readCheckpoint(...args){
        const c = p.readCheckpoint(...args);
        mapping=c?.mapping_revision; license=c?.license_revision;
        return c;
      },
      // Capture the license tier from the same grant the authority boundary
      // validates (tier/quota/expiry consistency is checked there; an
      // expired Pro is projected as 'standard'). Only read after resolve
      // succeeds, so a forged tier in an invalid grant never takes effect.
      readVerifiedGrant(...args){
        const g = p.readVerifiedGrant(...args);
        tier = g?.license?.tier === 'pro' ? 'pro' : 'standard';
        return g;
      },
    });
    const result = source.resolve(id,{loginHandle:user.loginHandle,channel:'web'});
    if (!result.ok) fail(['SOURCE_UNAVAILABLE','CLOCK_UNAVAILABLE'].includes(result.code)?'unavailable':'deny');
    const a = result.verified_access;
    if(!sameUser(a,user) || a.device_id!==id || a.capabilities.length!==1 ||
        a.capabilities[0]!=='ViewDesktop') fail('deny');
    const end = Math.min(a.session_expires_at,Math.floor(user.ref.expiresAtMs/1000));
    const access = Object.freeze({...a,session_expires_at:end,capabilities:Object.freeze(['ViewDesktop'])});
    return {access,mapping,license,seq:result.revocation_ack.sequence,tier};
  }

  async function query(hash,route,selector,signal,publish,res,resume,channelChoice=null) {
    const started=p.clock();
    if (!positive(started) || !Number.isSafeInteger(started*1000)) fail('unavailable');
    const user=login(hash,started);
    const scopes=new Map();
    if(selector) scopes.set(selector,check(user,selector));
    const view = route===DIRECTORY ? page(user,selector) : null;
    const cards=[];
    for(const id of view?.ids || []) scopes.set(id,check(user,id));
    let last=started;
    const tick=()=>{
      const now=p.clock();
      if(!positive(now) || !Number.isSafeInteger(now*1000) || now<last || signal.aborted) fail('unavailable');
      last=now;
      return now;
    };
    const refreshLogin=()=>{
      const current=login(hash,tick());
      if (!sameUser(user,current) || user.ref.subject!==current.ref.subject ||
          user.ref.expiresAtMs!==current.ref.expiresAtMs) fail('login');
      return current;
    };
    const refreshScope=(current,id)=>{
      const old=scopes.get(id);
      const next=check(current,id);
      if(next.mapping!==old.mapping || next.license!==old.license ||
        next.access.binding_revision!==old.access.binding_revision || next.seq!==old.seq) fail('deny');
      const end=Math.min(old.access.session_expires_at,next.access.session_expires_at);
      if(tick()>=end) fail('deny');
      return {access:Object.freeze({...next.access,session_expires_at:end}),tier:next.tier};
    };
    if (route===VIEW) return streamView(user,selector,signal,res,refreshLogin,refreshScope,scopes.get(selector),resume,channelChoice);
    // Never dispatch a later row using an authorization cached across an await.
    // The trusted port must reauthorize on its own, honor cancellation and the
    // grant deadline, and close its scoped client before returning.
    for(const id of view?.ids || []) {
      const current=refreshLogin();
      const {access}=refreshScope(current,id);
      const row=await waitFor(p.fetchSelected(current.loginHandle,access,{signal}),signal);
      cards.push(card(row,id));
    }
    // Revalidate the entire page, not just the last returned row. No further
    // await between these checks and the HTTP write.
    const current=refreshLogin();
    if(view) {
      const again=page(current,selector);
      if (again.revision!==view.revision || again.hasMore!==view.hasMore ||
          again.ids.length!==view.ids.length || again.ids.some((id,i)=>id!==view.ids[i])) fail('deny');
    }
    let end=Math.floor(current.ref.expiresAtMs/1000);
    for(const id of scopes.keys()) end=Math.min(end,refreshScope(current,id).access.session_expires_at);
    if(tick()>=end || Date.now()>=current.ref.expiresAtMs) fail('deny');
    if(route===SESSION) fail('noSession'); // no real Rust desktop-session service yet
    publish(200,{ok:true,schema:SCHEMA,devices:cards,nextAfter:view.hasMore?view.ids.at(-1):null});
  }

  async function streamView(user,id,parent,res,refreshLogin,refreshScope,initial,resume,channelChoice=null) {
    if (!openReadonly || viewing.size>=VIEW_MAX_COUNT || viewing.has(user.account_id)) fail('noSession');
    viewing.add(user.account_id);
    const cancel=new AbortController();
    const signal=AbortSignal.any([parent,cancel.signal]);
    let stream=null, closed=false, monitor=null, previous=null, proof=null;
    const scopeOf=(current,access)=>[current.ref.sessionHash,current.account_id,current.login_id,
      current.login_generation,current.ref.expiresAtMs,id,access.binding_revision,initial.mapping,initial.license,
      initial.seq,page(current,null).revision];
    const close=async current=>{
      if (!current || closed) return;
      closed=true;
      try {
        const stop=AbortSignal.timeout(VIEW_CLOSE_BUDGET_MS);
        await waitFor(Promise.resolve(current.close()),stop);
      } catch (_) { /* the native adapter owns hard teardown */ }
    };
    // Channel decision, re-made on every (re)open from the verified tier:
    // Pro + explicit 'video' walks the video channel; explicit 'snapshot',
    // ordinary, expired-Pro (projected 'standard') and a missing choice
    // (legacy client) all walk snapshot. Nothing here refuses the view:
    // a non-Pro video request is downgraded, never blocked, and health or
    // frame rate never gates either channel.
    const effectiveChannel = channelChoice==='video' && initial.tier==='pro' ? 'video' : 'snapshot';
    const channelReason = effectiveChannel==='video' ? 'PRO_ACTIVE'
      : channelChoice==='video' ? 'NOT_PRO'
      : channelChoice==='snapshot' ? 'SNAPSHOT_CHOSEN' : 'CHANNEL_UNSPECIFIED';
    // Pace explicit snapshot choices and forced ordinary/expired
    // downgrades. A legacy client that sent no choice keeps its existing
    // cadence when Pro (it never asked for either channel); a legacy
    // ordinary account is still paced, so snapshot-only stays snapshot.
    const paceSnapshot = effectiveChannel==='snapshot' &&
      (channelChoice!==null || initial.tier!=='pro');
    const snapshotIntervalMs = Number.isSafeInteger(options.snapshotIntervalMs) &&
      options.snapshotIntervalMs>=0 && options.snapshotIntervalMs<=60000
      ? options.snapshotIntervalMs : VIEW_SNAPSHOT_INTERVAL_MS;
    const checkNow=()=>{
      if (signal.aborted) fail('noSession');
      const current=refreshLogin();
      const scoped=refreshScope(current,id);
      // Pro expiring mid-stream ends this segment; the client's automatic
      // resume re-opens with the same requested channel and lands on
      // snapshot. Snapshot viewers are never interrupted by a tier change.
      if (effectiveChannel==='video' && scoped.tier!=='pro') fail('deny');
      return {current,access:scoped.access};
    };
    try {
      const {current,access}=checkNow();
      const scope=resume?.page?scopeOf(current,access):null;
      if(resume?.proof&&!continuation.consume(resume.proof,resume.page,scope))fail('deny');
      const identity=Object.freeze({account_id:current.account_id,login_id:current.login_id,
        login_generation:current.login_generation,loginHandle:current.loginHandle});
      const config=Object.freeze({signal,mappingRevision:initial.mapping,licenseRevision:initial.license,
        revocationSequence:initial.seq,channel:effectiveChannel,
        requestedChannel:channelChoice,channelReason});
      const opened=Promise.resolve().then(()=>openReadonly(identity,access,config)).then(async candidate=>{
        if (signal.aborted) { await close(candidate); fail('noSession'); }
        return candidate;
      });
      monitor=setInterval(()=>{
        try {checkNow();} catch (_) {cancel.abort();}
      },VIEW_REFRESH_MS);
      stream=await waitFor(opened,signal);
      if (!stream || typeof stream.next!=='function'||typeof stream.close!=='function') fail('noSession');
      while (true) {
        checkNow();
        if (previous && paceSnapshot && snapshotIntervalMs>0) {
          // Snapshot pacing (see VIEW_SNAPSHOT_INTERVAL_MS): wait before
          // pulling the next frame so it is fresh when written and the
          // source is not polled at video rate. The monitor above keeps
          // re-checking authority during the wait and aborts this segment
          // on revocation/expiry exactly as while pulling.
          await waitFor(new Promise(r=>setTimeout(r,snapshotIntervalMs)),signal);
          checkNow();
        }
        const pull=AbortSignal.any([signal,AbortSignal.timeout(VIEW_PULL_DEADLINE_MS)]);
        const value=await waitFor(Promise.resolve(stream.next(pull)),pull);
        if (value===null) {
          checkNow();
          if (!previous) fail('noSession');
          break;
        }
        const item=frameRecord(value,previous);
        const latest=checkNow(); // no await between fresh authority and writing pixels
        if (scope && JSON.stringify(scopeOf(latest.current,latest.access))!==JSON.stringify(scope))fail('deny');
        if (!previous) {
          const headers={'Content-Type':VIEW_MIME,'Cache-Control':'no-store, private',
            'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','X-Accel-Buffering':'no',
            'X-QFR-Channel':effectiveChannel,'X-QFR-Channel-Reason':channelReason};
          if(scope)proof=continuation.issue(resume.page,scope,latest.access.session_expires_at*1000);
          if(resume?.proof&&!proof)fail('noSession');
          if(proof)headers['X-QFR-View-Continuity']=proof;
          res.writeHead(200,headers);
        }
        const accepted=res.write(item.bytes);
        previous={relayId:item.relayId,sequence:item.sequence};
        if (!accepted) {
          // At most one complete output frame remains buffered by this
          // handler. A stalled response never pulls another native frame.
          await waitFor(once(res,'drain',{signal:pull}),pull);
        }
      }
    } catch (err) {
      // Keep a one-use proof across an expired media segment. The next
      // open still verifies the live session, directory and exact scope.
      if(!res.destroyed && !parent.aborted) continuation.remove(proof);
      if (!res.headersSent) throw err;
      // A mid-stream denial/identity change is not a "clean end" or a
      // browser-visible device-specific error. Stop sending immediately.
      res.destroy();
    } finally {
      if(monitor)clearInterval(monitor);
      cancel.abort();
      await close(stream);
      viewing.delete(user.account_id);
    }
    if (!res.destroyed && !res.writableEnded) res.end();
  }

  async function handle(req,res) {
    const send=(status,value)=>{
      if(res.destroyed || res.writableEnded) return;
      const body=JSON.stringify(value);
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',
        'Content-Length':Buffer.byteLength(body)});
      res.end(body);
    };
    const abort=new AbortController();
    const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(req.url===VIEW?VIEW_DEADLINE_MS:DEADLINE_MS)]);
    const selectorSignal=req.url===VIEW?AbortSignal.any([signal,AbortSignal.timeout(DEADLINE_MS)]):signal;
    const gone=()=>abort.abort();
    res.once('close',gone);
    let counted=false;
    try {
      const signInCheck = req.url===SIGNIN_STATUS && options.signinStatus===true;
      if(req.method!=='POST'||(!signInCheck && req.url!==DIRECTORY && req.url!==SESSION && req.url!==VIEW)) fail('invalid');
      checkTransport(req,origin,host,verifyHttpsPeer);
      const hash=extSessionHash(req.headersDistinct);
      if(inFlight>=MAX_IN_FLIGHT) fail('unavailable');
      inFlight++;counted=true;
      const {selector,channel:channelChoice}=await readSelector(req,selectorSignal);
      if(signal.aborted) fail('unavailable');
      let resume=null;
      const ph=req.headersDistinct['x-qfr-view-page'], rh=req.headersDistinct['x-qfr-view-continuity'];
      if(ph||rh){
        if(req.url!==VIEW||ph?.length!==1||!isPage(ph[0])||(rh&&(rh.length!==1||!isProof(rh[0]))))fail('invalid');
        resume={page:ph[0],proof:rh?.[0]};
      }
      const keepalive = evaluateKeepaliveResume(req.headersDistinct, (deviceId) => {
        if (typeof options.hostConsentFor !== 'function') return null;
        try { return synchronous(options.hostConsentFor(deviceId)) || null; }
        catch (e) { return null; }
      });
      // Read-only unless hostConsentFor returns a signed consent for this
      // same device. Headers, including x-qfr-keepalive-control, are not a grant.
      const keepaliveKey = hash + '\0' + (keepalive.decision?.deviceId || '');
      if (keepalive.apply && keepalive.decision?.reason === 'user-disconnect') {
        keepaliveStops.add(keepalive.decision.deviceId ? keepaliveKey : hash + '\0*');
        if (keepaliveStops.size > 2048) keepaliveStops.delete(keepaliveStops.values().next().value);
        fail('deny');
      }
      if (keepalive.apply && (keepaliveStops.has(keepaliveKey) || keepaliveStops.has(hash + '\0*'))) fail('deny');
      if (keepalive.apply && !keepalive.allow) fail('deny');
      if (signInCheck) {
        // Confirm an already-authenticated stable subject, without creating a
        // session, returning a user identifier, or asking for any device grant.
        // The signed consumer checks its current head and durable checkpoint.
        login(hash,p.clock(),'unavailable');
        if (signal.aborted) fail('unavailable');
        send(200,{ok:true,code:'SIGNED_IN_VERIFIED'});
        return;
      }
      await query(hash,req.url,selector,signal,send,res,resume,channelChoice);
    } catch(e) {
      const [status,code]=Object.values(faults).includes(e)?e:faults.unavailable;
      send(status,{ok:false,code});
    } finally {
      if(counted) inFlight--;
      res.off('close',gone);abort.abort();
    }
  }
  return Object.freeze({handle});
}

module.exports = { createProductGateway };
