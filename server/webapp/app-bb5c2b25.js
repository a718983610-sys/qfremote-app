/* app.js — W-05 机械拆分后：应用壳（2026-11-15，全进 3.0）
 * 视图（Views.*）、会话融合（iframe 外壳＋阶段机）、聊天/论坛/订单等业务页与启动 boot。
 * 历史兼容视图与 QFCore 只读目录分离；历史测试快照不代表当前传输。
 * 加载顺序第 4 位（最后）。 */
'use strict';

// Identify the Web asset already loaded by this page, not an installed client or a release claim.
const WEB_CLIENT_ASSET_ID = (() => {
  const src = document.currentScript?.src;
  if (!src) return null;
  try {
    const filename = new URL(src).pathname.split('/').pop();
    return /^app-([a-f0-9]{8})\.js$/.exec(filename)?.[1] || null;
  } catch (_) { return null; }
})();

// This candidate has one transport. HTML attributes, URLs and persisted
// preferences cannot re-enable the retired console engine.
function renderPendingCoreGateway(view) {
  const title = document.createElement('h1');
  title.className = 'pt';
  const status = document.createElement('p');
  status.className = 'psub';
  status.setAttribute('role', 'status');
  const go = document.createElement('button');
  const en = /^en(?:-|$)/i.test(document.documentElement.lang || '');
  if (en) {
    title.textContent = 'This session link is no longer supported';
    status.textContent = 'Open My devices and select an authorized device. No connection was made.';
  } else {
    title.textContent = '这个会话链接已停用';
    status.textContent = '请打开设备目录，重新选择已授权的设备。当前未建立连接。';
  }
  go.type = 'button';
  go.className = 'btn mt-10';
  go.textContent = en ? 'Open My devices' : '打开我的设备';
  go.addEventListener('click', () => navigate('devices'));
  view.replaceChildren(title, status, go);
}

const QF_PRODUCT_DIRECTORY_PATH = '/license/api/qfcore/directory';
const QF_PRODUCT_SIGNIN_STATUS_PATH = '/license/api/qfcore/signin-status';
const QF_PRODUCT_PREFLIGHT_PATH = '/license/api/qfcore/session';
const QF_VIEW_PATH = '/license/api/qfcore/view';
const QF_VIEW_ON = document.documentElement.getAttribute('data-qfr-readonly-view') === 'view-v1';
const QF_INDEPENDENT_SIGNIN_UNWIRED = document.documentElement.getAttribute('data-qfr-login-authority') === 'external-unwired';
const QF_VIEW_TYPE = 'application/vnd.qfr.view-rgba.v1';
const QF_VIEW_MAX = 960*540*4;

const QF_PRODUCT_SCHEMA = 'qfr.product-session.v1';
const QF_PRODUCT_PAGE_SIZE = 32;
const QF_PRODUCT_MAX_REPLY = 65536;
let releaseProductDirectory = null;

function closeProductDirectory() {
  const close = releaseProductDirectory;
  releaseProductDirectory = null;
  if (close) close();
}
function qfProductKeys(o, keys) {
  return !!o && typeof o === 'object' && !Array.isArray(o) &&
    Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
}
function qfProductId(v) {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(v) && v !== 'constructor';
}
function qfProductLabel(v) {
  return typeof v === 'string' && v.length >= 1 && v.length <= 128 && v === v.trim() &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/u.test(v);
}
function qfParseProductPage(data, after) {
  if (!qfProductKeys(data, ['ok', 'schema', 'devices', 'nextAfter']) || data.ok !== true ||
      data.schema !== QF_PRODUCT_SCHEMA || !Array.isArray(data.devices) ||
      data.devices.length > QF_PRODUCT_PAGE_SIZE || (after !== null && !qfProductId(after))) return null;
  let previous = after;
  const devices = [];
  for (const d of data.devices) {
    if (!qfProductKeys(d, ['id', 'name', 'platform', 'online', 'busy']) || !qfProductId(d.id) ||
        (previous !== null && previous >= d.id) || !qfProductLabel(d.name) || !qfProductLabel(d.platform) ||
        typeof d.online !== 'boolean' || typeof d.busy !== 'boolean') return null;
    devices.push({ id: d.id, name: d.name, platform: d.platform, online: d.online, busy: d.busy });
    previous = d.id;
  }
  if (data.nextAfter !== null && (devices.length !== QF_PRODUCT_PAGE_SIZE || data.nextAfter !== previous)) return null;
  return { ok: true, schema: QF_PRODUCT_SCHEMA, devices, nextAfter: data.nextAfter };
}

async function qfReadProductReply(response, signal) {
  const type = response.headers.get('content-type') || '';
  const cache = response.headers.get('cache-control') || '';
  const size = response.headers.get('content-length');
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type) ||
      !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(cache) ||
      (size !== null && (!/^\d+$/.test(size) || Number(size) > QF_PRODUCT_MAX_REPLY)) ||
      !response.body || typeof response.body.getReader !== 'function') {
    if (response.body?.cancel) await response.body.cancel().catch(() => {});
    return null;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, text = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) return signal.aborted ? null : JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > QF_PRODUCT_MAX_REPLY) return null;
      text += decoder.decode(value, { stream: true });
    }
    return null;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function qfPostProduct(kind, selector, signal) {
  const unavailable = { kind: 'unavailable' };
  const path = kind === 'directory' ? QF_PRODUCT_DIRECTORY_PATH : kind === 'session' ? QF_PRODUCT_PREFLIGHT_PATH :
    kind === 'signin-status' ? QF_PRODUCT_SIGNIN_STATUS_PATH : null;
  if (!path || signal.aborted || location.protocol !== 'https:' ||
      (selector !== null && !qfProductId(selector)) || (kind === 'session' && selector === null) ||
      (kind === 'signin-status' && selector !== null)) return unavailable;
  try {
    const url = new URL(path, location.origin);
    if (url.protocol !== 'https:' || url.origin !== location.origin) return unavailable;
    const request = kind === 'session' ? { deviceId: selector } : selector === null ? {} : { after: selector };
    const response = await fetch(url.href, {
      method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(request), signal,
    });
    if (signal.aborted || response.redirected || response.url !== url.href ||
        ![200, 401, 403, 503].includes(response.status)) {
      if (response.body?.cancel) await response.body.cancel().catch(() => {});
      return unavailable;
    }
    const payload = await qfReadProductReply(response, signal);
    if (signal.aborted) return unavailable;
    if (kind === 'directory' && response.status === 200) {
      const page = qfParseProductPage(payload, selector);
      return page ? { kind: 'page', page } : unavailable;
    }
    if (!qfProductKeys(payload, ['ok', 'code'])) return unavailable;
    if (kind === 'signin-status' && response.status === 200 && payload.ok === true &&
        payload.code === 'SIGNED_IN_VERIFIED') return { kind: 'verified-status-only' };
    if (payload.ok !== false) return unavailable;
    if (response.status === 401 && payload.code === 'UNAUTHENTICATED') return { kind: 'unauthenticated' };
    if (response.status === 403 && payload.code === 'ACCESS_DENIED') return { kind: 'denied' };
    // This endpoint is a read-only preflight. No response can create a session or enable a capability.
    if (kind === 'session' && response.status === 503 && payload.code === 'QFCORE_SESSION_UNAVAILABLE') {
      return { kind: 'session-unready' };
    }
    return unavailable;
  } catch {
    return unavailable;
  }
}

// A single authorized, read-only HTTPS view. No saved frames, access
// tokens, redirect, control commands, recovery or legacy engine fallback.
async function qfReadNativeView(id, signal, paint, pageKey, requestedProof, channel) {
  if (location.protocol!=='https:'||!qfProductId(id)||signal.aborted)return 'unavailable';
  const url=new URL(QF_VIEW_PATH,location.origin);
  const headers={'Content-Type':'application/json',Accept:QF_VIEW_TYPE};
  if(pageKey)headers['X-QFR-View-Page']=pageKey;
  if(requestedProof)headers['X-QFR-View-Continuity']=requestedProof;
  /* 通道下传（接线点3服务端接线）：用户选择的 channel 随开会话请求发给
     服务端，服务端按已验证权益复核后决定实际通道（Pro+video 走视频流，
     普通/过期/选快照走快照，降级不阻断），并以 X-QFR-Channel 回报实际
     通道。channel 只是选择、不是权益声明。 */
  const chosenChannel=channel==='video'?'video':'snapshot';
  const res=await fetch(url.href,{method:'POST',credentials:'same-origin',mode:'same-origin',
    redirect:'error',cache:'no-store',headers,
    body:JSON.stringify({deviceId:id,channel:chosenChannel}),signal});
  const type=res.headers.get('content-type'),cache=res.headers.get('cache-control')||'';
  if (!signal.aborted && !res.redirected && res.url===url.href && [403,503].includes(res.status)) {
    const err=await qfReadProductReply(res,signal);
    if (signal.aborted || !qfProductKeys(err,['ok','code']) || err.ok!==false) return 'unavailable';
    if (res.status===403 && err.code==='ACCESS_DENIED') return 'access-denied';
    if (res.status===503 && err.code==='QFCORE_SESSION_UNAVAILABLE') return 'service-unready';
    return 'unavailable';
  }
  if(signal.aborted||res.redirected||res.url!==url.href||res.status!==200||type!==QF_VIEW_TYPE||
    !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(cache)||res.headers.get('cross-origin-resource-policy')!=='same-origin'||
    res.headers.has('content-encoding')||!res.body){
    if(res.body)await res.body.cancel().catch(()=>{});
    return res.status===401&&res.url===url.href?'unauthenticated':'unavailable';
  }
  const proof=res.headers.get('X-QFR-View-Continuity');
  const effectiveChannel=res.headers.get('x-qfr-channel')==='video'?'video':
    res.headers.get('x-qfr-channel')==='snapshot'?'snapshot':null;
  const validProof=typeof proof==='string'&&/^[a-f0-9]{64}$/.test(proof)?proof:null;
  if(requestedProof&&!validProof){await res.body.cancel().catch(()=>{});return 'unavailable';}
  const reader=res.body.getReader();
  // A fetch chunk can end anywhere or hold several records. The synchronous
  // canvas paint consumes a borrowed view. Only fragmented frames need a copy.
  const headerBytes=new Uint8Array(20);
  let rest=new Uint8Array(0),scratch=new Uint8Array(0),last=0n;
  async function take(size,allowEof=false){
    if(size>QF_VIEW_MAX)throw Error('bad view record');
    let target=allowEof?headerBytes:null;
    for(let off=0;off<size;){
      if(signal.aborted)throw Error('view closed');
      if(!rest.length){
        const {value,done}=await reader.read();
        if(done){if(allowEof&&off===0)return null;throw Error('partial view record');}
        if(!(value instanceof Uint8Array)||!value.length)throw Error('bad view record');
        rest=value;
      }
      if(!target){
        if(rest.length>=size){
          const pixels=rest.subarray(0,size);
          rest=rest.subarray(size);
          return pixels;
        }
        if(scratch.length<size)scratch=new Uint8Array(size);
        target=scratch.subarray(0,size);
      }
      const n=Math.min(size-off,rest.length);
      target.set(rest.subarray(0,n),off);off+=n;rest=rest.subarray(n);
    }
    return target;
  }
  try{
    while(!signal.aborted){
      const header=await take(20,true);
      if(!header)return last>0n?'ended':'unavailable';
      if(header[0]!==81||header[1]!==70||header[2]!==86||header[3]!==49)return 'unavailable';
      const r=new DataView(header.buffer),sequence=r.getBigUint64(4),w=r.getUint32(12),h=r.getUint32(16);
      if(sequence<=last||sequence>BigInt(Number.MAX_SAFE_INTEGER)||w<1||w>960||h<1||h>540)return 'unavailable';
      const rgba=await take(w*h*4);
      if(signal.aborted||!paint(w,h,rgba,validProof,effectiveChannel))return 'unavailable';
      last=sequence;
    }
    return 'unavailable';
  }finally{
    await reader.cancel().catch(()=>{});reader.releaseLock();
  }
}

// TOUCH5 CLIENT BEGIN
function qfTouchClient(binding, port, alive) {
  const keys=['account','device','session','revision'];
  const scopes=new Map([['tap','input'],['key','input'],['double','input'],['right','input'],['scroll','input'],['move','input'],['click','input'],['doubleClick','input'],['rightClick','input'],['leftDown','input'],['leftUp','input'],['copy','clipboard:read-host'],['paste','clipboard:write-host']]);
  const bound=binding&&Object.freeze(Object.fromEntries(keys.map(k=>[k,binding[k]])));
  const spent=new Set();
  let idle=null;
  const available=action=>!!(alive()&&bound&&keys.every(k=>typeof bound[k]==='string'&&bound[k])&&
    scopes.has(action)&&typeof port?.begin==='function'&&typeof port?.finish==='function'&&port?.permits?.(scopes.get(action),bound)===true);
  return {available,whenIdle:()=>idle,canStart:action=>!idle&&spent.size<4096&&available(action),async perform(action,payload){
    if(idle||spent.size>=4096)return null;
    let releaseIdle,timer,expired=false,confirmed=false;
    idle=new Promise(resolve=>{releaseIdle=resolve;});
    const end=performance.now()+4000;
    const execute=async()=>{
      if(!available(action))return null;
      const id=await port.begin(action,bound);
      if(expired||!available(action)||performance.now()>=end||typeof id!=='string'||
         !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)||spent.has(id))return null;
      spent.add(id);
      const reply=await port.finish(action,id,bound,payload);
      if(expired||!available(action)||performance.now()>=end||!reply||reply.id!==id||reply.action!==action||
         reply.state!=='applied'||!keys.every(k=>reply[k]===bound[k]))return null;
      return {state:'applied',openKeyboard:action==='tap'&&reply.openKeyboard===true,
        ...(action==='copy'&&typeof reply.text==='string'&&reply.text.length<=65536?{text:reply.text}:{}),
        ...(['scroll','move'].includes(action)&&reply.timing&&typeof reply.timing==='object'?{timing:reply.timing}:{})};
    };
    // One deadline covers both stages. Never finish a late begin or replay an
    // unconfirmed command. The session broker also serializes host execution.
    try{
      const timeout=new Promise(resolve=>{
        timer=setTimeout(()=>{expired=true;resolve(null);},4000);
      });
      const result=await Promise.race([execute(),timeout]);
      confirmed=!!result;
      return result;
    } catch {return null;} finally {clearTimeout(timer);idle=null;releaseIdle(confirmed);}
  }};
}

function qfTouchGesture(start,end,last) {
  const dx=end.x-start.x,dy=end.y-start.y;
  if(Math.max(Math.abs(dx),Math.abs(dy))>=4){
    const axis=Math.abs(dx)>Math.abs(dy)?'x':'y';
    const delta=Math.max(-1200,Math.min(1200,Math.round(-(axis==='x'?dx:dy))));
    return axis==='x'?{action:'scroll',delta,axis}:{action:'scroll',delta};
  }
  if(end.t-start.t>=500)return {action:'right'};
  if(last&&start.t>=last.t&&end.t-last.t<=350&&Math.hypot(end.x-last.x,end.y-last.y)<=20)return {action:'double'};
  return {action:'tap'};
}
const qfSpeedLog={};
function qfSpeedMark(name,source){
  if(source==='screenshot')return false;
  const allowed={firstFeedback:1,firstFrame:1,firstInputEcho:1,reconnectRecovery:1};
  if(!allowed[name])return false;
  if(!qfSpeedLog[name])qfSpeedLog[name]={name,source:source||'direct'};
  return true;
}
function qfWatchTouchRevocation(port,binding,retire) {
  if(!binding||typeof port?.watchRevocation!=='function')return null;
  const keys=['account','device','session','revision'];
  const snapshot=Object.freeze(Object.fromEntries(keys.map(k=>[k,binding[k]])));
  if(!keys.every(k=>typeof snapshot[k]==='string'&&snapshot[k].length>0&&snapshot[k].length<=256))return null;
  let active=true,detach=null;
  const stop=()=>{active=false;const cancel=detach;detach=null;try{cancel?.();}catch{}};
  try{
    const cancel=port.watchRevocation(snapshot,notice=>{
      if(!active||!notice||!keys.every(k=>notice[k]===snapshot[k]))return;
      stop();retire();
    });
    if(typeof cancel!=='function'){stop();return null;}
    detach=cancel;if(!active){stop();return null;}
    return stop;
  }catch{stop();return null;}
}
// TOUCH5 CLIENT END

function qfAttachTouchControls(canvas, panel, touch, alive, words) {
  const controls=document.createElement('div');
  controls.className='qf-product-touch-controls';
  const make=(zh,en)=>{const b=document.createElement('button');b.type='button';b.textContent=words(zh,en);return b;};
  const copy=make('复制电脑文本','Copy from computer'),paste=make('粘贴到电脑','Paste to computer');
  const padBtn=make('触控板：关','Touchpad: off');padBtn.setAttribute('aria-pressed','false');
  const padDrag=make('拖拽：关','Drag: off');padDrag.setAttribute('aria-pressed','false');padDrag.hidden=true;
  const padSens=document.createElement('label');padSens.hidden=true;padSens.textContent=words('灵敏度 ','Sensitivity ');
  let savedPadPref=null;try{savedPadPref=JSON.parse(sessionStorage.getItem('qfr.touchpadPref')||'null');}catch{}
  let touchpadMode=savedPadPref?.on===true;
  let padSensitivity=Number.isFinite(Number(savedPadPref?.sensitivity))&&Number(savedPadPref.sensitivity)>=0.4&&Number(savedPadPref.sensitivity)<=3?Number(savedPadPref.sensitivity):1;
  const padSensInput=document.createElement('input');padSensInput.type='range';padSensInput.min='0.4';padSensInput.max='3';padSensInput.step='0.1';padSensInput.value=String(padSensitivity);padSensInput.setAttribute('aria-label',words('触控板灵敏度','Touchpad sensitivity'));padSens.append(padSensInput);
  const padHint=document.createElement('span');padHint.hidden=true;padHint.textContent=words('触控板已开启：单指移动 · 轻点左键 · 长按/双指轻点右键 · 双指滑动滚轮','Touchpad on: one-finger move · tap left · long-press/two-finger tap right · two-finger scroll');
  const feedback=document.createElement('span');feedback.setAttribute('role','status');
  const abort=new AbortController(), opts={signal:abort.signal};
  const report=(ok)=>{if(alive())feedback.textContent=ok?words('宿主已确认','Confirmed by host'):words('未确认操作','Operation not confirmed'); if(ok)qfSpeedMark('firstInputEcho','host-receipt');};
  let field=null,keyboard=null,send=null;
  const keyAllowed=()=>{try{return alive()&&touch.available('key');}catch{return false;}};
  const dropKey=()=>{
    if(field){field.value='';field.remove();field=null;}
    keyboard?.remove();send?.remove();keyboard=send=null;
  };
  const checkKey=()=>{if(keyAllowed())return true;dropKey();return false;};
  const keyboardOn=()=>{if(field&&checkKey())field.focus();};
  if(keyAllowed()){
    field=document.createElement('input');
    field.type='text';field.autocomplete='off';field.setAttribute('aria-label',words('远端文字输入','Remote text input'));
    keyboard=make('键盘','Keyboard');send=make('发送','Send');
    controls.append(keyboard,field,send);
    keyboard.addEventListener('click',keyboardOn,opts);
    field.addEventListener('focus',checkKey,opts);
    field.addEventListener('beforeinput',event=>{if(!checkKey())event.preventDefault();},opts);
    send.addEventListener('click',async()=>{
      if(!field||!checkKey())return;
      const text=field.value;if(text.length>65536)return;
      const r=await touch.perform('key',{text});
      if(!field||!checkKey())return;
      if(r&&field.value===text)field.value='';report(!!r);
    },opts);
  }
  const clipboardAllowed=action=>{try{return alive()&&touch.available(action);}catch{return false;}};
  let pasteReading=false;
  const pasteReady=()=>!abort.signal.aborted&&!pasteReading&&clipboardAllowed('paste')&&touch.canStart('paste');
  const syncPermissions=()=>{
    if(field)checkKey();
    copy.disabled=!clipboardAllowed('copy');
    paste.disabled=!pasteReady();
  };
  syncPermissions();
  // Expiry can change each scope independently, even without a user gesture.
  const permissionWatch=setInterval(syncPermissions,250);
  controls.append(copy,paste,padBtn,padDrag,padSens,padHint,feedback);canvas.after(controls);
  copy.addEventListener('click',async()=>{try{if(!touch.available('copy'))return;const r=await touch.perform('copy',{});if(!touch.available('copy')||typeof r?.text!=='string')return report(false);await navigator.clipboard.writeText(r.text);report(clipboardAllowed('copy'));}catch{report(false);}},opts);
  paste.addEventListener('click',async()=>{
    try{
      if(!pasteReady())return;
      pasteReading=true;syncPermissions();
      try{
        const text=await navigator.clipboard.readText();
        if(!abort.signal.aborted&&alive()&&touch.canStart('paste')&&typeof text==='string'&&text.length<=65536)
          report(!!await touch.perform('paste',{text}));
      }finally{pasteReading=false;if(!abort.signal.aborted)syncPermissions();}
    }catch{report(false);}
  },opts);
  let start=null,last=null,timer=null,pointerG=null,scrollG=null,sendingG=null,traceSeq=0;
  const trace=canvas.__qfTouchTrace={version:1,gestures:[]};
  const previousHook=canvas._qfTouchFrameHook;
  const touchAction=canvas.style.touchAction,userSelect=canvas.style.userSelect;
  if(touch.available('tap')||touch.available('scroll')){canvas.style.touchAction='none';canvas.style.userSelect='none';}
  const pointInCanvas=(x,y)=>{
    const r=canvas.getBoundingClientRect();
    if(!r.width||!r.height)return null;
    return {x:Math.max(0,Math.min(1,(x-r.left)/r.width)),y:Math.max(0,Math.min(1,(y-r.top)/r.height))};
  };
  const fire=async(action,e,delta,axis)=>{
    if(!touch.available(action))return;
    const pt=pointInCanvas(e.x,e.y);if(!pt)return;
    const payload={x:pt.x,y:pt.y};
    if(delta!==undefined)payload.delta=delta;
    if(axis==='x')payload.axis='x';
    const reply=await touch.perform(action,payload);
    if(reply?.openKeyboard&&alive())keyboardOn();
    report(!!reply);
  };
  const cancelTapTimer=()=>{if(timer!==null){clearTimeout(timer);timer=null;}};
  const clear=()=>{cancelTapTimer();last=null;};
  const stage=(rec,key,value)=>{if(Number.isFinite(value)&&rec.stages[key]===undefined)rec.stages[key]=Math.round(value*1000)/1000;};
  const makeRec=(x,y,t)=>{
    const rec={id:++traceSeq,downAt:t,downX:x,downY:y,mode:'pending',axis:null,
      events:{pointerdown:1,pointermove:0,pointerup:0,pointercancel:0},
      scrollRequests:0,scrollAcks:0,scrollFails:0,coalescedMoves:0,
      sentUnits:0,ackedUnits:0,lostUnits:0,
      firstMoveEmitAt:null,firstMoveReplyAt:null,firstFrameAfterMoveAt:null,firstMoveDelta:null,
      stages:{},lastTiming:null};
    trace.gestures.push(rec);if(trace.gestures.length>32)trace.gestures.shift();
    return rec;
  };
  const frameHook=()=>{
    const t=performance.now();
    for(let i=trace.gestures.length-1;i>=0;i--){
      const rec=trace.gestures[i];
      if(rec.firstMoveEmitAt!==null&&rec.firstFrameAfterMoveAt===null){
        rec.firstFrameAfterMoveAt=t;
        stage(rec,'firstMoveToFirstFrameMs',t-rec.firstMoveEmitAt);
        stage(rec,'downToFirstFrameMs',t-rec.downAt);
        break;
      }
    }
    const pt=canvas.__qfTouchpadTrace;
    if(pt)for(let i=pt.gestures.length-1;i>=0;i--){
      const r=pt.gestures[i];
      if(r.firstMoveEmitAt!==null&&r.firstFrameAfterMoveAt===null){
        r.firstFrameAfterMoveAt=t;
        stage(r,'firstMoveToFirstFrameMs',t-r.firstMoveEmitAt);
        stage(r,'downToFirstFrameMs',t-r.downAt);
        break;
      }
    }
    if(typeof previousHook==='function'){try{previousHook();}catch{}}
  };
  canvas._qfTouchFrameHook=frameHook;
  const finishRec=(g,reason)=>{
    const rec=g.rec;if(rec.finishedAt!==undefined)return;
    rec.finishedAt=performance.now();rec.endReason=reason;
    rec.stages.downToFinishedMs=Math.round((rec.finishedAt-rec.downAt)*1000)/1000;
    rec.pendingUnits=Math.round(g.desired)-g.emitted;
  };
  const cancelInertia=g=>{if(!g)return;g.inertiaActive=false;if(g.inertiaRaf){cancelAnimationFrame(g.inertiaRaf);g.inertiaRaf=0;}};
  const stopScroll=(g,reason)=>{
    if(!g)return;
    g.cancelled=true;cancelInertia(g);
    if(scrollG===g)scrollG=null;
    finishRec(g,reason);
  };
  const idleFinish=g=>{
    if(g&&g.released&&!g.inertiaActive&&!g.inflight&&g.rec.finishedAt===undefined&&Math.round(g.desired)===g.emitted)finishRec(g,'settled');
  };
  const recordTiming=(rec,reply)=>{
    const tm=reply&&reply.timing;
    if(!tm||typeof tm!=='object')return;
    rec.lastTiming=tm;rec.timingFromFirstMove=tm;
    const sentEpoch=performance.timeOrigin+rec.firstMoveEmitAt,downEpoch=performance.timeOrigin+rec.downAt;
    if(Number.isFinite(tm.serverReceivedAtMs)){
      stage(rec,'serverReceiveAtDownMs',tm.serverReceivedAtMs-downEpoch);
      stage(rec,'serverReceiveAtFirstMoveMs',tm.serverReceivedAtMs-sentEpoch);
    }
    if(Number.isFinite(tm.serverReceivedAtMs)&&Number.isFinite(tm.hostPerformStartAtMs))stage(rec,'serverReceiveToHostStartMs',tm.hostPerformStartAtMs-tm.serverReceivedAtMs);
    if(Number.isFinite(tm.hostPerformMs))stage(rec,'hostPerformMs',tm.hostPerformMs);
    if(Number.isFinite(tm.hostPerformEndAtMs)&&Number.isFinite(tm.serverReplyAtMs))stage(rec,'hostEndToServerReplyMs',tm.serverReplyAtMs-tm.hostPerformEndAtMs);
    if(Number.isFinite(tm.serverReplyAtMs))stage(rec,'clientReplyAfterServerReplyMs',(performance.timeOrigin+performance.now())-tm.serverReplyAtMs);
  };
  const pump=g=>{
    if(!g||g.cancelled||g.failed||g.mode!=='scroll'||sendingG)return;
    const delta=Math.round(g.desired)-g.emitted;
    if(delta===0){idleFinish(g);return;}
    if(typeof touch.canStart==='function'&&!touch.canStart('scroll')){
      // A single wake-up per gesture, immediately after the current receipt.
      // Never poll an expired permission or exhausted operation budget.
      const idle=touch.whenIdle?.();
      if(!idle||!touch.available('scroll')){stopScroll(g,'unavailable');return;}
      if(!g.waiting){
        g.waiting=true;
        idle.then(confirmed=>{
          g.waiting=false;
          if(!confirmed)stopScroll(g,'unconfirmed');
          else if(!g.cancelled)pump(g);
        });
      }
      return;
    }
    const step=Math.max(-1200,Math.min(1200,delta));
    const pt=pointInCanvas(g.lastX,g.lastY);if(!pt){g.failed=true;return;}
    const rec=g.rec,t=performance.now();
    if(rec.firstMoveEmitAt===null){
      rec.firstMoveEmitAt=t;rec.firstMoveDelta=step;rec.axis=g.axis;
      stage(rec,'downToFirstMoveEmitMs',t-rec.downAt);
      stage(rec,'thresholdToFirstMoveEmitMs',t-(rec.events.firstScrollCrossAt??t));
    }
    rec.scrollRequests++;rec.sentUnits+=Math.abs(step);
    const payload=g.axis==='x'?{x:pt.x,y:pt.y,delta:step,axis:'x'}:{x:pt.x,y:pt.y,delta:step};
    g.inflight=true;sendingG=g;
    Promise.resolve().then(()=>touch.perform('scroll',payload)).then(reply=>{
      g.inflight=false;if(sendingG===g)sendingG=null;
      const rt=performance.now();
      if(reply){
        g.emitted+=step;rec.scrollAcks++;rec.ackedUnits+=Math.abs(step);
        if(rec.firstMoveReplyAt===null){rec.firstMoveReplyAt=rt;stage(rec,'firstMoveRoundTripMs',rt-rec.firstMoveEmitAt);recordTiming(rec,reply);}
      }else{
        rec.scrollFails++;rec.lostUnits+=Math.abs(step);g.failed=true;report(false);finishRec(g,'scroll-failed');
      }
      if(scrollG&&scrollG!==g)pump(scrollG);else pump(g);
      idleFinish(g);
    },()=>{
      g.inflight=false;if(sendingG===g)sendingG=null;
      g.rec.scrollFails++;g.rec.lostUnits+=Math.abs(step);g.failed=true;report(false);finishRec(g,'scroll-failed');
      if(scrollG&&scrollG!==g)pump(scrollG);
    });
  };
  const beginScroll=(g,t)=>{
    if(g.mode!=='undecided')return g.mode==='scroll';
    if(!touch.available('scroll')){g.mode='ignored';last=null;return false;}
    const dx=g.lastX-g.startX,dy=g.lastY-g.startY;
    g.mode='scroll';g.axis=Math.abs(dx)>=Math.abs(dy)?'x':'y';
    g.rec.mode='scroll';g.rec.axis=g.axis;
    g.desired=-(g.axis==='x'?dx:dy);
    g.rec.events.firstScrollCrossAt=t;
    cancelTapTimer();last=null;
    scrollG=g;pump(g);return true;
  };
  const startInertia=g=>{
    if(g.failed||g.cancelled||g.mode!=='scroll')return;
    const arr=g.samples;let v=0;
    if(arr.length>=2){
      const a=arr[0],b=arr[arr.length-1],dt=b.t-a.t;
      if(dt>=4&&dt<=240)v=-(g.axis==='x'?b.x-a.x:b.y-a.y)/dt;
    }
    if(!Number.isFinite(v)||Math.abs(v)<0.035)return;
    g.inertiaActive=true;g.inertiaVelocity=v;g.inertiaLastAt=g.releaseAt;
    const frame=now=>{
      if(!g.inertiaActive||g.cancelled||g.failed)return;
      const dt=Math.min(40,Math.max(0,now-g.inertiaLastAt));g.inertiaLastAt=now;
      g.desired+=g.inertiaVelocity*dt;g.inertiaVelocity*=Math.exp(-dt/200);
      if(Math.abs(g.inertiaVelocity)<0.02||now-g.releaseAt>1000){g.inertiaActive=false;g.inertiaRaf=0;pump(g);idleFinish(g);return;}
      pump(g);g.inertiaRaf=requestAnimationFrame(frame);
    };
    g.inertiaRaf=requestAnimationFrame(frame);
  };
  canvas.addEventListener('pointerdown',e=>{
    if(touchpadMode)return;
    if(!e.isPrimary){
      if(pointerG){pointerG.rec.events.pointercancel++;pointerG=null;}
      start=null;if(scrollG)stopScroll(scrollG,'multi-touch');return;
    }
    if(e.button!==0||!(touch.available('tap')||touch.available('scroll')))return;
    cancelTapTimer();
    if(scrollG)stopScroll(scrollG,'superseded');
    const t=performance.now();
    const rec=makeRec(e.clientX,e.clientY,t);
    pointerG={rec,pointerId:e.pointerId,startX:e.clientX,startY:e.clientY,startT:t,lastX:e.clientX,lastY:e.clientY,
      mode:'undecided',axis:null,desired:0,emitted:0,samples:[{x:e.clientX,y:e.clientY,t}],
      inflight:false,cancelled:false,failed:false,released:false,inertiaActive:false,inertiaRaf:0,waiting:false};
    start={x:e.clientX,y:e.clientY,t,id:e.pointerId};
    if(e.cancelable)e.preventDefault();
    try{canvas.setPointerCapture(e.pointerId);}catch{}
  },opts);
  canvas.addEventListener('pointermove',e=>{
    if(touchpadMode)return;
    const g=pointerG;if(!g||e.pointerId!==g.pointerId)return;
    g.rec.events.pointermove++;g.lastX=e.clientX;g.lastY=e.clientY;
    const t=performance.now();g.samples.push({x:e.clientX,y:e.clientY,t});
    while(g.samples.length>1&&t-g.samples[0].t>120)g.samples.shift();
    const dx=e.clientX-g.startX,dy=e.clientY-g.startY;
    if(g.mode==='undecided'){
      if(Math.max(Math.abs(dx),Math.abs(dy))>=4)beginScroll(g,t);
    }else if(g.mode==='scroll'){
      g.desired=-(g.axis==='x'?dx:dy);
      if(g.inflight)g.rec.coalescedMoves++;
      pump(g);
    }
    if(e.cancelable)e.preventDefault();
  },{...opts,passive:false});
  canvas.addEventListener('pointerup',e=>{
    if(touchpadMode)return;
    const g=pointerG;if(!g||e.pointerId!==g.pointerId)return;
    g.rec.events.pointerup++;pointerG=null;start=null;
    g.lastX=e.clientX;g.lastY=e.clientY;
    const t=performance.now();g.releaseAt=t;g.released=true;
    g.samples.push({x:e.clientX,y:e.clientY,t});
    while(g.samples.length>1&&t-g.samples[0].t>120)g.samples.shift();
    const dx=e.clientX-g.startX,dy=e.clientY-g.startY;
    if(g.mode==='undecided'&&Math.max(Math.abs(dx),Math.abs(dy))>=4)beginScroll(g,t);
    if(g.mode==='scroll'){
      g.desired=-(g.axis==='x'?dx:dy);
      g.rec.fingerTargetAtRelease=Math.round(g.desired);g.rec.ackedAtRelease=g.emitted;
      startInertia(g);pump(g);idleFinish(g);return;
    }
    if(g.mode==='ignored'){finishRec(g,'ignored');return;}
    const end={x:e.clientX,y:e.clientY,t};
    const result=qfTouchGesture({x:g.startX,y:g.startY,t:g.startT},end,last);
    g.rec.mode=result.action;
    if(result.action==='tap'){
      last=end;timer=setTimeout(()=>{timer=null;last=null;void fire('tap',end);},350);
    }else if(result.action==='double'){last=null;void fire('double',end);}
    else if(result.action==='right'){last=null;void fire('right',end);}
    else if(result.action==='scroll'){last=null;void fire('scroll',end,result.delta,result.axis);}
    finishRec(g,result.action);
  },opts);
  canvas.addEventListener('pointercancel',e=>{
    if(touchpadMode)return;
    if(pointerG&&e.pointerId===pointerG.pointerId){pointerG.rec.events.pointercancel++;pointerG=null;}
    start=null;if(scrollG)stopScroll(scrollG,'pointercancel');clear();
  },opts);
  let padPointers=new Map(),pad=null,padSeq=0,padSending=false,padDragStarting=false,padDragReady=false,padDragRelease=false,padDragRequested=false,padDragArmed=false,padPendingX=0,padPendingY=0,padScroll=0,padScrollAxis='y',padTapTimer=null,padLastTap=null;
  const padTrace=canvas.__qfTouchpadTrace={version:1,gestures:[]};
  const padStage=(rec,k,v)=>{if(Number.isFinite(v)&&rec.stages[k]===undefined)rec.stages[k]=Math.round(v*1000)/1000;};
  const padNewRec=(x,y,t)=>{const rec={id:++padSeq,downAt:t,downX:x,downY:y,mode:'pending',axis:null,events:{pointerdown:1,pointermove:0,pointerup:0,pointercancel:0,twoFingerDown:0},moveRequests:0,moveAcks:0,moveFails:0,scrollRequests:0,scrollAcks:0,scrollFails:0,sentDx:0,sentDy:0,ackedDx:0,ackedDy:0,sentScroll:0,ackedScroll:0,lostDx:0,lostDy:0,firstMoveEmitAt:null,firstMoveReplyAt:null,firstFrameAfterMoveAt:null,firstScrollEmitAt:null,actions:[],stages:{},lastTiming:null};padTrace.gestures.push(rec);if(padTrace.gestures.length>32)padTrace.gestures.shift();return rec;};
  const padPoint=(x,y)=>{const r=canvas.getBoundingClientRect();return {x:Math.max(0,Math.min(1,(x-r.left)/Math.max(1,r.width))),y:Math.max(0,Math.min(1,(y-r.top)/Math.max(1,r.height)))};};
  const padCenter=()=>{const p=[...padPointers.values()];return {x:(p[0].x+p[1].x)/2,y:(p[0].y+p[1].y)/2};};
  const padUpdateUI=()=>{
    padBtn.setAttribute('aria-pressed',String(touchpadMode));padBtn.textContent=touchpadMode?words('触控板：开','Touchpad: on'):words('触控板：关','Touchpad: off');
    padHint.hidden=!touchpadMode;padSens.hidden=!touchpadMode;padDrag.hidden=!touchpadMode;
    padDrag.setAttribute('aria-pressed',String(padDragArmed||padDragStarting||padDragReady));
    padDrag.textContent=padDragStarting||padDragReady?words('拖拽：按住中','Drag: held'):padDragArmed?words('拖拽：待命','Drag: armed'):words('拖拽：关','Drag: off');
  };
  padUpdateUI();
  const savePadPref=()=>{try{sessionStorage.setItem('qfr.touchpadPref',JSON.stringify({on:touchpadMode,sensitivity:padSensitivity}));}catch{}};
  const padFinish=(g,reason)=>{
    const rec=g.rec;if(rec.finishedAt!==undefined)return;
    rec.finishedAt=performance.now();rec.endReason=reason;rec.pendingDx=Math.trunc(padPendingX);rec.pendingDy=Math.trunc(padPendingY);rec.pendingScroll=Math.trunc(padScroll);
    rec.stages.downToFinishedMs=Math.round((rec.finishedAt-rec.downAt)*1000)/1000;
  };
  const padFire=name=>{
    if(!touch.available(name)||!touch.canStart(name))return;
    const g=pad;if(g)g.rec.actions.push(name);
    void Promise.resolve().then(()=>touch.perform(name,{})).then(r=>{if(g&&r){g.rec.actionsConfirmed=(g.rec.actionsConfirmed||0)+1;report(true);}else if(g&&!r)report(false);},()=>report(false));
  };
  const waitForPad=(g,action,resume)=>{
    const idle=touch.whenIdle?.();
    if(!idle||!touch.available(action)){padCancel();report(false);return;}
    if(g.waiting)return;
    g.waiting=true;
    idle.then(confirmed=>{
      g.waiting=false;
      if(g!==pad||!touchpadMode||abort.signal.aborted||!alive())return;
      if(!confirmed){padCancel();return;}
      resume();
    });
  };
  const padPump=()=>{
    if(!touchpadMode)return;
    const g=pad;if(!g||padSending||padDragStarting||padDragRequested)return;
    const rec=g.rec;
    if(Math.trunc(padPendingX)!==0||Math.trunc(padPendingY)!==0){
      if(!touch.canStart('move'))return waitForPad(g,'move',padPump);
      let dx=Math.max(-1200,Math.min(1200,Math.trunc(padPendingX))),dy=Math.max(-1200,Math.min(1200,Math.trunc(padPendingY)));
      if(dx===0&&dy===0)return;
      padPendingX-=dx;padPendingY-=dy;padSending=true;
      const t=performance.now();
      if(rec.firstMoveEmitAt===null){rec.firstMoveEmitAt=t;rec.firstMoveDelta=[dx,dy];padStage(rec,'downToFirstMoveEmitMs',t-rec.downAt);}
      rec.moveRequests++;rec.sentDx+=dx;rec.sentDy+=dy;
      Promise.resolve().then(()=>touch.perform('move',{dx,dy})).then(r=>{
        padSending=false;
        if(r){rec.moveAcks++;rec.ackedDx+=dx;rec.ackedDy+=dy;if(rec.firstMoveReplyAt===null){rec.firstMoveReplyAt=performance.now();padStage(rec,'firstMoveRoundTripMs',rec.firstMoveReplyAt-rec.firstMoveEmitAt);}if(r.timing&&typeof r.timing==='object'&&rec.lastTiming===null){rec.lastTiming=r.timing;if(Number.isFinite(r.timing.serverReceivedAtMs))padStage(rec,'serverReceiveAtFirstMoveMs',r.timing.serverReceivedAtMs-(performance.timeOrigin+rec.firstMoveEmitAt));if(Number.isFinite(r.timing.hostPerformMs))padStage(rec,'hostPerformMs',r.timing.hostPerformMs);}}
        else{rec.moveFails++;rec.lostDx+=dx;rec.lostDy+=dy;report(false);padCancel();return;}
        padPump();
      },()=>{padSending=false;rec.moveFails++;rec.lostDx+=dx;rec.lostDy+=dy;report(false);padCancel();});
      return;
    }
    if(Math.trunc(padScroll)!==0){
      if(!touch.canStart('scroll'))return waitForPad(g,'scroll',padPump);
      const d=Math.max(-1200,Math.min(1200,Math.trunc(padScroll)));if(d===0)return;
      padScroll-=d;padSending=true;
      if(rec.firstScrollEmitAt===null){rec.firstScrollEmitAt=performance.now();rec.firstScrollDelta=d;padStage(rec,'downToFirstScrollEmitMs',rec.firstScrollEmitAt-rec.downAt);}
      rec.scrollRequests++;rec.sentScroll+=Math.abs(d);
      const payload=padScrollAxis==='x'?{x:.5,y:.5,delta:d,axis:'x'}:{x:.5,y:.5,delta:d};
      Promise.resolve().then(()=>touch.perform('scroll',payload)).then(r=>{padSending=false;if(r){rec.scrollAcks++;rec.ackedScroll+=Math.abs(d);}else{rec.scrollFails++;report(false);padCancel();return;}padPump();},()=>{padSending=false;rec.scrollFails++;report(false);padCancel();});
      return;
    }
    if(padDragRelease&&(padDragReady||padDragStarting)){
      if(padDragStarting)return;
      if(!touch.canStart('leftUp'))return waitForPad(g,'leftUp',padPump);
      padDragRelease=false;padDragReady=false;padSending=true;
      Promise.resolve().then(()=>touch.perform('leftUp',{})).then(()=>{padSending=false;padDragReady=false;padUpdateUI();padPump();},()=>{padSending=false;padDragReady=false;padUpdateUI();padPump();});
      return;
    }
    if(g.released&&padPointers.size===0&&!padSending&&!padDragStarting)padFinish(g,'settled');
  };
  const beginPadDrag=()=>{
    if(!padDragRequested||!pad||!touchpadMode)return;
    if(pad.released){padCancel();return;}
    if(!touch.canStart('leftDown'))return waitForPad(pad,'leftDown',beginPadDrag);
    const drag=pad;
    padDragStarting=true;padUpdateUI();
    Promise.resolve().then(()=>touch.perform('leftDown',{})).then(r=>{
      if(drag!==pad||!touchpadMode){
        if(r&&touch.canStart('leftUp'))void touch.perform('leftUp',{});
        return;
      }
      padDragStarting=false;padDragRequested=false;padDragReady=!!r;
      if(!r){padCancel();report(false);}
      padUpdateUI();padPump();
    },()=>{if(drag===pad){padCancel();report(false);padUpdateUI();}});
  };
  const padCancel=()=>{
    if(pad){if(pad.holdTimer){clearTimeout(pad.holdTimer);pad.holdTimer=null;}if(pad.rec.finishedAt===undefined)padFinish(pad,'cancelled');}
    if(padDragReady){
      const release=()=>{if(touch.canStart('leftUp'))void touch.perform('leftUp',{});};
      const idle=touch.whenIdle?.();
      if(idle)idle.then(release);else release();
    }
    for(const p of padPointers.values()){try{canvas.releasePointerCapture(p.id);}catch{}}
    padPointers.clear();pad=null;padPendingX=0;padPendingY=0;padScroll=0;padSending=false;padDragRelease=false;padDragReady=false;padDragStarting=false;padDragRequested=false;
    if(padTapTimer){clearTimeout(padTapTimer);padTapTimer=null;}padLastTap=null;
  };
  const setTouchpadMode=next=>{
    if(touchpadMode===next)return;
    if(next){
      if(pointerG){pointerG.cancelled=true;pointerG=null;}if(scrollG)stopScroll(scrollG,'mode-change');clear();start=null;
      touchpadMode=true;padDragArmed=false;feedback.textContent=words('触控板模式：开启','Touchpad mode: on');
    }else{padCancel();touchpadMode=false;feedback.textContent=words('触控板模式：关闭','Touchpad mode: off');}
    padUpdateUI();savePadPref();
  };
  const padAvailable=()=>['move','click','doubleClick','rightClick','leftDown','leftUp','scroll'].every(a=>{try{return touch.available(a);}catch{return false;}});
  canvas.addEventListener('pointerdown',e=>{
    if(!touchpadMode||!padAvailable()||e.button!==0||padPointers.size>=2||
       (!padPointers.size&&(padDragRequested||padDragReady||padDragStarting||padDragRelease)))return;
    padPointers.set(e.pointerId,{id:e.pointerId,x:e.clientX,y:e.clientY});
    if(e.cancelable)e.preventDefault();try{canvas.setPointerCapture(e.pointerId);}catch{}
    if(padPointers.size===1){
      if(padTapTimer){clearTimeout(padTapTimer);padTapTimer=null;}
      const t=performance.now(),rec=padNewRec(e.clientX,e.clientY,t);
      pad={pointerId:e.pointerId,startX:e.clientX,startY:e.clientY,lastX:e.clientX,lastY:e.clientY,startT:t,mode:'pending',rec,moved:false,long:false,released:false,sens:padSensitivity,dragGesture:padDragArmed,holdTimer:null};
      if(pad.dragGesture){padDragArmed=false;padDragRequested=true;padDragRelease=false;beginPadDrag();}
      const g=pad;
      if(!g||g.dragGesture)return;
      g.holdTimer=setTimeout(()=>{if(pad!==g||g.released||g.mode!=='pending'||padPointers.size!==1)return;g.long=true;g.mode='right';g.rec.mode='right';padFire('rightClick');},500);
    }else if(padPointers.size===2){
      const g=pad;if(!g||g.long)return;
      if(g.holdTimer){clearTimeout(g.holdTimer);g.holdTimer=null;}
      g.mode='two';g.twoStartAt=performance.now();g.twoMoved=false;g.twoStartCenter=padCenter();g.lastCenter=g.twoStartCenter;
      g.rec.mode='two';g.rec.events.twoFingerDown++;
    }
  },opts);
  canvas.addEventListener('pointermove',e=>{
    if(!touchpadMode)return;
    const p=padPointers.get(e.pointerId);if(!p)return;p.x=e.clientX;p.y=e.clientY;
    const g=pad;if(!g||g.released)return;
    g.rec.events.pointermove++;
    if(padPointers.size===1&&g.mode!=='two'&&g.mode!=='twoScroll'&&g.mode!=='right'){
      const dx=e.clientX-g.startX,dy=e.clientY-g.startY;
      if(g.mode==='pending'){
        if(Math.max(Math.abs(dx),Math.abs(dy))>=3){g.mode='move';g.moved=true;g.rec.mode='move';if(g.holdTimer){clearTimeout(g.holdTimer);g.holdTimer=null;}padPendingX+=dx*g.sens;padPendingY+=dy*g.sens;}
      }else if(g.mode==='move'){padPendingX+=(e.clientX-g.lastX)*g.sens;padPendingY+=(e.clientY-g.lastY)*g.sens;}
      g.lastX=e.clientX;g.lastY=e.clientY;if(g.mode==='move')padPump();
    }else if(padPointers.size===2&&(g.mode==='two'||g.mode==='twoScroll')){
      const c=padCenter();
      if(g.mode==='two'){
        const dx=c.x-g.twoStartCenter.x,dy=c.y-g.twoStartCenter.y;
        if(Math.max(Math.abs(dx),Math.abs(dy))>=3){g.mode='twoScroll';g.twoMoved=true;g.axis=Math.abs(dx)>Math.abs(dy)?'x':'y';g.rec.mode='twoScroll';g.rec.axis=g.axis;g.lastCenter=g.twoStartCenter;padScrollAxis=g.axis;padScroll+=-(g.axis==='x'?dx:dy)*g.sens;}
      }else{
        const dx=c.x-g.lastCenter.x,dy=c.y-g.lastCenter.y;padScroll+=-(g.axis==='x'?dx:dy)*g.sens;
      }
      g.lastCenter=c;if(g.mode==='twoScroll'){padScrollAxis=g.axis;padPump();}
    }
    if(e.cancelable)e.preventDefault();
  },{...opts,passive:false});
  canvas.addEventListener('pointerup',e=>{
    if(!touchpadMode)return;
    const p=padPointers.get(e.pointerId);if(!p)return;padPointers.delete(e.pointerId);try{canvas.releasePointerCapture(e.pointerId);}catch{}
    const g=pad;if(!g)return;
    g.rec.events.pointerup++;
    if(g.mode==='two'||g.mode==='twoScroll'){
      if(padPointers.size>0)return;
      if(g.mode==='two'&&!g.twoMoved&&!g.cancelled){g.rec.mode='right';g.rec.action='rightClick';padFire('rightClick');g.released=true;padPump();}
      else{g.released=true;padPump();}
      return;
    }
    if(padPointers.size>0)return;
    if(g.holdTimer){clearTimeout(g.holdTimer);g.holdTimer=null;}
    if(g.mode==='pending'&&!g.long&&!g.dragGesture){
      const t=performance.now(),lastTap=padLastTap;
      if(lastTap&&t-lastTap.t<=350&&Math.hypot(e.clientX-lastTap.x,e.clientY-lastTap.y)<=20){padLastTap=null;g.rec.action='doubleClick';g.rec.mode='doubleClick';padFire('doubleClick');}
      else{padLastTap={x:e.clientX,y:e.clientY,t};g.rec.action='click-scheduled';padTapTimer=setTimeout(()=>{padTapTimer=null;padLastTap=null;padFire('click');},350);}
    }
    if(g.dragGesture)padDragRelease=true;
    g.released=true;padPump();
  },opts);
  canvas.addEventListener('pointercancel',e=>{
    if(!touchpadMode)return;
    if(!padPointers.has(e.pointerId))return;padPointers.delete(e.pointerId);const g=pad;if(!g)return;g.rec.events.pointercancel++;g.cancelled=true;
    if(padPointers.size===0){if(g.holdTimer){clearTimeout(g.holdTimer);g.holdTimer=null;}if(g.dragGesture)padDragRelease=true;g.released=true;padPump();}
  },opts);
  padBtn.addEventListener('click',()=>setTouchpadMode(!touchpadMode),opts);
  padDrag.addEventListener('click',()=>{if(!touchpadMode)return;padDragArmed=!padDragArmed;padUpdateUI();},opts);
  padSensInput.addEventListener('input',()=>{const v=Number(padSensInput.value);if(Number.isFinite(v)&&v>=0.4&&v<=3){padSensitivity=v;savePadPref();}},opts);
  canvas.addEventListener('contextmenu',e=>{if(touch.available('right'))e.preventDefault();},opts);
  return ()=>{
    clear();if(pointerG)pointerG=null;if(scrollG){stopScroll(scrollG,'disposed');scrollG=null;}if(touchpadMode)padCancel();
    clearInterval(permissionWatch);abort.abort();
    canvas.style.touchAction=touchAction;canvas.style.userSelect=userSelect;
    if(canvas._qfTouchFrameHook===frameHook)canvas._qfTouchFrameHook=previousHook;
    dropKey();controls.remove();
  };
}

function renderProductDirectory(view, seq, resolveTouchPort = null) {
  closeProductDirectory();
  const owner = S.user, generation = S.sessGen, paint = seq == null ? renderSeq : seq;
  const english = /^en(?:-|$)/i.test(document.documentElement.lang || '');
  const words = (zh, en) => english ? en : zh;
  const node = (tag, cls, content) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (content) el.textContent = content;
    return el;
  };
  const button = (label, cls) => {
    const el = node('button', cls, label);
    el.type = 'button';
    return el;
  };
  const title = node('h1', 'pt', words('我的设备', 'My devices'));
  title.id = 'qfProductDirectoryTitle';
  const lead = node('p', 'psub', words(
    '这里只显示当前账号已核对的设备。在线状态不代表可以建立远程会话。',
    'Only devices verified for this account are listed. Online status does not establish a remote session.'));
  const panel = node('section', 'card');
  panel.id = 'qfProductDirectory';
  panel.setAttribute('aria-labelledby', title.id);
  const status = node('p', 'psub');
  status.id = 'qfProductStatus';
  status.setAttribute('role', 'status');
  const list = node('div');
  list.id = 'qfProductDevices';
  const pageCount = node('p', 'text-sub');
  pageCount.id = 'qfDirectoryPageCount';
  pageCount.hidden = true;
  const guideDownloadStatus = node('p', 'psub');
  guideDownloadStatus.id = 'qfProductGuideDownloadStatus';
  guideDownloadStatus.setAttribute('role', 'status');
  guideDownloadStatus.setAttribute('aria-atomic', 'true');

  const actions = node('div', 'flex-row mt-10');
  const refreshLabel = words('刷新目录', 'Refresh directory');
  const retryDirectoryLabel = { zh: '重试核对目录', en: 'Retry directory check' };
  const refresh = button(refreshLabel, 'btn sm ghost task-action--quiet');
  refresh.id = 'qfProductRefresh';
  const firstPageLabel = words('返回第一页', 'Back to first page');
  const nextLabel = words('下一页', 'Next page');
  const next = button(nextLabel, 'btn sm ghost task-action--outline');
  next.id = 'qfProductNext';
  const stopFirstLabel = words('停止等待设备目录', 'Stop waiting for the device directory');
  const stopNextLabel = words('停止等待下一页', 'Stop waiting for the next page');
  const stopDirectoryWait = button(stopFirstLabel, 'btn sm ghost task-action--outline');
  stopDirectoryWait.hidden = true;
  stopDirectoryWait.setAttribute('aria-describedby', status.id);
  const pageJump = button(words('跳到下一页按钮', 'Move to the Next page button'), 'btn sm ghost task-action--outline');
  pageJump.id = 'qfProductJumpNext';
  pageJump.hidden = true;
  pageJump.setAttribute('aria-controls', next.id);
  const pageTop = button(words('回到设备列表开头', 'Back to start of device list'), 'btn sm ghost task-action--outline');
  pageTop.id = 'qfProductDirectoryTop';
  pageTop.hidden = true;
  pageTop.setAttribute('aria-controls', status.id);
  status.tabIndex = -1;
  const recheckLogin = button(words('重新检查登录', 'Check sign-in again'), 'btn sm ghost task-action--outline');
  recheckLogin.hidden = true;
  recheckLogin.style.display = 'none';
  recheckLogin.onclick = () => {
    if (expired && alive()) window.location.reload();
  };
  const outageHelp = node('a', 'btn sm ghost task-action--outline',
    words('设备目录求助说明', 'Help with the device directory'));
  outageHelp.href = 'https://qfremote.top/help/#directory-recovery';
  outageHelp.target = '_blank';
  outageHelp.rel = 'noopener noreferrer';
  function manualOfficialAddress(id, link, {
    title = words('手动查看官网地址', 'Show the official address'),
    instructions = words('如果未打开新页面，可复制下方地址，在浏览器中手动打开。',
      'If no new tab opened, copy the address below and open it in your browser.'),
    addressLabel = words('官网地址', 'Official address'),
    extraControls = [],
  } = {}) {
    const details = node('details', 'qf-directory-manual-help');
    details.id = id;
    const heading = node('summary', '', title);
    const hint = node('p', 'psub', instructions);
    const label = node('label', '', addressLabel);
    const address = node('input');
    address.id = id + 'Address';
    label.htmlFor = address.id;
    address.type = 'text';
    address.readOnly = true;
    address.value = link.href;
    address.addEventListener('focus', () => address.select());
    const close = button(words('收起地址', 'Hide address'), 'btn sm ghost task-action--quiet qf-manual-address-close');
    close.setAttribute('aria-label', words('收起地址：' + title, 'Hide address: ' + title));
    close.addEventListener('click', () => {
      if (!details.open || details.hidden) return;
      details.open = false;
      heading.focus();
    });
    details.append(heading, hint, label, address, ...extraControls, close);
    return details;
  }
  const networkHelp = node('a', 'btn sm ghost task-action--outline',
    words('查看断网恢复排查', 'What to check after reconnecting'));
  networkHelp.href = 'https://qfremote.top/help/#network-recovery';
  networkHelp.target = '_blank';
  networkHelp.rel = 'noopener noreferrer';
  const networkLabel = node('label', '', words('断网恢复排查地址', 'Network recovery guide address'));
  const networkAddress = node('input');
  networkAddress.id = 'qfProductNetworkHelpAddress';
  networkAddress.type = 'text';
  networkAddress.readOnly = true;
  networkAddress.value = networkHelp.href;
  networkLabel.htmlFor = networkAddress.id;
  networkAddress.addEventListener('focus', () => networkAddress.select());
  // Keep both links and both selectable addresses in the existing focus handoff.
  const outageAddress = manualOfficialAddress('qfProductOutageManualHelp', outageHelp, {
    extraControls: [networkHelp, networkLabel, networkAddress],
  });
  const offlineAddress = manualOfficialAddress('qfProductOfflineManualHelp', networkHelp, {
    title: words('手动查看断网排查地址', 'Show the network recovery guide address'),
    instructions: words('可先手动复制下方地址，联网后再查看。这里不会打开网页或重新连接设备。',
      'You can copy this address now and read the guide once online. This will not open a tab or reconnect a device.'),
    addressLabel: words('官网断网恢复排查地址', 'Official network recovery guide address'),
  });
  offlineAddress.hidden = true;
  for (const details of [outageAddress, offlineAddress]) {
    const back = button(words('回到设备核对状态', 'Back to directory status'),
      'btn sm ghost task-action--quiet qf-manual-address-close');
    back.addEventListener('click', () => {
      if (!alive() || details.hidden || !details.open) return;
      details.open = false;
      status.focus();
    });
    details.append(back);
  }
  const offlineSummary = offlineAddress.querySelector('summary');
  function showOutageHelp(show) {
    outageHelp.hidden = outageAddress.hidden = !show;
    outageHelp.style.display = show ? '' : 'none';
    if (!show) outageAddress.open = false;
  }
  showOutageHelp(false);
  actions.append(refresh, next, recheckLogin, outageHelp, guideDownloadStatus);
  const waitNote=node('p','psub',words('画面尚未显示，可随时取消。','No screen is showing yet. You can cancel at any time.'));
  waitNote.id='qfProductWaitNote';
  waitNote.hidden=true;
  function describeStop(){
    const ids = [!viewTarget.hidden && viewTarget.id, !waitNote.hidden && waitNote.id].filter(Boolean);
    if (ids.length) stopView.setAttribute('aria-describedby', ids.join(' '));
    else stopView.removeAttribute('aria-describedby');
  }
  const viewTarget=node('p','psub');
  viewTarget.id='qfProductViewTarget';
  viewTarget.hidden=true;
  viewTarget.style.overflowWrap='anywhere';
  function showViewTarget(device=null){
    viewTarget.hidden=!device;
    viewTarget.replaceChildren();
    if(device) {
      const name = node('span','qf-target-name',words('所选设备：','Selected device: '));
      const id = node('span','qf-target-id',words('设备编号：','Device ID: '));
      name.append(node('bdi','',device.name));
      const value = node('bdi','',device.id);
      value.dir = 'ltr';
      id.append(value);
      viewTarget.append(name, id);
    }
    describeStop();
  }
  const canvas=node('canvas');
  canvas.id='qfProductCanvas';canvas.hidden=true;canvas.width=1;canvas.height=1;
  canvas.style.maxWidth='100%';
  canvas.setAttribute('aria-label',words('只读远程实时画面','Read-only remote live view'));
  const stopLabel=words('停止查看','Stop viewing');
  const cancelLabel=words('取消查看','Cancel viewing');
  const stopView=button(stopLabel,'btn ghost task-action--outline');
  stopView.hidden=true;stopView.style.display='none';
  stopView.id='qfProductStop';
  stopView.setAttribute('aria-controls',canvas.id);
  stopView.setAttribute('aria-keyshortcuts','Escape');
  /* 会话工具栏改选择按钮（接线点4）：查看中可改通道，调
     QFChannelAsk.changePreference() 后按新通道重连同一设备；取消/未改/
     模块缺失时继续当前画面，绝不因改选择失败断开。 */
  const channelBtn=button(words('切换通道','Change channel'),'btn ghost task-action--outline');
  channelBtn.hidden=true;channelBtn.style.display='none';
  channelBtn.id='qfProductChannel';
  channelBtn.setAttribute('aria-controls',canvas.id);
  function syncChannelBtn(op){
    const on=!!op&&op.kind==='view';
    channelBtn.hidden=!on;channelBtn.style.display=on?'':'none';
    if(on)channelBtn.textContent=words(
      '切换通道（当前：'+(op.channel==='video'?'视频流':'快照流')+'）',
      'Change channel (now: '+(op.channel==='video'?'video':'snapshot')+')');
  }
  channelBtn.addEventListener('click',async()=>{
    const op=active;
    if(!op||op.kind!=='view'||channelBtn.disabled)return;
    const ask=window.QFChannelAsk;
    if(!ask||typeof ask.changePreference!=='function'){
      message('通道选择暂不可用，继续当前画面。','Channel choice is unavailable; the current view continues.');
      return;
    }
    channelBtn.disabled=true;
    let result=null;
    try{result=await ask.changePreference();}catch(e){result=null;}
    channelBtn.disabled=false;
    if(active!==op||!alive())return; // 已停止/已切换会话：偏好已保存，下次连接生效
    const next=result&&result.changed===true&&(result.channel==='video'||result.channel==='snapshot')
      ?result.channel:null;
    if(!next||next===op.channel){
      message('通道未改变，继续当前画面。','Channel unchanged; the current view continues.');
      return;
    }
    const id=op.id,proof=op.proof,trigger=op.trigger;
    stopRequest();setBusy(false);
    startView(id,proof,trigger,next);
    if(active?.kind==='view')stopView.focus();
  });
  panel.append(status, stopDirectoryWait, offlineAddress);
  if(QF_VIEW_ON)panel.append(pageJump,stopView,channelBtn,waitNote,viewTarget,canvas,list,pageCount,actions,pageTop,outageAddress);
  else panel.append(pageJump,list,pageCount,actions,pageTop,outageAddress);
  const deviceHelp = node('details', 'qf-directory-manual-help');
  deviceHelp.id='qfDeviceAvailability';
  deviceHelp.append(node('summary','',words('电脑暂时无法操作？','Can’t control your computer?')),
    node('p','psub',words('Windows 恢复环境（WinRE）期间，远程桌面、文件管理与远程终端均不可用。保留当前查看页面且授权仍有效时，退出恢复环境并正常启动后将自动恢复连接。主动断开后需重新选择设备。',
      'Remote desktop, files and terminal are unavailable in Windows Recovery Environment. Keep an authorized view open to reconnect after a normal boot. Select the device again after stopping.')),
    node('p','psub',words('遇到 Windows 用户账户控制（UAC）安全桌面提示时，须由设备前人员确认。本软件不会代替用户确认，也不会绕过系统安全桌面。',
      'Someone at the computer must approve Windows UAC prompts on the secure desktop. Remote control cannot bypass that prompt.')));
  view.replaceChildren(title, lead, panel, deviceHelp);

  const pageKey=globalThis.crypto?.getRandomValues?Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join(''):null;
  let pending=null,resumeTimer=null,heldResume=null,resumeAfterDirectory=false,heldResumeAttempts=0;
  const HELD_RESUME_BACKOFF_MS=[350,750,1500,3000,6000,10000];
  function clearRecovery(){pending=null;if(resumeTimer!==null)clearTimeout(resumeTimer);resumeTimer=null;}
  function dropResume(){
    heldResume=null;heldResumeAttempts=0;resumeAfterDirectory=false;clearRecovery();
    if(!active){stopView.hidden=true;stopView.style.display='none';syncChannelBtn(null);}
  }
  function showResumeStop(){
    stopView.textContent=stopLabel;stopView.hidden=false;stopView.style.display='';
  }
  function captureLiveView(){
    // Only a previously painted read-only stream may resume automatically.
    if(active?.kind==='view'&&active.frame&&active.proof){
      return {id:active.id,proof:active.proof,trigger:active.trigger,after:displayAfter,at:performance.now(),channel:active.channel||'snapshot'};
    }
    return pending||heldResume;
  }
  let expired = false, waitingForNetwork = false, offlineRestoreFocus = false;
  let disposed = false, active = null, cursor = null, displayAfter = null, devices = new Map(), buttons = [];
  let backgroundDirectoryRetryFocus = false;
  const alive = () => !disposed && panel.isConnected && view.contains(panel) && owner && S.auth === 'in' &&
    S.user === owner && S.sessGen === generation && renderSeq === paint && S.route.name === 'devices' &&
    !BanLock.active() && !QFHooks.isRestrictedEntry();
  let viewReturnDescription = null;
  const message = (zh, en, handOffHelpFocus = false) => {
    if (viewReturnDescription) {
      const old = viewReturnDescription;
      const remaining = (old.getAttribute('aria-describedby') || '').split(/\s+/)
        .filter(id => id && id !== status.id).join(' ');
      if (remaining) old.setAttribute('aria-describedby', remaining);
      else old.removeAttribute('aria-describedby');
      viewReturnDescription = null;
    }
    status.textContent = words(zh, en);
    qfSpeedMark('firstFeedback','status');
    // Set a durable focus target before hiding help or replacing the directory.
    if (handOffHelpFocus && document.visibilityState === 'visible') status.focus({preventScroll:true});
    showOutageHelp(false);
  };
  function clearRows() {
    cursor = displayAfter = null;
    devices = new Map();
    buttons = [];
    list.replaceChildren();
    pageCount.hidden = true;
    pageCount.textContent = '';
    guideDownloadStatus.textContent = '';
    list.removeAttribute('role');
    list.removeAttribute('aria-label');
    refresh.textContent = refreshLabel;
    refresh.removeAttribute('aria-describedby');
    next.textContent = nextLabel;
    next.hidden = pageJump.hidden = pageTop.hidden = true;
    next.removeAttribute('aria-describedby');
  }
  function setBusy(on) {
    list.setAttribute('aria-busy', String(on));
    refresh.disabled = expired || waitingForNetwork || (on && active?.kind === 'directory');
    next.disabled = on;
    const canStopDirectory = on && active?.kind === 'directory';
    if (canStopDirectory) stopDirectoryWait.textContent = active.selector === null || active.networkRecovery ? stopFirstLabel : stopNextLabel;
    stopDirectoryWait.hidden = !canStopDirectory;
    pageJump.hidden = on || expired || waitingForNetwork || next.hidden || devices.size === 0;
    pageTop.hidden = on || expired || waitingForNetwork ||
      (devices.size < 8 && refresh.textContent !== firstPageLabel);
    for (const {button: b, available} of buttons) b.disabled = on || !available;
  }
  let disposeTouch=null, stopTouchWatch=null;
  function stopRequest(){
    const previous = active;
    active = null;
    stopDirectoryWait.hidden = true;
    const unsubscribe=stopTouchWatch;stopTouchWatch=null;unsubscribe?.();
    if(disposeTouch){disposeTouch();disposeTouch=null;}
    clearRecovery();
    if (previous) {
      clearTimeout(previous.timer);
      previous.ctrl.abort();
    }
    waitNote.hidden=true;
    showViewTarget();
    canvas.hidden=true;canvas.width=1;canvas.height=1;stopView.hidden=true;stopView.style.display='none';syncChannelBtn(null);
  }
  function abandon() {
    disposed = true;
    stopRequest();
    clearRows();
    status.textContent = '';
    window.removeEventListener('offline', openFresh);
    window.removeEventListener('online', networkRestored);
    window.removeEventListener('pagehide', openFresh);
    window.removeEventListener('pageshow', restoreCachedDirectoryFocus);
    document.removeEventListener('visibilitychange', stopHiddenView);
  }
  function closeView(zh,en,{clearDirectory=false,scrollToTarget=false,describeReturn=true}={}){
    if(active?.kind!=='view'&&!pending)return;
    const target = active?.trigger || pending?.trigger;
    const focused = document.activeElement;
    const ownsFocus=focused===stopView||focused===channelBtn||!!focused?.closest('.qf-product-touch-controls');
    stopRequest();
    if(alive()){
      if (clearDirectory) clearRows();
      setBusy(false);message(zh,en);
      const returnControl = target?.isConnected ? target : refresh;
      if (describeReturn && !returnControl.disabled) {
        const previous = returnControl.getAttribute('aria-describedby');
        returnControl.setAttribute('aria-describedby', previous ? previous + ' ' + status.id : status.id);
        viewReturnDescription = returnControl;
      }
      if(ownsFocus&&document.visibilityState==='visible'&&
          (document.activeElement===focused||document.activeElement===document.body)){
        returnControl.focus({preventScroll:!scrollToTarget});
      }
    }
  }
  function expireDirectory(zh,en,restoreRequestFocus=false){
    dropResume();
    if (!alive()) return;
    const focused = document.activeElement;
    // A directory action may have blurred when it was disabled; never
    // pull focus back from another part of the page or from an automatic check.
    const ownedFocus = panel.contains(focused) ||
      (restoreRequestFocus && focused === document.body);
    expired = true;
    stopRequest();
    clearRows();
    setBusy(false);
    refresh.disabled = true;
    refresh.hidden = true;
    refresh.style.display = 'none';
    recheckLogin.hidden = false;
    recheckLogin.style.display = '';
    message(zh + ' 登录核对通过前，此页不会显示设备目录；这不代表设备已被删除或解绑。',
      en + ' This page hides the device directory until sign-in is checked. It does not mean your devices were removed or unlinked.');
    status.tabIndex = -1;
    if (ownedFocus && document.visibilityState === 'visible' &&
        (document.activeElement === focused || document.activeElement === document.body)) {
      status.focus({preventScroll:true});
    }
  }
  function stopHiddenView(){
    if(document.visibilityState!=='visible'){
      if(active?.kind!=='view'){
        // A second short background switch cancels the scheduled request, not
        // the already-authorized read-only continuation. Recheck its original
        // deadline, device and session when the page next becomes visible.
        if(resumeTimer!==null){clearTimeout(resumeTimer);resumeTimer=null;}
        return;
      }
      const recover=alive()?captureLiveView():null;
      closeView('画面已暂停。','The view is paused.',{describeReturn:false});
      if(recover){pending=recover;heldResume=recover;setBusy(true);showResumeStop();}
      return;
    }
    if(backgroundDirectoryRetryFocus){
      backgroundDirectoryRetryFocus=false;
      if(!waitingForNetwork && navigator.onLine !== false && !expired && alive() &&
         !active && !refresh.disabled && (document.activeElement === document.body ||
           document.activeElement === status)) refresh.focus();
    }
    if(!pending||resumeTimer!==null||active||waitingForNetwork||navigator.onLine===false)return;
    message('正在恢复到刚才的设备…','Restoring the view on the same device…');
    const current=pending;
    resumeTimer=setTimeout(()=>{
      if(pending!==current)return;
      clearRecovery();
      if(!alive()){dropResume();return;}
      if(document.visibilityState!=='visible'||waitingForNetwork||navigator.onLine===false){pending=current;return;}
      if(resumeAfterDirectory || devices.get(current.id)?.online!==true){
        resumeAfterDirectory=true;
        void start('directory', current.after, null, true, false);
        return;
      }
      startView(current.id,current.proof,current.trigger,current.channel);
    },Math.max(0,(current.retryAt??(current.at+1300))-performance.now()));
  }
  let cachedDirectoryRetryFocus = false;
  function openFresh(event) {
    if (expired) return;
    const interruptedDirectory = event?.type === 'pagehide' && active?.kind === 'directory' ? active : null;
    const interruptedPage = interruptedDirectory && interruptedDirectory.selector !== null;
    let handOffHelpFocus = false;
    let offlineOwner = null;
    if (event?.type === 'offline') {
      const focused = document.activeElement;
      offlineOwner = focused;
      const pendingDirectoryFocus = active?.kind === 'directory' && active.restoreFocus;
      handOffHelpFocus = focused === outageHelp || outageAddress.contains(focused);
      offlineRestoreFocus = ((offlineRestoreFocus || pendingDirectoryFocus || backgroundDirectoryRetryFocus) && focused === document.body) ||
        (focused === status && (offlineRestoreFocus || active?.restoreFromStatus || backgroundDirectoryRetryFocus)) ||
        focused === stopView || focused === refresh || focused === next || focused === stopDirectoryWait ||
        handOffHelpFocus || focused === pageJump || focused === pageTop || list.contains(focused);
    } else if (event?.type === 'pagehide') {
      offlineRestoreFocus = false;
      const focused = document.activeElement;
      const ownsRetryFocus = interruptedDirectory && (focused === stopDirectoryWait ||
        (interruptedDirectory.restoreFocus &&
         (focused === document.body || focused === interruptedDirectory.trigger ||
          (focused === status && interruptedDirectory.restoreFromStatus))));
      cachedDirectoryRetryFocus = Boolean(event.persisted && ownsRetryFocus);
    }
    backgroundDirectoryRetryFocus = false;
    const remembered = (event?.type === 'offline' || event?.type === 'pagehide') ? captureLiveView() : null;
    stopRequest();
    clearRows();
    if (remembered) { heldResume = remembered; pending = remembered; showResumeStop(); }
    if (!alive()) return;
    setBusy(false);
    waitingForNetwork = navigator.onLine === false || event?.type === 'offline';
    refresh.disabled = waitingForNetwork;
    if (waitingForNetwork) {
      offlineAddress.hidden = false;
      const transferOfflineFocus = offlineRestoreFocus && (document.activeElement === offlineOwner ||
        document.activeElement === document.body || document.activeElement === status);
      if (heldResume) message('网络已断开。网络恢复后会自动接回原来这台设备，不需要重新选择或重新登录。不会改连其他设备。', 'Network disconnected. When it returns, this page reconnects the same device. You do not sign in again, and another device will not be opened.', transferOfflineFocus);
      else message('网络已断开，画面和旧目录已清除。这不代表设备已被删除或解绑，也不会自动恢复旧画面。前台网络恢复后只会重新核对目录；在后台恢复时，请回到此页手动刷新。', 'Network disconnected. The view and old directory were cleared. This does not mean devices were removed or unlinked, and the previous view will not resume automatically. If the page is visible when the network returns, only the directory is checked. Otherwise, return and refresh it manually.', transferOfflineFocus);
      return;
    }
    if (heldResume && event?.type === 'pagehide') {
      message('已离开此页。回到页面后会自动接回原来这台设备，不需要重新选择或重新登录。不会改连其他设备。', 'You left this page. Returning reconnects the same device. You do not sign in again, and another device will not be opened.');
      return;
    }
    if (interruptedPage) {
      message('离开页面时，未完成的翻页已取消。请点“刷新目录”从第一页重新核对。没有建立远程会话。',
        'Paging was canceled when you left this page. Select Refresh directory to check again from the first page. No remote session was started.');
      return;
    }
    if (interruptedDirectory) {
      message('离开页面时，未完成的设备目录核对已取消。请点“刷新目录”重新核对。没有建立远程会话。',
        'The device directory check was canceled when you left. Select Refresh directory to check again. No remote session was started.');
      return;
    }
    message('网络或页面状态已变化，请重新刷新目录。未建立远程会话。',
      'Network or page state changed. Refresh the directory. No remote session was established.');
  }
  function restoreCachedDirectoryFocus(event) {
    if(event.persisted&&pending)stopHiddenView();
    const retry = cachedDirectoryRetryFocus;
    cachedDirectoryRetryFocus = false;
    if (!event.persisted || !retry || expired || !alive() || active ||
        navigator.onLine === false || refresh.disabled || document.visibilityState !== 'visible') return;
    // Returning to a saved page does not reissue the abandoned page request.
    if (document.activeElement === document.body || document.activeElement === status ||
        document.activeElement === stopDirectoryWait) refresh.focus();
  }
  function networkRestored() {
    if (expired || !alive()) { dropResume(); return; }
    if (!waitingForNetwork || navigator.onLine === false) return;
    const retiringShortcut = !offlineAddress.open && document.activeElement === offlineSummary;
    if (retiringShortcut && document.visibilityState === 'visible') status.focus({preventScroll:true});
    // An open guide is independent of the directory check and remains intact.
    offlineAddress.hidden = !offlineAddress.open;
    const focused = document.activeElement;
    const restoreFocus = (offlineRestoreFocus || retiringShortcut) &&
      (focused === document.body || focused === refresh || focused === status || focused === outageHelp || outageAddress.contains(focused));
    offlineRestoreFocus = false;
    waitingForNetwork = false;
    refresh.disabled = false;
    if (heldResume) {
      resumeAfterDirectory = true;
      if (document.visibilityState !== 'visible') message('网络已恢复。回到此页后会自动接回原来这台设备。不会改连其他设备，也不会重新登录。', 'Network restored. Returning to this page reconnects the same device. Another device will not be opened and you do not sign in again.');
      if (!active) void start('directory', heldResume.after, restoreFocus ? refresh : null, true, restoreFocus);
      return;
    }
    if (document.visibilityState === 'visible' && !active) {
      void start('directory', null, restoreFocus ? refresh : null, true, restoreFocus);
    } else if (!active) {
      backgroundDirectoryRetryFocus = restoreFocus;
      message('网络已恢复。回到此页后可点“刷新目录”。远程服务仍未核对，不会自动连接。', 'Your network is back. Return here and select Refresh directory. The remote service has not been verified and no session will open automatically.');
    }
  }
  window.addEventListener('offline', openFresh);
  window.addEventListener('online', networkRestored);
  window.addEventListener('pagehide', openFresh);
  window.addEventListener('pageshow', restoreCachedDirectoryFocus);
  document.addEventListener('visibilitychange',stopHiddenView);
  const stopByUser=()=>{
    heldResume=null;
    heldResumeAttempts=0;
    resumeAfterDirectory=false;
    if (active?.kind==='view' && !active.frame) {
      closeView('已取消查看。此操作不会撤销设备授权，也不会自动重新连接。可手动选择设备。','Viewing canceled. This does not revoke device access or reconnect automatically. You can select a device manually.',{scrollToTarget:true});
    } else if (active?.kind==='view' || pending) closeView('画面已关闭。此操作不会撤销设备授权，也不会自动重新连接。','The view is closed. This does not revoke device access or reconnect automatically.',{scrollToTarget:true});
    else clearRecovery();
  };
  stopView.addEventListener('click',stopByUser);
  stopView.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.isComposing || stopView.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    stopByUser();
  });
  releaseProductDirectory = abandon;

  function paintPage(page, after) {
    clearRows();
    displayAfter = after;
    pageCount.textContent = words(
      `本页已核对 ${page.devices.length} 台，不是账号设备总数，也不代表套餐名额。`,
      `Devices verified on this page: ${page.devices.length}. This is neither your account total nor your plan allowance.`);
    pageCount.hidden = false;
    cursor = page.nextAfter;
    next.hidden = cursor === null;
    if (after !== null) refresh.textContent = firstPageLabel;
    if (!page.devices.length) {
      if (after !== null) {
        message('后面没有更多设备。点“返回第一页”重新核对目录。', 'No more devices. Select Back to first page to check the directory again.');
        return;
      }
      message('当前没有可展示的已授权设备。', 'There are no authorized devices to display.');
      const help = node('div', 'mt-10');
      help.id = 'qfProductEnrollmentHelp';
      const steps = node('ol', 'psub qf-enrollment-steps');
      for (const [zh, en] of [
        ['在要被控的电脑上打开支持登记的 QFRemote 客户端。', 'Open an enrollment-capable QFRemote client on the computer you want to access.'],
        ['在那台电脑登录同一账号。设备登记后，用户自行选择允许的权限。', 'Sign in to the same account on that computer. When it is enrolled, the owner chooses which permissions to allow.'],
        ['客户端显示已登记后，回到此页重新核对目录。', 'Once the client confirms enrollment, return here to check your directory.'],
      ]) steps.append(node('li', '', words(zh, en)));
      const guide = node('a', 'btn sm ghost task-action--outline',
        words('查看官方接入指南', 'Open the official setup guide'));
      guide.href = 'https://qfremote.top/help/#qfcore-guide';
      guide.target = '_blank';
      guide.rel = 'noopener noreferrer';
      const existingDevice = node('p', 'psub', words(
        '已在电脑端登记？先确认两端使用同一账号，再点“重新核对我的设备”。这里只查看目录，不会绑定本机，也不会开启远程连接。',
        'Already enrolled on the computer? Confirm both ends use the same account, then select Check my devices again. This only checks the directory; it does not bind this computer or open a remote session.'));
      existingDevice.id = 'qfProductExistingDeviceHelp';
      help.append(existingDevice,
        node('h2', 'subh', words('准备接入第一台设备', 'Prepare your first device')),
        node('p', 'psub', words('3.0 自助登记暂未开放', '3.0 self-service enrollment is not available yet')),
        node('p', 'psub', words('以下是开放后的计划：普通设备登记不需要站长审批。当前页面只核对清单，不会登记或绑定本机。', 'Planned steps for when enrollment opens: ordinary device enrollment does not require administrator approval. This page only checks the directory; it does not enroll or bind this computer.')),
        steps, guide, manualOfficialAddress('qfProductSetupManualHelp', guide)
      );
      refresh.textContent = words('重新核对我的设备', 'Check my devices again');
      refresh.setAttribute('aria-describedby', existingDevice.id);
      list.append(help);
      return;
    }
    list.setAttribute('role', 'list');
    list.setAttribute('aria-label', words('已核对的设备', 'Verified devices'));
    const deviceNameKey = name => name.trim().normalize('NFKC').toLowerCase();
    const names = new Set(), duplicateNames = new Set();
    for (const d of page.devices) {
      const key = deviceNameKey(d.name);
      if (names.has(key)) duplicateNames.add(key);
      names.add(key);
    }
    if (duplicateNames.size) message(
      '已核对本页设备，当前未连接。有同名设备时，请核对完整设备编号，不能只凭名称。',
      'This page is verified. No remote session is connected. Devices share a name. Check the full device ID; do not rely on the name alone.');
    else message('已核对本页设备。会话需另行核对，当前未连接。', 'This page is verified. No remote session is connected.');
    for (const d of page.devices) {
      devices.set(d.id, d);
      const row = node('div', 'dev');
      row.setAttribute('role', 'listitem');
      row.setAttribute('data-qf-product-row', '');
      const text = node('div', 'devtx');
      const deviceDetails = node('small');
      const idLabel = words('设备编号：', 'Device ID: ');
      const writtenId = node('bdi', 'qf-device-id', d.id);
      writtenId.dir = 'ltr';
      deviceDetails.append(d.platform + ' · ' + idLabel, writtenId);
      text.append(node('b', '', d.name), deviceDetails);
      const presence = !d.online ? words('离线', 'Offline') : d.busy ? words('忙碌', 'Busy') : words('在线', 'Online');
      const pill = node('span', 'pill ' + (!d.online ? 'off' : d.busy ? 'warn' : 'ok'), presence);
      pill.id = 'qf-device-presence-' + buttons.length;
      const description = [pill.id];
      if (duplicateNames.has(deviceNameKey(d.name))) {
        const nameNote = node('small', 'qf-similar-device-note', words(
          '名称相近，请核对设备编号。', 'Similar name. Check the device ID.'));
        nameNote.id = pill.id + '-similar';
        text.append(nameNote);
        description.push(nameNote.id);
      }
      if (duplicateNames.has(deviceNameKey(d.name)) || (after !== null && QF_VIEW_ON && (!d.online || d.busy))) {
        const proof = node('details', 'qf-similar-id');
        const caption = node('summary', '', words('核对或复制编号', 'Check or copy ID'));
        caption.setAttribute('aria-label', words(
          '核对或复制编号：' + d.name + ' · ' + idLabel + d.id,
          'Check or copy ID: ' + d.name + ' · ' + idLabel + d.id));
        const value = node('input');
        value.type = 'text';
        value.readOnly = true;
        value.dir = 'ltr';
        value.value = d.id;
        value.setAttribute('aria-label', words('完整设备编号', 'Full device ID'));
        const idHelp = node('small', 'qf-similar-id-help', words(
          '选中后可手动复制，不会连接设备。不要公开分享设备编号。',
          'Select the ID to copy it manually. This will not connect to the device. Do not share its ID publicly.'));
        idHelp.id = pill.id + '-id-help';
        value.setAttribute('aria-describedby', idHelp.id);
        value.addEventListener('focus', () => value.select());
        const close = button(words('收起编号', 'Hide ID'), 'btn sm ghost task-action--quiet qf-similar-id-close');
        close.setAttribute('aria-label', words(
          '收起编号：' + d.name + ' · ' + idLabel + d.id,
          'Hide ID: ' + d.name + ' · ' + idLabel + d.id));
        close.addEventListener('click', () => {
          proof.open = false;
          caption.focus();
        });
        proof.append(caption,value,idHelp,close);
        text.append(proof);
      }
      if (QF_VIEW_ON && (!d.online || d.busy)) {
        const hint = node('small', 'qf-device-presence-hint', !d.online
          ? (after === null
              ? words('设备在线后，点“刷新目录”重新核对。', 'When the device is back online, select Refresh directory to check again.')
              : words('先核对这台设备的完整设备编号。设备在线后，点“返回第一页”，再按编号找到这台设备。', 'First check its device ID. When the device is back online, select Back to first page, then find it by that ID.'))
          : (after === null
              ? words('可等设备空闲后点“刷新目录”重新核对。查看前会重新核对是否可用。',
                'When the device is free, select Refresh directory to check again. Availability is checked again before opening a view.')
              : words('先核对这台设备的完整设备编号。可等设备空闲后点“返回第一页”，再按编号找到这台设备。查看前会重新核对是否可用。',
                'First check its device ID. When the device is free, select Back to first page, then find it by that ID. Availability is checked again before opening a view.')));
        hint.id = pill.id + '-hint';
        text.append(hint);
        description.push(hint.id);
      }
      const ops = node('span', 'ops');
      const textView=QF_VIEW_ON?words('查看实时画面（只读）','View live screen (read only)')
        :words('检查会话服务','Check session service');
      const check=button(textView,'btn sm ghost task-action--primary');
      check.setAttribute('aria-label',textView+': '+d.name+' · '+idLabel+d.id);
      check.setAttribute('aria-describedby', description.join(' '));
      const viewAvailable = !QF_VIEW_ON || d.online;
      check.disabled = !viewAvailable;
      check.addEventListener('click',()=>{
        if(!QF_VIEW_ON){start('session',d.id,check);return;}
        /* 连接时通道询问（C 线）：Pro 弹视频流/快照流询问，普通/过期/权益未知
           由 channel-ask 决策为快照直连；模块未加载时同样快照直连，绝不阻断。
           自动重连不走这里（startView 的 resume 路径不询问，沿用原通道）。 */
        const ask=window.QFChannelAsk;
        if(ask&&typeof ask.connect==='function'){
          let started=false;
          const go=(channel)=>{if(started)return;started=true;startView(d.id,null,check,channel);};
          try{Promise.resolve(ask.connect(d.name,go)).catch(()=>go('snapshot'));}
          catch(e){go('snapshot');}
        }else startView(d.id,null,check,'snapshot');
      });
      const guideLabel = words('下载设备说明', 'Download device guide');
      const guide = button(guideLabel,'btn sm ghost task-action--outline');
      guide.setAttribute('aria-label',guideLabel+words('：', ': ')+d.name+' · '+d.id);
      guide.addEventListener('click',()=>{
        if (!expired && alive() && devices.get(d.id) === d && guide.isConnected && !guide.disabled) {
          guideDownloadStatus.textContent = downloadApiManual(d.id)
            ? words('已发起下载。请在浏览器下载记录中查看设备目录核对说明。', "Download requested. Check your browser’s downloads for the device directory guide.")
            : words('暂未能发起下载。请检查浏览器的下载设置后重试。', 'Could not request the download. Check your browser download settings and try again.');
        }
      });
      ops.append(check, guide);
      row.append(text, pill, ops);
      buttons.push({button:check,available:viewAvailable}, {button:guide,available:true});
      list.append(row);
    }
  }

  function waitForOriginalDevice(target, reason) {
    if (!target?.proof || !alive() || expired) { dropResume(); return; }
    heldResume = pending = target;
    resumeAfterDirectory = true;
    const delay = HELD_RESUME_BACKOFF_MS[Math.min(heldResumeAttempts++, HELD_RESUME_BACKOFF_MS.length - 1)];
    target.retryAt = performance.now() + delay;
    message(reason + '。将在 ' + (delay / 1000) + ' 秒后自动接回原设备。不会改连其他设备，可随时断开。',
      'Reconnecting to the same device in ' + (delay / 1000) + ' seconds. Disconnect to stop.');
    if (resumeTimer !== null) clearTimeout(resumeTimer);
    showResumeStop();
    resumeTimer = setTimeout(() => {
      resumeTimer = null;
      if (heldResume !== target || !alive() || document.visibilityState !== 'visible' || navigator.onLine === false) return;
      if (!active) void start('directory', target.after, null, true, false);
    }, delay);
  }
  function recoverPaintedView(op) {
    if (active !== op || !op.frame || !op.proof || !alive()) return false;
    const target = captureLiveView();
    if (!target) return false;
    closeView('正在恢复连接。','Recovering connection.',{describeReturn:false});
    waitForOriginalDevice(target, '画面传输已中断');
    return true;
  }

  function maybeResumeSameDevice(op, result) {
    if (!resumeAfterDirectory || result.kind !== 'page' || op.kind !== 'directory') return;
    const target = heldResume;
    if (!target || target.after !== op.selector) { dropResume(); return; }
    if (!alive()) { dropResume(); return; }
    const dev = devices.get(target.id);
    if (!dev) {
      dropResume();
      message('原设备已不在目录或授权已失效，已停止并回到设备列表。不会改连其他设备。', 'The previous device is not in the directory or is no longer authorized. Stopped and returned to the device list. Another device will not be opened.');
      return;
    }
    if (dev.online !== true) {
      waitForOriginalDevice(target, '原设备暂时不在线');
      return;
    }
    delete target.retryAt;
    if (document.visibilityState !== 'visible') {
      pending = target;showResumeStop();
      message('目录已核对。回到此页后会自动接回原来这台设备，不会改连其他设备。', 'The directory is checked. Returning to this page reconnects the same device. Another device will not be opened.');
      return;
    }
    resumeAfterDirectory = false;
    heldResume = null;
    heldResumeAttempts = 0;
    startView(target.id, target.proof, target.trigger, target.channel);
  }

  function finish(op, result) {
    if (active !== op) return;
    const stopHeldFocus = document.activeElement === stopDirectoryWait;
    active = null;
    stopDirectoryWait.hidden = true;
    clearTimeout(op.timer);
    if (!alive()) {
      clearRows();
      return;
    }
    if (result.kind === 'unauthenticated') {
      expireDirectory('登录状态已失效，请先重新检查登录。', 'Sign-in expired. Check sign-in before opening the directory.', op.restoreFocus);
      return;
    }
    if (result.kind === 'denied' || result.kind === 'stopped-first' || result.kind === 'stopped-next')dropResume();
    if (result.kind === 'page') paintPage(result.page, op.selector);
    else if (result.kind === 'stopped-next') {
      if (devices.size > 0) {
        message('已停止等待下一页。保留当前已核对的设备，可点“下一页”重试。',
          'Stopped waiting for the next page. Verified devices on the current page were kept. Select Next page to retry.');
      } else {
        // When the failed page already hid the rows, retain only its request position.
        refresh.textContent = firstPageLabel;
        next.textContent = words('重试下一页', 'Retry next page');
        message('已停止等待下一页。设备列表未显示，可点“重试下一页”，也可点“返回第一页”。',
          'Stopped waiting for the next page. No device list was shown. Select Retry next page or Back to first page.');
        refresh.setAttribute('aria-describedby', status.id);
      }
      next.setAttribute('aria-describedby', status.id);
    }
    else if (result.kind === 'stopped-first') {
      clearRows();
      message(`已停止等待设备目录。没有显示设备，也不会自动重试。可点“${retryDirectoryLabel.zh}”。`,
        `Stopped waiting for the device directory. No devices were shown. Select ${retryDirectoryLabel.en} to check again manually.`);
      refresh.textContent = words(retryDirectoryLabel.zh, retryDirectoryLabel.en);
      refresh.setAttribute('aria-describedby', status.id);
    }
    else if (result.kind === 'timeout' && op.kind === 'directory' &&
             op.selector !== null && cursor === op.selector && devices.size > 0) {
      message('下一页加载超时。已保留当前页设备，可点“下一页”重试。',
        'The next page timed out. Devices on the current page were kept. Select Next page to retry.');
      next.setAttribute('aria-describedby', status.id);
    }
    else if (op.kind === 'directory' && op.trigger === next && op.selector !== null &&
             (result.kind === 'unavailable' || result.kind === 'timeout')) {
      // Keep only the paging position, not rows from an unconfirmed directory.
      clearRows();
      cursor = op.selector;
      refresh.textContent = firstPageLabel;
      next.hidden = false;
      next.textContent = words('重试下一页', 'Retry next page');
      message('暂未核对下一页。设备列表暂不显示，不代表设备已删除或解绑。可点“重试下一页”，也可点“返回第一页”。',
        'Could not verify the next page. Device rows are temporarily hidden. This does not mean your devices were removed or unlinked. Select Retry next page or Back to first page.');
      next.setAttribute('aria-describedby', status.id);
      refresh.setAttribute('aria-describedby', status.id);
    }
    else if (result.kind === 'session-unready') {
      message('远程会话服务暂未就绪。没有建立连接，也未切换到旧通道。',
        'The remote session service is not ready. No connection or legacy fallback was made.');
    } else {
      clearRows();
      if (result.kind === 'denied' && op.kind === 'directory') message(
        '当前账号不能读取设备目录。取得目录权限后，再点“刷新目录”核对。',
        'This account cannot read the device directory. Once you have directory access, select Refresh directory to check again.');
      else if (result.kind === 'denied') message('当前账号不能读取此设备信息，请刷新目录核对。', 'This account cannot read that device information. Refresh the directory.');
      else if (op.networkRecovery && op.kind === 'directory' && heldResume) message(
        `网络已恢复，但目录尚未核对完成。不会改连其他设备。可点“${retryDirectoryLabel.zh}”，核对到原设备后会接回这台。`,
        `Network restored, but the directory check did not finish. Another device will not be opened. Select ${retryDirectoryLabel.en}; the same device is reconnected after it is listed.`);
      else if (op.networkRecovery && op.kind === 'directory') message(
        `网络已恢复，但自动核对未完成。可点“${retryDirectoryLabel.zh}”；不会恢复旧画面。`,
        `Network restored, but the directory check did not complete. Select ${retryDirectoryLabel.en}; the old view will not resume.`);
      else if (op.kind === 'directory' && result.kind === 'timeout') message(
        `核对设备目录超时。请检查网络，再点“${retryDirectoryLabel.zh}”。`,
        `The device directory check timed out. Check your network, then select ${retryDirectoryLabel.en}.`);
      else if (op.kind === 'directory') message(
        `暂时无法核对设备目录。未显示设备列表，可点“${retryDirectoryLabel.zh}”。`,
        `Could not verify the device directory. No device list is shown. Select ${retryDirectoryLabel.en}.`);
      else message('无法核对会话服务。没有建立远程连接，请先刷新目录。', 'The session service could not be verified. No remote connection was made. Refresh the directory first.');
    }
    const firstPageUnconfirmed = op.kind === 'directory' && (op.selector === null || op.networkRecovery) &&
      (result.kind === 'unavailable' || result.kind === 'timeout');
    if (firstPageUnconfirmed) {
      refresh.textContent = words(retryDirectoryLabel.zh, retryDirectoryLabel.en);
      refresh.setAttribute('aria-describedby', status.id);
    }
    showOutageHelp(firstPageUnconfirmed);
    if(firstPageUnconfirmed&&heldResume)waitForOriginalDevice(heldResume,'暂时无法核对设备目录');
    setBusy(false);
    maybeResumeSameDevice(op, result);
    if(active?.kind==='view')return;
    const focused = document.activeElement;
    const ownsRequestFocus = focused === document.body || focused === op.trigger || focused === stopDirectoryWait ||
      (op.restoreFromStatus && focused === status);
    const restoreFocus = op.restoreFocus || stopHeldFocus;
    if (restoreFocus && op.trigger === next && result.kind === 'page' &&
        ownsRequestFocus && document.visibilityState === 'visible') {
      status.tabIndex = -1;
      status.focus();
    } else if (restoreFocus && ownsRequestFocus && document.visibilityState === 'visible') {
      const usable = el => el?.isConnected && !el.hidden && !el.disabled;
      const useRefresh = op.trigger === next || result.kind === 'stopped-first';
      const target = usable(op.trigger) ? op.trigger : useRefresh && usable(refresh) ? refresh : null;
      if (target && focused !== target) target.focus({ preventScroll: true });
    }
  }

  function start(kind, selector, trigger, networkRecovery = false, restoreNetworkFocus = false) {
    if (expired || !alive() || (kind === 'session' && (active || !devices.has(selector)))) return;
    if (!networkRecovery) dropResume();
    stopRequest();
    if (kind === 'directory' && (selector === null || (networkRecovery&&heldResume))) clearRows();
    else if (kind === 'directory') {
      next.removeAttribute('aria-describedby');
      refresh.removeAttribute('aria-describedby');
    }
    if (navigator.onLine === false) { openFresh(); return; }
    const op = { kind, selector, ctrl: new AbortController(), timer: null, trigger, networkRecovery,
      restoreFromStatus: networkRecovery && restoreNetworkFocus && document.activeElement === status,
      restoreFocus: !!trigger && (restoreNetworkFocus || document.activeElement === trigger) };
    active = op;
    setBusy(true);
    if (kind === 'directory' && networkRecovery && heldResume) message('正在核对目录，准备接回原来的设备。不会改连其他设备。','Checking the directory to reconnect the same device. Another device will not be opened.');
    else if (kind === 'directory' && selector !== null) message(
      '正在核对下一页，核对完成前暂不可查看设备。',
      'Checking the next page. Device actions are temporarily unavailable until the check finishes.');
    if (kind === 'directory' && selector !== null && trigger === next && op.restoreFocus &&
        document.visibilityState === 'visible' &&
        (document.activeElement === next || document.activeElement === document.body)) {
      status.tabIndex = -1;
      status.focus();
      op.restoreFromStatus = document.activeElement === status;
    }
    if (kind === 'directory' && selector === null && !(networkRecovery&&heldResume)) message('正在核对设备目录…', 'Checking the device directory…');
    else if (kind !== 'directory') message('正在核对会话服务；尚未连接。', 'Checking the session service. Not connected.');
    op.timer = setTimeout(() => {
      op.ctrl.abort();
      finish(op, { kind: 'timeout' });
    }, 6500);
    return qfPostProduct(kind, selector, op.ctrl.signal).then(result => finish(op, result));
  }
  function startView(id,requestedProof=null,trigger=null,channel='snapshot'){
    if(!QF_VIEW_ON||expired||!alive()||active||document.visibilityState!=='visible'||devices.get(id)?.online!==true)return;
    dropResume();
    const moveFocus=trigger&&document.activeElement===trigger;
    /* 通道选择：用户主动连接时由 channel-ask 决策传入 'video'|'snapshot'；
       自动重连沿用 captureLiveView 保存的 op.channel，不掉回快照。channel
       随 qfReadNativeView 的开会话请求下传服务端复核决定实际通道（普通/
       过期强制快照、降级不阻断）；op.channel 始终记用户选择，重连时由
       服务端按当时权益重新决定。 */
    const chosenChannel=channel==='video'?'video':'snapshot';
    const op={kind:'view',id,trigger,ctrl:new AbortController(),timer:null,frame:false,proof:null,channel:chosenChannel};
    try{canvas.dataset.channel=chosenChannel;}catch(e){}
    try{window.dispatchEvent(new CustomEvent('qf:channel-selected',{detail:{channel:chosenChannel,deviceId:id}}));}catch(e){}
    active=op;setBusy(true);stopView.textContent=cancelLabel;stopView.hidden=false;stopView.style.display='';syncChannelBtn(op);
    waitNote.hidden=false;
    showViewTarget(devices.get(id));
    if(moveFocus)stopView.focus();
    message('正在核对授权并等待首帧…','Checking authorization and waiting for the first frame…');
    op.timer=setTimeout(()=>{
      if(active!==op)return;
      if(recoverPaintedView(op))return;
      if(op.frame)closeView('本次只读查看已结束。如需继续，请重新选择设备。',
        'This read-only view ended. Select the device again to continue.');
      else closeView('等待首帧超时，未显示画面。不会自动重试；请检查网络后手动重新选择该设备。',
        'The first frame timed out and no screen was shown. There is no automatic retry. Check your network and select the device again manually.');
    },22000);
    qfReadNativeView(id,op.ctrl.signal,(w,h,rgba,proof,effectiveChannel)=>{
      if(active!==op||!alive()||document.visibilityState!=='visible'||op.ctrl.signal.aborted)return false;
      if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
      const ctx=canvas.getContext('2d');
      if(!ctx)return false;
      ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer,rgba.byteOffset,rgba.byteLength),w,h),0,0);
      if(typeof canvas._qfTouchFrameHook==='function'){try{canvas._qfTouchFrameHook();}catch{}}
      if(!op.frame){
        op.frame=true;op.proof=proof;canvas.hidden=false;stopView.textContent=stopLabel;
        if(effectiveChannel){op.effectiveChannel=effectiveChannel;
          try{canvas.dataset.effectiveChannel=effectiveChannel;}catch(e){}}
        qfSpeedMark('firstFrame','rgba');
        if(requestedProof)qfSpeedMark('reconnectRecovery','same-device');
        waitNote.hidden=true;describeStop();
        // Only a verified, separately injected control session may mount these handlers.
        // Every new view asks the host for its current port and consent.
        // No input, stale gesture, control object or receipt crosses views.
        if (typeof resolveTouchPort === 'function') {
          const current=()=>active===op&&alive()&&!op.ctrl.signal.aborted&&document.visibilityState==='visible';
          const injected=resolveTouchPort(id,op.ctrl.signal);
          if(injected?.binding?.device===id){
            const touch=qfTouchClient(injected.binding,injected.port,current);
            const watch=qfWatchTouchRevocation(injected.port,injected.binding,()=>{
              if(active===op){dropResume();closeView('宿主已撤回控制，画面已关闭。','Host revoked control. The view is closed.');}
            });
            if(!current()){watch?.();return false;}
            if(watch){stopTouchWatch=watch;
              if(['tap','scroll','copy','paste'].some(touch.available))disposeTouch=qfAttachTouchControls(canvas,panel,touch,current,words);
            }
          }
        }
        if(disposeTouch)message('正在查看实时画面。操作以宿主回执为准。','Viewing live screen. Actions require a host receipt.');
        else if(proof)message('正在查看实时画面（只读，断线后自动接回原设备）。','Viewing live screen (read only, reconnects to this device).');
        else message('正在查看实时画面（只读，最多 20 秒）。','Viewing live screen (read only, up to 20 seconds).');
      }
      return true;
    },pageKey,requestedProof,chosenChannel).catch(err=> err?.name==='TypeError'||err?.name==='NetworkError'?'interrupted':'unavailable').then(result=>{
      if(active!==op)return;
      if(result==='unauthenticated')expireDirectory(
        op.frame?'登录状态已失效。画面已关闭。请点「重新检查登录」。':'登录状态已失效。没有显示画面。请点「重新检查登录」。',
        op.frame?'Sign-in expired. The view is closed. Select Check sign-in again.':'Sign-in expired. No screen was shown. Select Check sign-in again.');
      else if(result==='access-denied'){dropResume();closeView('当前账号不能查看这台设备。请刷新目录重新核对。','This account cannot view this device. Refresh the directory to check again.',{clearDirectory:true});}
      else if(result==='service-unready')closeView('查看服务暂未就绪。没有打开画面，不会自动重试。请稍后手动重新选择该设备。','The viewing service is not ready. No view was opened and there is no automatic retry. Select the device again manually later.');
      else if((result==='ended'||result==='interrupted') && recoverPaintedView(op))return;
      else if(op.frame)closeView('画面已关闭。需要时可重新查看；不会切到旧引擎。','The view is closed. You can reopen it; no legacy fallback.');
      else closeView('未收到实时首帧，未显示画面。不会自动重试；请检查网络后手动重新选择该设备。','No live first frame was received and no screen was shown. There is no automatic retry. Check your network and select the device again manually.');
    });
  }
  refresh.addEventListener('click', () => {
    if (active?.kind === 'directory')return;
    if(heldResume){
      resumeAfterDirectory=true;
      start('directory', heldResume.after, refresh, true);
    }else start('directory', null, refresh);
  });
  pageJump.addEventListener('click', () => {
    if (alive() && !pageJump.hidden && !next.hidden && !next.disabled) next.focus();
  });
  pageTop.addEventListener('click', () => { if (alive() && !pageTop.hidden && !active) status.focus(); });
  stopDirectoryWait.addEventListener('click', () => {
    const op = active;
    if (stopDirectoryWait.hidden || op?.kind !== 'directory' || !alive()) return;
    op.ctrl.abort();
    finish(op, { kind: op.selector === null || op.networkRecovery ? 'stopped-first' : 'stopped-next' });
  });
  const stopDirectoryByEscape = event => {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented ||
        stopDirectoryWait.hidden || active?.kind !== 'directory' || !alive()) return;
    event.preventDefault();
    event.stopPropagation();
    stopDirectoryWait.click();
  };
  stopDirectoryWait.setAttribute('aria-keyshortcuts', 'Escape');
  stopDirectoryWait.addEventListener('keydown', stopDirectoryByEscape);
  status.addEventListener('keydown', stopDirectoryByEscape);
  next.addEventListener('click', () => { if (!active && cursor !== null) start('directory', cursor, next); });
  return start('directory', null);
}


/* Compatibility presentation map. QFCore does not use this retired node lookup. */
let nodeMapCache = null;

function ensureNodeMap() {
  if (!nodeMapCache) nodeMapCache = { at: 0, byName: new Map(), byId: new Map(), lockDevices: [], lockStatus: 'ok', lockError: '', ambig: new Set(), lockIds: new Set() };
  return nodeMapCache;
}
function applyLockDevices(devices) {
  const nm = ensureNodeMap();
  // 第三批#20：先清旧 lock 来源条目，撤销/删除/改名后旧 id 不再残留
  (nm.lockDevices||[]).forEach(d=>{ if(nm.byName.get(d.name)===d.id) nm.byName.delete(d.name); nm.byId.delete(d.id); nm.byId.delete(bareNodeId(d.id)); });
  nm.ambig = new Set(); const nameCount = new Map();
  const list = [];
  (devices || []).forEach(d => {
    // C 线：服务端新字段直传（lockState 为权威锁状态，lockId/revision 供关闭确认弹窗冻结快照用；缺失即按 locked 布尔回落）。
    const dev = { id: String(d.id || ''), name: String(d.name || ''), owner: !!d.owner, locked: !!d.locked, component: d.component !== false,
      lockState: typeof d.lockState === 'string' ? d.lockState : (d.locked ? 'LOCKED' : 'UNLOCKED'),
      lockId: typeof d.lockId === 'string' ? d.lockId : null,
      degraded: typeof d.degraded === 'string' ? d.degraded : null,
      revision: typeof d.revision === 'number' ? d.revision : 0 };
    if (!dev.id) return;
    list.push(dev);
    if (dev.name) { nameCount.set(dev.name,(nameCount.get(dev.name)||0)+1); if(nameCount.get(dev.name)>1){ nm.ambig.add(dev.name); nm.byName.delete(dev.name);} else if(!nm.ambig.has(dev.name)) nm.byName.set(dev.name, dev.id); }
    nm.byId.set(dev.id, dev.name);
    nm.byId.set(bareNodeId(dev.id), dev.name);   /* 裸 id 键：邀请/深链等按裸 id 反查设备名 */
  });
  nm.lockDevices = list;
  nm.lockStatus = 'ok'; nm.lockError = '';
  nm.at = Date.now();
  return nm;
}
// Compatibility views that still ask for the retired directory receive a
// fresh unavailable result. The QFCore device page uses its own scoped port.
async function fetchNodeMap() {
  return { at: 0, byName: new Map(), byId: new Map(), lockDevices: [], lockStatus: 'unavailable' };
}

function invalidateNodeMap() { nodeMapCache = null; }

// Presentation only. Do not load an account theme while a cached identity is
// unconfirmed or the account is on a restricted or signed-out surface.
function currentThemeContext() {
  if (S.auth !== 'in' || !S.license || QFHooks.isRestrictedEntry() ||
      document.getElementById('shellRoot')?.hidden !== false) return null;
  return { generation: S.sessGen, entitlement: S.license.entitlement || null };
}
function notifyThemeContext(clear = false) {
  try {
    const context = clear ? null : currentThemeContext();
    window.dispatchEvent(new CustomEvent('qf:entitlement', { detail: context?.entitlement || null }));
    window.dispatchEvent(new CustomEvent('qf:theme-context', { detail: context }));
  } catch (e) {}
}
function clearAccountData() {
  clearApiKeyDelivery();
  closeProductDirectory();
  notifyThemeContext(true);
  // A body-level overlay or prior chat task outlives a hidden shell.
  try { closeAllModals(); } catch (e) {}
  if (S._chatStop) { try { S._chatStop(); } catch (e) {} S._chatStop = null; }
  try { resetNavOverlays(); } catch (e) {}   // WEB244 e5d8f54 D02 身份清理先复位抽屉/账户菜单
  renderSeq++;
  S.displayName = ''; S.isAdmin = false; S.license = null; S.points = null; S.stats = null; S.forumReady = false;
  clearMyProfile();
  invalidateNodeMap();
  try { teardownSession(true); } catch (e) {}
  try { chatResetAll(); } catch (e) {}
  try { badgeEpoch++; badgeFlight = null; badgeLastFetch = 0; setFriendBadge(-1); } catch (e) {} // WEB244 8222058
  QFStore.seedDocs({ devices: [], friends: [], chat: {} });
  QFStore.presence = {}; QFStore._devicesAt = 0;
  try { badgeEpoch++; badgeFlight = null; badgeLastFetch = 0; setFriendBadge(-1); } catch (e) {}
}

/* 会话猝死统一落点（R5）：返回是否已接管呈现 */
function sessionDied(source) {
  clearApiKeyDelivery();
  // X-01：登录态死亡时先拆会话帧（帧是 body 级 fixed 节点，藏壳不藏帧；
  // 不拆则被封/被强制下线的账号的远程中继可能继续跑，下次还可能复用旧框）。
  try { teardownSession(true); } catch (e) {}
  S.sessGen++; // DS-R49：会话结束＝登出等价落点，递增代数使其余在飞旧响应作废
  if (BanLock.suppress) return false;
  if (BanLock.state === 'expired') return true;
  if (BanLock.state === 'locked') { BanLock.toExpired('locked'); return true; }
  BanLock.toExpired('died');
  return true;
}

let _lastSessionOkAt = 0;   // WEB244 7246e0d P2-1 最近一次成功校验时刻（切前台节流）
async function checkSessionInner(silent, opts) {
  if (QF_INDEPENDENT_SIGNIN_UNWIRED) return false;
  // P1（2026-11-11）：本页内已显式登出（doLogout 置标记）后，心跳/定时器
  // 不得凭残留会话把 S.auth 翻回 'in'（cookie 若未清干净，/me 仍回 ok，
  // 致登出后状态回潮；动态桩测已证实）。冷启时本标记为 falsy，不影响
  // 启动自动恢复；新登录成功时 doLogin 清标记。
  // P1-4a（2026-11-11）：重载后内存标记已丢，持久标记同样守门。
  if (S._manualLogout || ManualLogout.is()) return false;
  const o = opts || {};
  const probe = o.probe;
  if (probe) { try { probe.gated = false; } catch (e) {} }
  const gen = S.sessGen; // DS-R49：发起时捕获身份代数，响应回来时代数已变则整单丢弃
  const me = await api('/license/api/me');
  // W-09：丢弃点只记 gen 新旧值（不记任何会话内容），便于排障时区分「丢弃」与「未返回」。
  if (gen !== S.sessGen) { try { console.debug('[qf-sess] checkSession /me 迟到丢弃：gen ' + gen + ' -> ' + S.sessGen); } catch (e) {} return S.auth === 'in'; } // DS-R49：旧代数迟到响应，不写状态、不作处置
  if (probe) {
    // A transport/upstream error says nothing about whether this user signed out.
    probe.signInUnavailable = QF_VIEW_ON && (me.status === 0 || me.status === 404 || me.status >= 500);
    probe.signInHint = me.status === 0 ? 'network' : 'service';
  }
  if (me.status === 200 && me.json && me.json.ok) {
    // 同一响应只走一条路：先 forceLogout（设备门），再 activeBan（封禁锁定）
    if (me.json.forceLogout) {
      if (probe) { try { probe.gated = true; } catch (e) {} }
      forceGate(me.json.gateCode || 'G1');
      return false;
    }
    if (probe) probe.confirmed = true;
    const previousLicense = S.license;
    const userSwitched = !!S.user && S.user !== me.json.username; // WEB244 8222058 适配：受限分支仍需换号判定（原变量已被清、引用即抛错）
    const isNewAuth = S.auth !== 'in' || S.user !== me.json.username;
    const identityChanged = S.auth === 'in' && S.user && S.user !== me.json.username;
    const nextLimit = restrictedEntry(me.json);
    const priorLimit = restrictedEntry(previousLicense);
    // Invalidate late display callbacks once on downgrade, not on each poll:
    // the same restricted account must keep its draft/renewal panel.
    const downgrade = !isNewAuth && !priorLimit && !(previousLicense && previousLicense.activeBan) &&
      !!(nextLimit || me.json.activeBan);
    if (isNewAuth || downgrade) clearAccountData();
    S.auth = 'in'; S.user = me.json.username; S.license = me.json;
    refreshSlotText(); // X2R7：权益刷新（普通↔Pro）后当前页名额文字即时跟随，不等离开重进
    if (isNewAuth || downgrade) S.sessGen++; // DS-R49：仅新建登录身份时递增；同账号周期校验不递增，防误伤在飞心跳
    const curGen = S.sessGen;
    notifyThemeContext();
    if (me.json.activeBan) {
      S.displayName = me.json.username;
      S.isAdmin = false; S.stats = null; S.points = null;
      BanLock.enter(publicAccountLimit(me.json));
      cacheSave();
      return true;
    }
    const limitedSurface = document.querySelector('#authRoot:not([hidden]) [data-restricted]');
    if (nextLimit === 'PENDING' && (limitedSurface || priorLimit)) {
      if (userSwitched) {
        // Neither the old restriction nor the incomplete new grant belongs in the new shell.
        S.auth = 'out'; S.user = null; S.license = null; Cache.clear(); clearMyProfile();
        showAuth('login', { notice: '账号已切换，请重新确认网页版资格。' });
        return false;
      }
      if (priorLimit) S.license = previousLicense;
    }
    if (nextLimit) {
      S.stats = null; S.isAdmin = false; S.points = null; S.displayName = me.json.username;
      cacheSave(); presentRestricted(S.license); return true;
    }
    const st = await api('/home/api/stats', { timeoutMs: 10000 }); // X-02：stats 只是回填展示数据，10 秒不到即用旧值，不必等 30 秒
    if (curGen !== S.sessGen) { try { console.debug('[qf-sess] checkSession /stats 迟到丢弃：gen ' + curGen + ' -> ' + S.sessGen); } catch (e) {} return S.auth === 'in'; } // DS-R49：stats 在飞期间身份已变，旧回填不写入
    _lastSessionOkAt = Date.now();   // WEB244 7246e0d P2-1
    if (st.status === 200 && st.json && st.json.ok) { S.stats = st.json; S.displayName = st.json.displayName || me.json.username; S.isAdmin = st.json.ok === true && st.json.isAdmin === true && st.json.user === S.user; }
    else { S.displayName = me.json.username; S.isAdmin = false; }
    cacheSave();
    if (limitedSurface && !waitingForColdIdentity && !BanLock.active()) {
      location.hash = '#home'; showShell();
    }
    else if (identityChanged && !waitingForColdIdentity && !BanLock.active()) { try { renderNavs(); render(); } catch (e) {} }
    return true;
  }
  if (me.status === 401 || me.status === 403) {
    const wasIn = S.auth === 'in';
    S.sessGen++; S.auth = 'out'; S.user = null; clearAccountData(); Cache.clear(); // WEB244 8222058
    if (wasIn) {
      if (!o.noDied) {
        const handled = sessionDied('session');   // 交给统一「会话已结束」落点
        if (!handled && !silent) toast('登录状态已失效，请重新登录。', 'warn');
      } else if (!silent) {
        toast('登录状态已失效，请重新登录。', 'warn');
      }
    }
    return false;
  }
  // 网络异常等：不把用户踢下线（手感规格：失败给正式提示、不崩页）
  if (!silent) toast('暂时无法确认登录状态，请稍后再试。', 'warn');
  return S.auth === 'in';
}

async function doLogin(username, password, remember) {
  if (QF_INDEPENDENT_SIGNIN_UNWIRED) return { ok: false, msg: '此独立候选未接入登录服务。' };
  const loginGen = S.sessGen;
  clearMyProfile(); // 核对 S1：新登录先清上一账号档案，防切号串号
  // 登录一律走自家登录垫片 /qf-login（与原生登录页同口径）：垫片负责登录冻结、
  // 许可门与「记住此设备」——带 qfrememberdevice 字段时给会话 cookie 补 30 天
  // 有效期并种 qfrem 标记，不带则清标记。切勿直连 /login：会绕过垫片，
  // 「记住此设备」勾了也不生效（#39 定位结论）。
  // 登录 POST 的响应体是引擎整页（约 1.5MB），拿到响应头（Cookie 已下发）即取消下载，
  // 避免在慢网络上白等整页传输；成败以 /license/api/me 的会话校验为准。
  try {
    const fields = { username, password };
    if (remember) fields.qfrememberdevice = 'on'; // 垫片按原生勾选框口径认 'on' 值
    // X-03：/qf-login 裸 fetch 加 15 秒 Abort 超时（正常登录 3 秒内回头）——
    // 弱网下登录按钮不再无限转圈；超时与网络异常统一回同文案，按钮恢复可点。
    const loginCtl = (typeof AbortController === 'function') ? new AbortController() : null;
    const loginTimer = loginCtl ? setTimeout(() => { try { loginCtl.abort(); } catch (e) {} }, 15000) : null;
    let resp;
    try {
      resp = await fetch('/qf-login', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(), signal: loginCtl ? loginCtl.signal : undefined });
    } finally { if (loginTimer) clearTimeout(loginTimer); }
    if (loginGen !== S.sessGen) return { ok: false, msg: '登录状态已变更，请重新登录。' };
    const loginResult = resp.headers.get('x-qf-login-result');
    if (resp.body) { try { await resp.body.cancel(); } catch (e) {} }
    if (resp.status === 429) {
      return { ok: false, msg: '登录请求太频繁，请稍后手动重试。此提示不代表密码错误。' };
    }
    if (resp.status === 408) {
      return { ok: false, msg: '登录请求超时，尚未确认结果。请稍后手动重试。' };
    }
    if (resp.status >= 500 && resp.status <= 599) {
      return { ok: false, msg: '登录服务暂时不可用，请稍后手动重试。无需重置密码或重新注册。' };
    }
    // 2026-10-26 热修（冻结误报）：密码正确但账号被冻结（B1 当日冻结）时，
    // 垫片回冻结提示页并带 X-QF-Login-Result: frozen——此时根本没有会话
    // 可供 /me 校验，若继续走 /me 必 401 并被误报「账号或密码不正确」。
    // 直接回冻结信号，由登录页呈现冻结提示与申诉入口（与垫片冻结弹窗同口径）。
    if (loginResult === 'frozen') return { ok: false, frozen: true };
    // 2026-10-28 热修（封禁误报）：密码正确但账号被封禁（B6/B7/B9 或永久封禁）
    // 或非 B1 冻结（B8/B10）且 MC 锁定位在身时，垫片回封禁门信号与数据。
    // 直接回 banned，由登录页画门，不再误报密码错误。
    if (loginResult === 'banned') {
      const ban = parseBanView(resp.headers.get('x-qf-ban-view'));
      return { ok: false, banned: true, ban };
    }
    // W1-3 残面（2026-10-29）：密码已验过但账号处于锁定漂移态（垫片三查无
    // 活动封禁可确认）时，垫片回 X-QF-Login-Result: locked——呈现中性提示，
    // 不再误报「账号或密码不正确」，也不冒充封禁/冻结。
    if (loginResult === 'locked') return { ok: false, locked: true };
  } catch (e) { return { ok: false, msg: '网络暂时不可用，请检查网络后重试。' }; }
  // 会话校验偶发抖动时多等一轮再判，避免把非密码原因误报成密码错误
  // （2026-10-26 热修：垫片许可门吃会话曾让 /me 必 401 并被一律误报）。
  let me = await api('/license/api/me', { timeoutMs: 8000, retry: false });
  if (!(me.status === 200 && me.json && me.json.ok) && me.status !== 401 && me.status !== 403) { await new Promise(r => setTimeout(r, 600)); me = await api('/license/api/me', { timeoutMs: 8000, retry: false }); }
  if (loginGen !== S.sessGen) return { ok: false, msg: '登录状态已变更，请重新登录。' };
  if (me.status === 200 && me.json && me.json.ok) {
    S.sessGen++; // DS-R49：主动登录成功即新身份代数，旧在飞响应作废
    clearAccountData();
    S.auth = 'in'; S.user = me.json.username; S.license = me.json;
    // P1（2026-11-11）：凭据提交的新登录成功——清本页内登出标记（恢复
    // 心跳校验），并写 freshLogin 标记供 Electron 主进程识别一次真实
    // 新登录（仅 doLogin 写；checkSession 冷启恢复与缓存恢复不写）。
    S._manualLogout = false;
    ManualLogout.clear(); // P1-4a：凭据提交的新登录成功才清持久登出标记，壳方可再出
    try { localStorage.removeItem('qfManualLogout'); } catch (e) { /* ignore */ } // 与上游会话登录页共享的手动退出标记，真实新登录后清除
    try { sessionStorage.setItem('qfShellFreshLogin', '1'); } catch (e) { /* ignore */ }
    if (me.json.forceLogout) { forceGate(me.json.gateCode || 'G1'); return { ok: false, msg: '当前设备会话已结束。' }; }
    if (me.json.activeBan) {
      S.displayName = S.user;
      BanLock.enter(publicAccountLimit(me.json));
      cacheSave();
      return { ok: true };
    }
    if (restrictedEntry(me.json)) { S.stats = null; S.isAdmin = false; S.displayName = me.json.username; cacheSave(); return { ok: true }; }
    const curGen = S.sessGen; // 批A-A1：捕获本次登录代数，stats 回填前比对（处方同 checkSession）
    const st = await api('/home/api/stats', { timeoutMs: 8000, retry: false });
    if (curGen !== S.sessGen) return { ok: false, msg: '登录状态已变更，请重新登录。' };
    if (curGen === S.sessGen && st.status === 200 && st.json && st.json.ok) { S.stats = st.json; S.displayName = st.json.displayName || S.user; S.isAdmin = st.json.ok === true && st.json.isAdmin === true && st.json.user === S.user; }
    cacheSave();
    // 登录即上报一次积分心跳（与软件端口径一致；响应含强制下线信号时立即处理）
    heartbeat();
    return { ok: true };
  }
  if (me.status === 401 || me.status === 403) return { ok: false, msg: '账号或密码不正确，请核对后重试。' };
  return { ok: false, msg: '登录未完成，请稍后再试。' };
} // 凭证静默续期校验
function forceGate(code) {
  S.sessGen++; // DS-R49：强制下线＝登出等价落点，递增代数使其余在飞旧响应作废
  try { teardownSession(true); } catch (e) {}
  BanLock.exit();
  S.auth = 'out'; S.user = null; clearAccountData(); Cache.clear();
  invalidateNodeMap(); // W1-2：强制下线即清设备映射缓存，防换账号残留
  try { if (typeof chatResetAll === 'function') chatResetAll(); } catch (e) { /* 聊天模块异常不得阻断登出 */ }
  showAuth('gate', { code: code || 'G1' });
  toast('本设备已被退出登录，请重新登录后在「我的 · 兑换 KEY」中处理激活。', 'warn');
}
async function doLogout() {
  if (QF_INDEPENDENT_SIGNIN_UNWIRED) return;
  confirmModal('退出登录', '退出后将清除本设备的登录状态，再次使用需要重新登录；「记住账号」按登录页勾选保留，仅保留账号名。', '退出登录', async () => {
    BanLock.suppress = true;
    S.sessGen++; // DS-R49：登出即身份代数变化，旧在飞响应作废
    const gen0 = S.sessGen; // 扫表 S11：本次登出的代次——8 秒竞速期间若已新登录/被强制下线，收尾不得再把新会话踢回登录页
    try { teardownSession(true); } catch (e) {} // X-01：登出请求发出前先拆会话帧，防旧帧又发心跳类请求
    // P1-4a（2026-11-11）：确认的第一时间即写持久登出标记＋内存标记——
    // 必须在 /logout 竞速之前；页面若在登出中途重载，标记已落盘，启动
    // 不复活壳、直接出登录表单。/logout 回来后下面仍会再置一次（幂等）。
    S._manualLogout = true;
    ManualLogout.set();
    try { localStorage.setItem('qfManualLogout', '1'); localStorage.removeItem('qfCredPass'); } catch (e) { /* ignore */ } // 共享退出标记：上游登录页据此不自动回填密码/不程序化提交；旧明文密码副本顺手清
    S.auth = 'out'; S.user = null; clearAccountData(); Cache.clear();
    showAuth('login', { notice: '您已退出登录。' }); // 立即落登录页，不等 /logout，旧壳不可再操作
    try {
      BanLock.exit();
      // P1（2026-11-11）：/logout 请求加 8 秒竞速——旧代码 await api('/logout')
      // 最长约 60 秒（30 秒超时×2 次重试）才放行 showAuth；若请求在 Electron
      // 拦截层挂起，登录表单迟迟不出。8 秒内无回包即放行本地登出，不再等它。
      const lo = await api('/logout', { timeoutMs: 8000, retry: false }); // WEB244 8222058：到点真 abort、不在新会话下重试
      // 批A-W1-6：结果要查——失败也照常本地登出（既定口径），仅 console.warn 留痕、用户无感（DS 门一裁定 (a)）。
      // 判失败只认网络失败/HTTP 错误：/logout 成功回的是页面而非 JSON，不能以 json.ok 判成败（偏差 DEV-1，送门二验收）。
      if (!lo || lo.networkError || lo.status === 0 || lo.status >= 400) console.warn('退出登录请求未成功，已按本地退出处理。', lo && lo.status);
    } finally {
      BanLock.suppress = false;
    }
    if (gen0 !== S.sessGen) return; // 扫表 S11：竞速期间身份已变（新登录/强制下线已接管呈现），旧登出收尾整段作废
    if (S.auth === 'in') return; // 等待期间已重新登录，不再拽回登录页
    Cache.clear();
    invalidateNodeMap(); // W1-2：主动登出即清设备映射缓存，防换账号残留
    try { if (typeof chatResetAll === 'function') chatResetAll(); } catch (e) { /* 聊天模块异常不得阻断登出 */ }
    try { badgeEpoch++; badgeFlight = null; badgeLastFetch = 0; setFriendBadge(-1); } catch (e) { /* 角标重置异常不得阻断登出 */ }
    S.auth = 'out'; S.user = null; S.displayName = ''; S.isAdmin = false; S.license = null; S.points = null; S.stats = null; clearMyProfile(); // 批A-W1-11：身份字段按 S 默认复位，防换账号残留
    // P1（2026-11-11）：本页内显式登出标记——后续心跳 checkSession 不得凭
    // 残留会话把 S.auth 翻回 'in'（见 checkSessionInner 守门）。
    S._manualLogout = true;
    if (!document.getElementById('regForm')) showAuth('login', { notice: '您已退出登录。' }); // 已进注册页不拽回
    // P1-4a（2026-11-11）兜底改多轮＋真可见性判定：单次 2 秒兜底在 r4 未生效。
    // 表单即便在 DOM 内、authRoot 未 hidden，仍可能因视图层问题不可见；仅判
    // !f/!a/a.hidden 会漏掉“在 DOM 但零尺寸/不可见”的情形。2 秒与 5 秒各查
    // 一次：仍为已登出（S.auth==='out'，防 5 秒内快速重登被冲回登录页）且
    // 表单不存在、authRoot 仍 hidden、或表单零尺寸/display:none/
    // visibility:hidden 即重切一次。
    [2000, 5000].forEach((ms) => {
      setTimeout(() => {
        try {
          if (S.auth !== 'out') return;
          const f = document.getElementById('loginForm') || document.getElementById('regForm') || document.querySelector('#authRoot form');
          const a = document.getElementById('authRoot');
          let vis = false;
          if (f && a && !a.hidden) {
            const r = f.getBoundingClientRect();
            const cs = window.getComputedStyle ? window.getComputedStyle(f) : null;
            vis = r.width > 0 && r.height > 0 && (!cs || (cs.display !== 'none' && cs.visibility !== 'hidden'));
          }
          if (!vis && !document.querySelector('#authRoot form')) showAuth('login', { notice: '您已退出登录。' });
        } catch (e) { /* ignore */ }
      }, ms);
    });
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // WEB244 e5d8f54 M03：一次 Escape 只关最上层。弹窗 > 账户菜单 > 抽屉；会话浮层打开时交会话监听处理。
  if (_modalStack.length) {
    e.preventDefault(); e.stopImmediatePropagation();
    if (!_modalStack[_modalStack.length - 1].busy) closeModal();
    return;
  }
  if (typeof Sess !== 'undefined' && Sess.active && Sess._anySheetOpen && Sess._anySheetOpen()) return;
  const m = $('#acctMenu');
  if (m && m.classList.contains('open')) { e.preventDefault(); closeAcctMenu(true); return; }
  if (drawerOpen) { e.preventDefault(); setDrawer(false); }
});

/* ---------------- 路由（同框切换，不整页刷新） ---------------- */
const Views = {};
let renderSeq = 0;
/* UX-KA 返回状态：路由栈 + 每路由滚动/筛选快照（仅内存，换号随页刷新自然清）。
   快照只收 select 与搜索/筛选类输入，不碰密码/文件/正文草稿。 */
const _navStack = [];
const _routeState = new Map();
let _renderedKey = null;
const _routeKey = (r) => r.name + (r.param ? '/' + r.param : '');
function _saveRouteState() {
  if (!_renderedKey) return;
  const view = $('#view'); const fields = {};
  if (view) view.querySelectorAll('select[id],input[id]').forEach(el => {
    const t = (el.type || '').toLowerCase();
    const filterLike = el.tagName === 'SELECT' || t === 'search' ||
      ((t === 'text' || t === '') && /search|filter|keyword|搜索|筛选|关键词/i.test((el.id || '') + ' ' + (el.placeholder || '')));
    if (filterLike) fields[el.id] = el.value;
  });
  _routeState.set(_renderedKey, { scrollY: window.scrollY || 0, fields });
  if (_routeState.size > 30) _routeState.delete(_routeState.keys().next().value);
}
function _restoreRouteState(key) {
  const st = _routeState.get(key); if (!st) return false;
  const view = $('#view');
  if (view) Object.keys(st.fields || {}).forEach(id => {
    const el = document.getElementById(id);
    if (el && view.contains(el) && el.value !== st.fields[id]) {
      el.value = st.fields[id];
      try { el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); } catch (e) {}
    }
  });
  const y = st.scrollY || 0;
  window.scrollTo(0, y);
  const restoredY = window.scrollY, restoredFocus = document.activeElement, paint = renderSeq;
  // A taller list may allow the saved position on the next paint, but do
  // not override a new render, a scroll by the reader, or an explicit focus move.
  requestAnimationFrame(() => {
    if (_renderedKey === key && renderSeq === paint &&
        window.scrollY === restoredY && document.activeElement === restoredFocus &&
        restoredY !== y) window.scrollTo(0, y);
  });
  return true;
}
function navigate(name, param, opts) {
  if (typeof drawerOpen !== 'undefined' && drawerOpen) setDrawer(false); // 站长令：抽屉点功能后自动收起
  const target = '#' + name + (param ? '/' + encodeURIComponent(param) : '');
  if (location.hash === target && !(opts && opts.force)) {
    // UX-KA 同路由连点不重建：已渲染同路由只回顶部，不重发请求不丢筛选/草稿；
    // 视图为空（首渲未完成/失败）才补渲。需强制刷新走 render()/opts.force。
    const view = $('#view');
    if (_renderedKey === _routeKey(parseRoute()) && view && view.children.length) { window.scrollTo(0, 0); return; }
    render(); return;
  }
  _saveRouteState();
  if (location.hash === target) { render(); return; }   // force 同路由：hash 不变不触发 hashchange，手动重渲
  location.hash = target;
}
function parseRoute() {
  const h = (location.hash || '#home').slice(1);
  const [name, param] = h.split('/');
  let decodedParam = null;
  if (param) {
    try { decodedParam = decodeURIComponent(param); }
    catch (e) { decodedParam = null; } // 批A-W1-9：畸形编码按无参处理，不抛 URIError 中断渲染（DS 门一裁定）
  }
  return { name: name || 'home', param: decodedParam };
}
let waitingForColdIdentity = false;
async function render() {
  if (waitingForColdIdentity || S.auth !== 'in' || document.getElementById('shellRoot')?.hidden) return;
  if (BanLock.active()) return;   // 锁定 / 会话已结束呈现期间不得渲回主壳
  if (S.auth === 'in' && presentRestricted(S.license)) return;
  stopFileReplay();
  const seq = ++renderSeq;
  clearApiKeyDelivery();
  closeProductDirectory();
  S.route = parseRoute();
  if (!Views[S.route.name]) {   // WEB244 7246e0d P3-2 未知 hash 归一为 #home，URL 回正
    try { history.replaceState(null, '', '#home'); } catch (e) { location.hash = '#home'; }
    S.route = { name: 'home', param: null };
  }
  if (S.route.name !== 'session') teardownSession();   // 离开会话路由即拆会话（定时器/监听/预热收编框归位）
  else if (Sess.active && Sess.root && document.contains(Sess.root) && (S.route.param === Sess.name || S.route.param === Sess.nodeid)) return;   // 同会话重复渲染（返回链复位 URL 等）跳过，不重建
  if (S.route.name !== 'forum' && S.route.name !== 'post') { forumListMemo = null; forumMemoArmed = false; }
  if (S._chatStop) { try { S._chatStop(); } catch (e) {} S._chatStop = null; }
  // UX-KA 返回判定：新路由 == 栈顶前一位即返回（浏览器后退/页内返回钮同口径），恢复其滚动/筛选
  const _key = _routeKey(S.route);
  const _leavingFeedback = _key === 'profile' && _renderedKey === 'feedback';
  const _isBack = _key !== _renderedKey && _navStack.length >= 2 && _navStack[_navStack.length - 2] === _key;
  if (_key !== _renderedKey) {
    if (_renderedKey) _saveRouteState();
    if (_isBack) _navStack.pop();
    else if (_navStack[_navStack.length - 1] !== _key) { _navStack.push(_key); if (_navStack.length > 30) _navStack.shift(); }
  }
  _renderedKey = _key;
  applyRouteTitle(S.route.name);
  renderNavs();
  const view = $('#view');
  /* F-W3 返工：会话路由单独走 crossfade（B §3.1 D2/E-C）；先摘后挂＋强制回流，同会话切参也重启动画；非会话路由摘掉后回到导航 D3/E-S x+12 */
  view.classList.remove('view-session');
  void view.offsetWidth;
  if (S.route.name === 'session') view.classList.add('view-session');
  const fn = Views[S.route.name] || Views.home;
  const _feedbackFocus = _leavingFeedback &&
    (document.activeElement === document.body || view.contains(document.activeElement));
  view.innerHTML = '';
  try { await fn(view, S.route.param, seq); }
  catch (e) { if (seq === renderSeq) view.innerHTML = stateBox('页面加载失败', '页面组件出现异常，请重新加载。', true), bindRetry(view, render); }
  if (seq === renderSeq) {
    // UX-KA 返回恢复（论坛 memo 武装时让它自己的恢复生效，不双恢复打架）；前进/刷新回顶部
    const _forumMemo = S.route.name === 'forum' && typeof forumMemoArmed !== 'undefined' && forumMemoArmed;
    if (!(_isBack && !_forumMemo && _restoreRouteState(_key))) window.scrollTo(0, 0);
    // Both Back and the in-view return should lead to the original action,
    // without taking focus from an unrelated control the user is operating.
    if (_feedbackFocus && document.visibilityState === 'visible' && document.activeElement === document.body) {
      const opener = view.querySelector('#pfSec [data-action="feedback"]');
      opener?.focus({preventScroll:true});
      opener?.scrollIntoView({block:'nearest'});
    }
  }
  refreshFriendBadge(false).catch(() => {});
}
window.addEventListener('hashchange', render);
// 跨标签换账号/登出：其他标签写登出标记或清缓存时，本页立即复查并重绘，不静默切身份
window.addEventListener('storage', (e) => {
  if (!e || (e.key !== 'qf-console-manual-logout' && e.key !== 'qf-console-cache')) return;
  closeProductDirectory();
  if (ManualLogout.is()) {
    if (S.auth === 'in') { S.sessGen++; S.auth = 'out'; S.user = null; clearAccountData(); Cache.clear(); showAuth('login', { notice: '您已退出登录。' }); }
    return;
  }
  if (S.auth === 'in') checkSession(true).then(() => { if (S.auth === 'in' && !BanLock.active() && !QFHooks.isRestrictedEntry()) { renderNavs(); render(); } }).catch(() => {});
});

/* ---------------- 壳与未登录区切换 ---------------- */
function showShell() {
  if (QF_INDEPENDENT_SIGNIN_UNWIRED) return;
  if (BanLock.active()) return;   // 防止 showShell 掀掉锁定界面的 authRoot
  // P1-4a（2026-11-11）：手动登出后（内存或持久标记在），任何路径不得把
  // 壳翻回来——须等一次真实新登录清标记后才能进壳；此处直接出登录表单，
  // 不留空白页。
  if (S._manualLogout || ManualLogout.is()) { showAuth('login', { notice: '您已退出登录。' }); return; }
  if (waitingForColdIdentity || S.auth !== 'in' || presentRestricted(S.license)) return;
  resetNavOverlays();   // WEB244 e5d8f54 D02 进壳恒从抽屉关闭开始
  $('#authRoot').hidden = true;
  $('#authRoot').replaceChildren();
  $('#authRoot').removeAttribute('data-login-limited');
  $('#shellRoot').hidden = false;
  notifyThemeContext();
  var _bf = document.getElementById('bootFail'); if (_bf) _bf.style.display = 'none';   // W4-2 启动兜底隐藏（内联脚本被拦截时的双保险）
  if (!location.hash) location.hash = '#home';
  render();
}
const SIGN_IN_RECHECK_FOCUS = 'qfSignInRecheckFocusAt';
let returnSignInRetryFocus = (() => {
  // Per-history-entry UI hint only. Consume on reload even if sign-in recovers.
  try {
    const state = history.state;
    if (!state || !Object.hasOwn(state, SIGN_IN_RECHECK_FOCUS)) return false;
    const stamp = state[SIGN_IN_RECHECK_FOCUS];
    const rest = { ...state };
    delete rest[SIGN_IN_RECHECK_FOCUS];
    history.replaceState(rest, '');
    const age = Date.now() - stamp;
    return performance.getEntriesByType('navigation')[0]?.type === 'reload' &&
      Number.isFinite(stamp) && age >= 0 && age <= 30000;
  } catch (_) { return false; }
})();
const AUTH_RECOVERY_GUIDE_URL = 'https://qfremote.top/help/#account-recovery';
const LOGIN_SERVICE_GUIDE_URL = 'https://qfremote.top/help/#login-service-unavailable';
const AUTH_FEEDBACK_GUIDE_URL = 'https://qfremote.top/help/#contact';
const FEEDBACK_CHECKLIST_URL = 'https://qfremote.top/help/#feedback-privacy-checklist';
function authFeedbackChecklistLink() {
  return `<a class="txtlink auth-feedback" href="${FEEDBACK_CHECKLIST_URL}" target="_blank" rel="noopener noreferrer" aria-describedby="auth-feedback-note">查看反馈资料与脱敏清单</a>`;
}
const WEB_BUILD_RECHECK_NOTE = '需要重新核对时，先保存输入并结束当前会话，再手动刷新一次。仍看不到就记录“未读取”，不用清空浏览器数据。';
function feedbackWebBuildField(id) {
  return `<div class="field">
    ${WEB_CLIENT_ASSET_ID ? `<label for="${id}">当前网页构建标识</label>
      <input id="${id}" type="text" value="${esc(WEB_CLIENT_ASSET_ID)}" readonly autocomplete="off" aria-describedby="${id}Note">`
      : `<p class="text-sub">当前网页构建标识：未读取。</p>
      <p class="text-sub">${WEB_BUILD_RECHECK_NOTE}</p>`}
    <p class="text-sub" id="${id}Note">这是当前网页的构建标识，不是电脑或手机的安装版本。选中标识不会复制或提交；未读取时不要用官网发布版本替代。</p>
  </div>`;
}
function authFeedbackWebBuild() {
  return `<details id="auth-web-build" class="qf-directory-manual-help">
    <summary>查看当前网页构建标识</summary>
    ${feedbackWebBuildField('qfAuthFeedbackBuild')}
    <button class="btn sm ghost task-action--quiet" type="button" id="auth-web-build-close">收起网页构建标识</button>
  </details>`;
}
function wireFeedbackWebBuild(root, id) {
  const field = root.querySelector('#' + id);
  field?.addEventListener('focus', () => field.select());
}
function wireAuthDisclosureClose(root, disclosureId, closeId) {
  const disclosure = root.querySelector('#' + disclosureId);
  const summary = disclosure?.querySelector('summary');
  disclosure?.querySelector('#' + closeId)?.addEventListener('click', () => {
    if (!disclosure.open) return;
    disclosure.open = false;
    summary?.focus();
  });
}
function wireAuthFeedbackWebBuild(root) {
  wireFeedbackWebBuild(root, 'qfAuthFeedbackBuild');
  wireAuthDisclosureClose(root, 'auth-web-build', 'auth-web-build-close');
}
function authPublicAddresses({includeFeedback = false, loginUnavailable = false} = {}) {
  const field = (id, label, url) => `<label for="${id}">${label}</label>
    <input id="${id}" type="text" value="${url}" readonly autocomplete="off" aria-describedby="auth-address-note">`;
  return `<details id="auth-public-addresses" class="qf-directory-manual-help">
    <summary>手动查看官网帮助地址</summary>
    <p class="hint" id="auth-address-note">如果新标签页没打开，可复制地址在浏览器中手动打开。不提交反馈，也不会重置密码。</p>
    ${loginUnavailable
      ? field('auth-service-address', '官网登录服务排查地址', LOGIN_SERVICE_GUIDE_URL)
      : field('auth-recovery-address', '官网账号恢复说明地址', AUTH_RECOVERY_GUIDE_URL)}
    ${includeFeedback ? field('auth-feedback-address', '官网反馈说明地址', AUTH_FEEDBACK_GUIDE_URL) : ''}
    ${includeFeedback || loginUnavailable ? field('auth-feedback-checklist-address', '官网反馈脱敏清单地址', FEEDBACK_CHECKLIST_URL) : ''}
    <button class="btn sm ghost task-action--quiet" type="button" id="auth-public-addresses-close">收起官网帮助地址</button>
  </details>`;
}
function wireAuthPublicAddresses(root) {
  for (const field of root.querySelectorAll('#auth-public-addresses input[readonly]')) {
    field.addEventListener('focus', () => field.select());
  }
  wireAuthDisclosureClose(root, 'auth-public-addresses', 'auth-public-addresses-close');
}
window.addEventListener('online', () => {
  if (navigator.onLine === false) return;
  const root = $('#authRoot');
  if (!root || root.hidden) return;
  for (const [formId, prefix, action] of [['loginForm', 'li', '登录'], ['regForm', 'rg', '提交注册']]) {
    const form = $('#' + formId, root);
    if (!form) continue;
    const error = $('#' + prefix + '-err', form);
    const status = $('#' + prefix + '-status', form);
    if (!error || error.hidden || error.dataset.offlineSubmit !== 'true' || !status) continue;
    delete error.dataset.offlineSubmit;
    error.hidden = true;
    status.textContent = '网络已恢复连接，可以手动' + action + '。';
  }
});
function showAuth(kind, extra) {
  // The standalone artifact has no account issuer. Do not solicit
  // credentials for the shared site's compatibility handler.
  if (QF_INDEPENDENT_SIGNIN_UNWIRED) kind = 'login-unavailable';
  concealProfileKey();
  resetNavOverlays();   // WEB244 e5d8f54 D02 壳隐藏即复位抽屉/遮罩/body 类/焦点状态
  $('#shellRoot').hidden = true;
  notifyThemeContext(true);
  const root = $('#authRoot');
  root.hidden = false;
  var _bf = document.getElementById('bootFail'); if (_bf) _bf.style.display = 'none';   // W4-2 启动兜底隐藏（内联脚本被拦截时的双保险）
  if (kind === 'register') return Views.register(root, extra);
  if (kind === 'gate') return Views.gate(root, extra);
  if (kind === 'login-unavailable') {
    root.innerHTML = `<div class="authwrap"><div class="auth">${brandBlock()}
      <h1>暂时无法登录</h1>
      <p class="psub" role="status">${QF_INDEPENDENT_SIGNIN_UNWIRED ? '此独立候选未接入登录服务，不会收集账号或密码。可查看帮助，或重新检查是否已有会话。' : extra?.hint === 'network' ? '暂时连不上登录服务，请检查网络后重试。此时无需输入账号或密码。' : '登录服务暂不可用，请稍后重新检查。此时无需输入账号或密码。'}</p>
      ${QF_INDEPENDENT_SIGNIN_UNWIRED ? '<p class="hint" id="auth-independent-boundary">此预览不接收账号或密码，不能在这里登录或注册。重新检查仅核对已有会话，不会打开控制台。</p>' : ''}
      <button type="button" class="btn block task-action--primary" id="qf-recheck-sign-in">重新检查登录</button>
      ${QF_INDEPENDENT_SIGNIN_UNWIRED ? '<button type="button" class="btn block ghost task-action--outline" id="qf-stop-sign-in-check" aria-keyshortcuts="Escape" hidden>停止等待登录核验</button>' : ''}
      <div class="authlinks"><a href="${LOGIN_SERVICE_GUIDE_URL}" target="_blank" rel="noopener noreferrer">查看登录服务排查说明</a></div>
      <p class="hint">登录服务不可用不等于密码错误，不用重新注册或重置密码。说明页不收集账号或密码。</p>
      ${authFeedbackChecklistLink()}
      <p class="hint" id="auth-feedback-note">说明在新标签页打开，不会提交反馈。公开论坛不能代替私密反馈；不要发账号、订单凭证或完整密钥。截图非必需；确有需要时，先遮住账号、设备编号和远程画面。另存处理后的副本，重新打开确认只剩相关提示；不要发送原图。无法确认截图已脱敏时，改用文字描述，不附图。</p>
      ${authPublicAddresses({loginUnavailable:true})}
      ${authFeedbackWebBuild()}
    </div></div>`;
    wireAuthPublicAddresses(root);
    wireAuthFeedbackWebBuild(root);
    const retry = $('#qf-recheck-sign-in', root);
    const restore = returnSignInRetryFocus;
    returnSignInRetryFocus = false;
    if (restore && document.visibilityState === 'visible' && document.activeElement === document.body) {
      retry.focus({ preventScroll: true });
    }
    const stopCheck = $('#qf-stop-sign-in-check', root);
    let pendingStatus = null;
    const finishStatus = (attempt, message) => {
      if (pendingStatus !== attempt) return;
      pendingStatus = null;
      clearTimeout(attempt.timer);
      if (!retry.isConnected) return;
      const restoreFocus = document.activeElement === stopCheck && document.visibilityState === 'visible';
      retry.removeAttribute('aria-disabled');
      stopCheck.hidden = true;
      attempt.status.textContent = message;
      if (restoreFocus) retry.focus({ preventScroll: true });
    };
    const abandonStatus = message => {
      const attempt = pendingStatus;
      if (!attempt) return;
      attempt.controller.abort();
      finishStatus(attempt, message);
    };
    if (stopCheck) {
      const stopWaiting = () => abandonStatus(
        '已停止等待登录核验。没有提交账号或密码，可手动重新检查。'
      );
      stopCheck.onclick = stopWaiting;
      const stopOnEscape = event => {
        if (event.key !== 'Escape' || event.isComposing || !pendingStatus) return;
        event.preventDefault();
        stopWaiting();
      };
      // Keep Escape local to the check controls, never intercept it in help fields.
      retry.addEventListener('keydown', stopOnEscape);
      stopCheck.addEventListener('keydown', stopOnEscape);
    }
    retry.onclick = async event => {
      if (pendingStatus) return;
      const status = root.querySelector('.psub[role="status"]');
      if (!status) return;
      const offline = '网络未连接。请联网后手动点“重新检查登录”，无需输入账号或密码。';
      if (navigator.onLine === false) {
        // Keep the current help and its focus, rather than reloading offline.
        status.textContent = offline;
        return;
      }
      if (QF_INDEPENDENT_SIGNIN_UNWIRED) {
        const attempt = { controller: new AbortController(), status, timer: null };
        pendingStatus = attempt;
        retry.setAttribute('aria-disabled', 'true');
        stopCheck.hidden = false;
        status.textContent = '正在核验现有会话，不会提交账号或密码。焦点在核验按钮上时，可以按 Esc 停止等待。';
        attempt.timer = setTimeout(() => abandonStatus(
          '核验现有会话超时。请检查网络后手动重新检查，不需要输入账号或密码。'
        ), 5000);
        const result = await qfPostProduct('signin-status', null, attempt.controller.signal);
        // A status receipt does not provide identity or entitlements for the shared shell.
        finishStatus(attempt, result.kind === 'verified-status-only' ?
          '已核验现有会话。此独立候选仍未开放账户页面或设备目录。' :
          result.kind === 'unauthenticated' ? '没有可核验的现有会话。此独立候选不能登录或注册。' :
          navigator.onLine === false ? offline : '暂时无法核验现有会话。此独立候选不能登录或注册。');
        return;
      }
      if (event.detail === 0 && document.activeElement === retry) {
        try {
          const state = history.state;
          if (state === null || (typeof state === 'object' && !Array.isArray(state))) {
            history.replaceState({ ...state, [SIGN_IN_RECHECK_FOCUS]: Date.now() }, '');
          }
        } catch (_) { /* retry still works when history state is unavailable */ }
      }
      location.reload();
    };
    return;
  }
  const lp = Views.login(root, extra);
  if (parseRoute().name === 'appeal') authTool(root, 'appeal');
  return lp;
}

/* ================= 未登录区 ================= */
/* UX-05 深链接（移植自 2.4.4 260ce7b，站长 2026-12-12 批准）：冷启动带明确业务
   hash 时登录后恢复目标；无 hash/未知/未登录页仍落首页。只认 Views 注册表内
   业务路由，参数原样保留。捕获于脚本求值期，校验延迟到落点时（Views 已齐）。 */
const _DEEP_EXCLUDE = { home: 1, login: 1, register: 1, gate: 1 };
let _pendingDeepLink = (() => {
  const h = location.hash || '';
  const name = h.slice(1).split('/')[0];
  return (name && !_DEEP_EXCLUDE[name]) ? h : null;
})();
function _takeDeepLink(firstDevice = false) {
  const h = _pendingDeepLink; _pendingDeepLink = null;
  if (!h) return firstDevice ? '#devices' : '#home';
  const name = h.slice(1).split('/')[0];
  return (Views && typeof Views[name] === 'function') ? h : firstDevice ? '#devices' : '#home';
}
function _landAfterLogin(firstDevice = false) {
  const target = _takeDeepLink(firstDevice);
  if (firstDevice && target === '#devices') {
    // This first paint is already explicit in showShell; don't queue a second
    // hashchange paint that restarts the directory check.
    try { history.replaceState(history.state, '', target); }
    catch (_) { location.hash = target; }
  } else location.hash = target;
  showShell();
}

Views.login = function (root, extra) {
  if (QF_INDEPENDENT_SIGNIN_UNWIRED) return showAuth('login-unavailable');
  extra = extra || {};
  root.innerHTML = `<div class="authwrap"><div class="auth">${brandBlock()}
    <h1>登录 QFRemote</h1><p class="psub">使用您的账号和密码登录</p>
    ${extra.notice ? `<div class="note blue">${esc(extra.notice)}</div>` : ''}
    <form id="loginForm">
      <div class="field"><label for="li-user">账号</label><input id="li-user" autocomplete="username" placeholder="请输入账号"></div>
      <div class="field"><label for="li-pass">密码</label><input id="li-pass" type="password" autocomplete="current-password" placeholder="请输入密码"><p class="ferr" id="li-err" role="alert" hidden></p></div>
      <label class="check-row check-row-m46 fs-13x5"><input type="checkbox" id="li-rem">记住此设备（30 天内免登录）</label>
      <label class="check-row check-row-m014 fs-13x5"><input type="checkbox" id="li-save">记住账号（下次打开自动填充账号，密码每次手动输入）</label>
      <p id="li-status" class="hint" role="status"></p>
      <button class="btn block task-action--primary" id="li-btn" type="submit">登录</button>
    </form>
    <div id="li-freeze" hidden></div>
    <div class="authlinks">${API_MANUAL_LINK()}<a href="#go-register" data-act="go-register">注册新账号</a><a href="${AUTH_RECOVERY_GUIDE_URL}" target="_blank" rel="noopener noreferrer">查看账号恢复说明</a></div>
    ${API_MANUAL_RESULT()}
    <div class="note blue" data-login-guide>如账号受限，可查看状态、申诉或联系客服。试用或密钥到期后，请按页面提示办理。</div>
    <div id="authTools"></div>
    <button class="kf-btn auth-support-action" data-act="go-support" aria-controls="authTools" aria-expanded="false"><span class="tile" aria-hidden="true">${ic('headset')}</span><span class="auth-support-text"><span>智能客服</span><small>未登录也可咨询</small></span><span class="chev" aria-hidden="true">${ic('chevR')}</span></button>
    <button class="btn block mt-12 task-action--quiet" data-act="go-purchase" aria-controls="authTools" aria-expanded="false">购买密钥</button>
    <button class="txtlink" data-act="go-status" aria-controls="authTools" aria-expanded="false">查询密钥</button>
    <button class="txtlink" data-act="go-rebind" aria-controls="authTools" aria-expanded="false">申诉换绑设备</button>
    <a class="txtlink auth-feedback" href="${AUTH_FEEDBACK_GUIDE_URL}" target="_blank" rel="noopener noreferrer" aria-describedby="auth-feedback-note">查看官方反馈说明</a>
    ${authFeedbackChecklistLink()}
    <p class="hint" id="auth-feedback-note">官网反馈表单暂未开放。说明在新标签页打开，不会提交反馈。公开论坛不能代替私密反馈；不要发账号、订单凭证或完整密钥。截图非必需；确有需要时，先遮住账号、设备编号和远程画面。另存处理后的副本，重新打开确认只剩相关提示；不要发送原图。无法确认截图已脱敏时，改用文字描述，不附图。</p>
    ${authPublicAddresses({includeFeedback:true})}
    ${authFeedbackWebBuild()}
    <div class="foot">勾选「记住此设备」后，登录状态将在本设备保留 30 天</div>
  </div></div>`;
  // #39：恢复两个勾选框的上次状态；存有账号时只回填账号，密码框永不回填（严-1）
  bindApiManualLinks(root);
  wireAuthPublicAddresses(root);
  wireAuthFeedbackWebBuild(root);
  const savedAccount = SavedCred.load(); // WEB244 8222058：无条件读一次，旧记录里的密码当场洗掉
  const prefs0 = LoginPrefs.load();
  $('#li-rem', root).checked = prefs0.rem !== false;
  $('#li-save', root).checked = !!prefs0.saveCred;
  const fromRegistration = extra.registrationLoginName;
  if (typeof fromRegistration === 'string' && /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d]{8,32}$/.test(fromRegistration)) {
    // Fill this login form only. Do not update the saved account or carry a password.
    $('#li-user', root).value = fromRegistration;
  } else if (prefs0.saveCred && savedAccount) $('#li-user', root).value = savedAccount.u || '';
  $('#li-user', root).addEventListener('input', () => {
    if (!root.hasAttribute('data-login-limited')) return;
    root.removeAttribute('data-login-limited');
    root.querySelectorAll('[data-hidden-on-denial]').forEach(el => {
      el.hidden = false; el.removeAttribute('data-hidden-on-denial');
    });
    const area = $('#li-freeze', root); area.hidden = true; area.innerHTML = '';
    $('#authTools', root).innerHTML = '';
    $('#li-pass', root).value = '';
  });
  const form = $('#loginForm', root);
  const err = $('#li-err', root);
  let missingField = null;
  let submitting = false;
  const clearMissingField = () => {
    if (!missingField) return;
    missingField.removeAttribute('aria-invalid');
    missingField.removeAttribute('aria-errormessage');
    missingField = null;
    err.hidden = true;
  };
  form.addEventListener('input', ({ target }) => {
    if (target === missingField) clearMissingField();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submitting) return;
    const btn = $('#li-btn', root); const fz = $('#li-freeze', root);
    const nameField = $('#li-user', root), passwordField = $('#li-pass', root);
    clearMissingField();
    err.hidden = true;
    delete err.dataset.offlineSubmit;
    const status = $('#li-status', root);
    if (status) status.textContent = '';
    const uname = nameField.value.trim();
    if (!uname || !passwordField.value) {
      missingField = !uname ? nameField : passwordField;
      err.textContent = !uname ? '请输入账号。' : '请输入密码。';
      err.hidden = false;
      missingField.setAttribute('aria-invalid', 'true');
      missingField.setAttribute('aria-errormessage', 'li-err');
      missingField.focus();
      return;
    }
    if (navigator.onLine === false) {
      err.dataset.offlineSubmit = 'true';
      err.textContent = '网络未连接，未发送登录请求。恢复网络后请手动登录。';
      err.hidden = false;
      return;
    }
    const remField = $('#li-rem', root), saveField = $('#li-save', root);
    const remChecked = remField.checked, saveChecked = saveField.checked;
    const enteredPassword = passwordField.value;
    const entrances = Array.from(root.querySelectorAll('[data-act]'));
    const setPending = (pending) => {
      submitting = pending;
      btn.disabled = pending;
      btn.textContent = pending ? '登录中…' : '登录';
      nameField.readOnly = passwordField.readOnly = pending;
      remField.disabled = saveField.disabled = pending;
      if (status) status.textContent = pending ? '正在验证当前账号，请稍候。' : '';
      entrances.forEach(el => {
        el.style.pointerEvents = pending ? 'none' : '';
        el.style.opacity = pending ? '.5' : '';
        if (pending) el.setAttribute('aria-disabled', 'true');
        else el.removeAttribute('aria-disabled');
      });
    };
    const submitHadFocus = document.activeElement === btn;
    setPending(true);
    let r;
    try { r = await doLogin(uname, enteredPassword, remChecked); }
    catch (e) { r = { ok: false, msg: '登录未完成，请稍后再试。' }; }
    finally { setPending(false); }
    if (!root.isConnected || !document.getElementById('loginForm')) { if (r.ok) { location.hash = '#home'; showShell(); } return; }
    if (r.ok) {
      LoginPrefs.save({ rem: remChecked, saveCred: saveChecked });
      if (saveChecked) SavedCred.save(uname); else SavedCred.clear();
    }
    if (r.ok) {
      if (BanLock.active() || presentRestricted(S.license)) return;
      // Onboarding hint is page-local and must match the submitted AND verified
      // account. It only selects a landing page after the existing access gate.
      const setupAccount = extra.firstDeviceAccount;
      const firstDevice = QF_VIEW_ON && !S.isAdmin && typeof setupAccount === 'string' &&
        setupAccount.toLowerCase() === uname.toLowerCase() &&
        typeof S.user === 'string' && S.user.toLowerCase() === uname.toLowerCase();
      _landAfterLogin(firstDevice);
      toast('登录成功，欢迎回来。', 'ok');
    } else if (r.frozen && fz) {
      limitDeniedLogin(root);
      // 账号冻结提示（与垫片冻结弹窗同口径）：写明原因＋申诉入口＋客服指引，
      // 不再让冻结被误显示成「账号或密码不正确」。
      fz.innerHTML = '<div class="note err account-restriction" role="alert">账号今日已冻结，今日无法继续登录。</div>'
        + '<button class="btn block mt-10" id="li-appeal" type="button">提交申诉</button>'
        + '<p class="hint mt-8">也可以先咨询<a href="#" id="li-fz-support">智能客服</a>，或在客服中申请转人工。</p>';
      fz.hidden = false;
      $('#li-appeal', root).onclick = () => { authTool(root, 'appeal', { user: uname }); const tb = $('#authTools', root); if (tb) tb.scrollIntoView({ block: 'nearest' }); };
      const sup = $('#li-fz-support', root);
      if (sup) sup.onclick = (ev) => { ev.preventDefault(); authTool(root, 'support', {trigger: ev.currentTarget}); };
    } else if (r.locked && fz) {
      limitDeniedLogin(root);
      // W1-3：锁定漂移态中性提示（不写封禁/冻结、不露内部原因），给申诉与客服入口。
      fz.innerHTML = '<div class="note err account-restriction" role="alert">该账号当前暂时无法登录。</div>'
        + '<div class="hint mt-4">可能是账号状态异常，请稍后再试。</div>'
        + '<button class="btn block mt-10" id="li-lock-appeal" type="button">提交申诉</button>'
        + '<p class="hint mt-8">也可以先咨询<a href="#" id="li-lock-support">智能客服</a>，或在客服中申请转人工。</p>';
      fz.hidden = false;
      $('#li-lock-appeal', root).onclick = () => { authTool(root, 'appeal', { user: uname }); const tb = $('#authTools', root); if (tb) tb.scrollIntoView({ block: 'nearest' }); };
      const lsup = $('#li-lock-support', root);
      if (lsup) lsup.onclick = (ev) => { ev.preventDefault(); authTool(root, 'support', {trigger: ev.currentTarget}); };
    } else if (r.banned && fz) {
      limitDeniedLogin(root);
      // 2026-10-28 热修（封禁误报）：账号被封禁或非 B1 冻结且密码正确时，
      // 此分支无登录会话。仅展示垫片确认的类型和时间，不推断事由。
      const b = r.ban || {};
      const heading = b.permanent ? '账号已被永久封禁' :
        (b.mode === 'frozen' ? '账号已被冻结' : b.mode === 'banned' ? '账号已被封禁' : '账号暂时受限');
      const dateStr = !b.permanent && Number.isFinite(b.endsAt) && b.endsAt > 0 ? fmtDate(b.endsAt) : '';
      fz.innerHTML = '<div class="note err account-restriction" role="alert">' + esc(heading)
        + (dateStr && dateStr !== '—' ? '，预计于 ' + esc(dateStr) + ' 解除。' : '') + '</div>'
        + '<div class="hint mt-8">如您认为该处理存在疑问，可提交申诉或联系智能客服。</div>'
        + '<button class="btn block mt-10" id="li-ban-appeal" type="button">提交申诉</button>'
        + '<p class="hint mt-8">也可以先咨询<a href="#" id="li-ban-support">智能客服</a>，或在客服中申请转人工。'
        + '</p>';
      fz.hidden = false;
      $('#li-ban-appeal', root).onclick = () => { authTool(root, 'appeal', { user: uname }); const tb = $('#authTools', root); if (tb) tb.scrollIntoView({ block: 'nearest' }); };
      const sup = $('#li-ban-support', root);
      if (sup) sup.onclick = (ev) => { ev.preventDefault(); authTool(root, 'support', {trigger: ev.currentTarget}); };
    } else {
      err.textContent = typeof r.msg === 'string' && r.msg.trim() ? r.msg : '登录未完成，请稍后再试。';
      err.hidden = false;
      // Disabling the focused submit button can move focus to the page body.
      // Restore only that lost position; never interrupt a user on another control.
      if (submitHadFocus && btn.isConnected && document.activeElement === document.body) btn.focus();
    }
  });
  const guestTools = $('#authTools', root);
  const guestPanels = [
    ['go-support', '#guest-support-close'], ['go-purchase', '#guest-plan-title'],
    ['go-status', '#sq-form'], ['go-rebind', '#rb-form'],
  ];
  const syncGuestExpanded = () => {
    if (!guestTools.isConnected) return;
    for (const [action, panel] of guestPanels) {
      root.querySelector('[data-act="' + action + '"]')
        ?.setAttribute('aria-expanded', String(Boolean(guestTools.querySelector(panel))));
    }
  };
  // Follow the mounted panel even when an entry is blocked or a receipt closes it.
  new MutationObserver(syncGuestExpanded).observe(guestTools, { childList: true });
  root.querySelectorAll('[data-act]').forEach(el => el.addEventListener('click', (ev) => {
    if (el.tagName === 'A' || submitting) ev.preventDefault();
    if (submitting) return;
    const act = el.getAttribute('data-act');
    if (act === 'go-register') {
      showAuth('register');
      $('#rg-heading', root)?.focus();
    }
    if (act === 'go-support') authTool(root, 'support', {trigger: el});
    if (act === 'go-purchase') authTool(root, 'purchase');
    if (act === 'go-status') authTool(root, 'status');
    if (act === 'go-rebind') authTool(root, 'rebind');
  }));
};
function isGuestPreviewEscape(event) {
  return event.key === 'Escape' && !event.defaultPrevented && !event.repeat &&
    !event.isComposing && event.keyCode !== 229 &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}
/* 登录页四入口的同卡工具区（全状态可达：客服/购买/查询/换绑均不要求先登录） */
function authTool(root, kind, opts) {
  const box = $('#authTools', root); if (!box) return;
  const rebind = $('#rb-form', box);
  // This slot is shared by the guest tools; do not discard an in-flight receipt.
  if (rebind && $('#rb-close', rebind)?.disabled) {
    $('#rb-out', rebind)?.focus();
    return;
  }
  if (kind === 'rebind' && rebind) {
    const receipt = $('#rb-receipt', rebind);
    if (receipt && !receipt.hidden) $('#rb-receipt-code', rebind)?.focus();
    else $('#rb-user', rebind)?.focus();
    return;
  }
  if (kind === 'support') {
    const existing = $('#supMsgs', box);
    if (!existing || existing.hasAttribute('data-session-unavailable')) {
      const draft = existing ? ($('#sup-in', box)?.value || '') : '';
      Views.support(box, null, 0, { guest: true, guestClose: true });
      const entry = $('#sup-in', box);
      if (entry && draft) entry.value = draft;
    }
    const close = $('#guest-support-close', box);
    if (close) close.onclick = () => {
      if (!close.isConnected || !box.contains(close)) return;
      box.replaceChildren();
      const isVisible = el => el?.isConnected && el.getClientRects().length > 0;
      const trigger = isVisible(opts?.trigger) ? opts.trigger :
        Array.from(root.querySelectorAll('[data-act="go-support"]')).find(isVisible);
      if (trigger) trigger.focus();
      else $('#li-user', root)?.focus();
    };
    $('[data-support-heading]', box)?.focus();
    return;
  }
  if (kind === 'purchase') {
    const currentTitle = $('#guest-plan-title', box);
    if (currentTitle) { currentTitle.focus(); return; }
    box.innerHTML = `<section class="card mt-16" aria-labelledby="guest-plan-title">
      <h3 id="guest-plan-title" tabindex="-1">查看可购买套餐</h3>
      <p class="text-sub">现在只预览套餐，未创建订单。决定购买后，请先登录再操作。</p>
      <button class="btn sm ghost mb-10" type="button" id="guest-plan-close" aria-keyshortcuts="Escape">关闭套餐预览</button>
      <div id="guest-plan-list"></div>
    </section>`;
    const title = $('#guest-plan-title', box);
    const close = (target) => {
      if (!title.isConnected || $('#guest-plan-title', box) !== title) return;
      box.replaceChildren();
      $(target, root)?.focus();
    };
    const closePreview = () => close('[data-act="go-purchase"]');
    $('#guest-plan-close', box).onclick = closePreview;
    title.closest('section')?.addEventListener('keydown', event => {
      if (!isGuestPreviewEscape(event)) return;
      event.preventDefault();
      event.stopPropagation();
      closePreview();
    });
    Views.purchase($('#guest-plan-list', box), null, 0, { guest: true, onGuestLogin: () => close('#li-user') });
    title.focus();
    return;
  }
  if (kind === 'status') {
    const open = $('#sq-form', box);
    if (open) {
      // Return to the current query rather than replacing its draft or losing
      // the response that is still on its way to this form.
      const status = $('#sq-out', open);
      (status?.textContent ? status : $('#sq-user', open))?.focus();
      return;
    }
    box.innerHTML = `<form id="sq-form" class="card mt-16" aria-labelledby="sq-heading">
      <h3 id="sq-heading">查询密钥（账号＋密码核验）</h3>
      <button class="btn sm ghost mb-10" type="button" id="sq-close">关闭密钥查询</button>
      <div class="field"><label for="sq-user">账号</label><input id="sq-user" autocomplete="username"></div>
      <div class="field"><label for="sq-pass">密码</label><input id="sq-pass" type="password" autocomplete="current-password"></div>
      <button class="btn block" id="sq-btn" type="submit">查询</button>
      <div class="mt-12" id="sq-out" role="status" tabindex="-1"></div></form>`;
    const form = $('#sq-form', box), user = $('#sq-user', form), pass = $('#sq-pass', form);
    const out = $('#sq-out', form), btn = $('#sq-btn', form);
    const current = () => form.isConnected && $('#sq-form', box) === form;
    $('#sq-close', form).onclick = () => {
      if (!current()) return;
      form.reset();
      box.replaceChildren();
      $('[data-act="go-status"]', root)?.focus();
    };
    const report = (msg, kind = 'err') => { out.className = 'mt-12 note ' + kind; out.textContent = msg; };
    user.focus();
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!current() || btn.disabled) return;
      const sqU = user.value.trim(), sqP = pass.value;
      if (!sqU || !sqP) {
        report(!sqU ? '请输入账号。' : '请输入密码。');
        (!sqU ? user : pass).focus();
        return;
      }
      const beganInForm = form.contains(document.activeElement);
      const submitHadFocus = document.activeElement === btn;
      btn.disabled = true; user.readOnly = pass.readOnly = true;
      pass.value = '';
      report('正在查询…', 'blue');
      let r;
      try { r = await api('/license/api/status/query', { method: 'POST', json: { username: sqU, password: sqP } }); }
      catch (_) { r = null; }
      if (!current()) return;
      btn.disabled = false; user.readOnly = pass.readOnly = false;
      const focused = document.activeElement;
      const restoreFromSubmit = submitHadFocus && (focused === document.body || focused === btn);
      if (r?.status >= 200 && r.status < 300 && r.json?.ok === true) {
        report(statusSummary(r.json), 'blue');
        if (restoreFromSubmit) out.focus();
      } else if (!r?.status || r.status >= 500 || !r.json) {
        report('查询服务暂时不可用。请稍后重新输入密码再查询，账号仍保留在本页。');
        if (beganInForm && (focused === document.body || focused === btn || focused === pass)) {
          pass.focus();
        }
      } else {
        report(r.json.msg || '查询失败，请核对账号与密码。');
        if (restoreFromSubmit) (r.status === 401 ? pass : out).focus();
      }
    });
    return;
  }
  if (kind === 'rebind') {
    box.innerHTML = `<form class="card mt-16" id="rb-form" aria-labelledby="rb-heading"><h3 id="rb-heading">申诉换绑设备</h3>
      <button type="button" id="rb-close" class="btn sm ghost mb-10" aria-describedby="rb-close-note">关闭换绑申诉</button>
      <p id="rb-close-note" class="text-sub fs-13x5 mb-12">关闭会清除这次表单内容和页面上的回执编号。</p>
      <p class="text-sub fs-13x5 mb-12">请填写新设备软件内显示的设备码。账号与密码只用于核验身份，不会登录。提交后需审核，通过后才会替换同类旧设备。</p>
      <div class="field"><label for="rb-user">账号</label><input id="rb-user" autocomplete="username"></div>
      <div class="field"><label for="rb-pass">密码</label><input id="rb-pass" type="password" autocomplete="current-password"></div>
      <div class="field"><label for="rb-dc">本机设备码</label><input id="rb-dc" placeholder="在新设备的软件端查看"></div>
      <div class="field"><label for="rb-platform">设备类型</label><select id="rb-platform"><option value="pc">电脑</option><option value="mobile">手机</option></select></div>
      <div class="field"><label for="rb-desc">情况说明</label><textarea id="rb-desc" rows="2" maxlength="500" placeholder="例如：更换了新电脑"></textarea></div>
      <button class="btn block" type="submit" id="rb-btn">提交换绑申诉</button><div class="mt-12" id="rb-out" role="status" tabindex="-1"></div>
      <div id="rb-receipt" hidden>
        <div class="field"><label for="rb-receipt-code">申诉编号</label><input id="rb-receipt-code" readonly autocomplete="off"></div>
        <button type="button" class="btn ghost" id="rb-copy-receipt">复制申诉编号</button>
        <p class="hint mt-8" id="rb-copy-status" role="status"></p>
      </div></form>`;
    const form = $('#rb-form', box), user = $('#rb-user', form), pass = $('#rb-pass', form);
    const device = $('#rb-dc', form), platform = $('#rb-platform', form), desc = $('#rb-desc', form);
    const btn = $('#rb-btn', form), out = $('#rb-out', form);
    const current = () => form.isConnected && $('#rb-form', box) === form;
    const close = $('#rb-close', form);
    close.onclick = () => {
      if (!current() || close.disabled) return;
      form.reset();
      box.replaceChildren();
      $('[data-act="go-rebind"]', root)?.focus();
    };
    const report = (msg, style = 'err') => { out.className = 'mt-12 note ' + style; out.textContent = msg; };
    const unknown = '未能确认是否受理。请先查看申诉进度，确认未受理后再提交。';
    user.focus();
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!current() || btn.disabled) return;
      const username = user.value.trim(), password = pass.value, deviceCode = device.value.trim();
      if (!username || !password || !deviceCode) {
        const target = !username ? user : !password ? pass : device;
        report(target === user ? '请输入账号。' : target === pass ? '请输入密码。' : '请输入本机设备码。');
        target.focus();
        return;
      }
      const payload = {username, password, deviceCode, platform: platform.value, desc: desc.value, channel: 'web'};
      btn.disabled = platform.disabled = close.disabled = true;
      for (const field of [user, pass, device, desc]) field.readOnly = true;
      pass.value = '';
      report('正在提交换绑申诉，请等待回执。', 'blue');
      let r;
      try { r = await api('/license/api/rebind/submit', {method:'POST', json: payload}); }
      catch (_) { r = null; }
      if (!current()) return;
      close.disabled = false;
      if (r?.status === 200 && r.json?.ok === true && typeof r.json.appealId === 'string' && r.json.appealId.trim()) {
        report('换绑申诉已受理，待审核。请保存下方编号。', 'ok');
        const receipt = $('#rb-receipt', form), code = $('#rb-receipt-code', form);
        const copy = $('#rb-copy-receipt', form), feedback = $('#rb-copy-status', form);
        const receiptId = r.json.appealId.trim();
        code.value = receiptId;
        receipt.hidden = false;
        copy.onclick = async () => {
          if (!current() || copy.disabled) return;
          copy.disabled = true;
          try {
            await navigator.clipboard.writeText(receiptId);
            if (current()) feedback.textContent = '已复制申诉编号。';
          } catch (_) {
            if (current()) {
              feedback.textContent = '无法自动复制，已选中编号，请手动复制。';
              code.focus();
              code.select();
            }
          } finally { if (current()) copy.disabled = false; }
        };
        btn.textContent = '已提交';
        return;
      }
      btn.disabled = platform.disabled = false;
      for (const field of [user, pass, device, desc]) field.readOnly = false;
      if (r?.status >= 200 && r.status < 500 && r.json?.ok === false && typeof r.json.msg === 'string' && r.json.msg.trim()) report(r.json.msg);
      else report(unknown);
    });
    return;
  }
  if (kind === 'appeal') {
    box.innerHTML = '';
    renderAppeal(box, opts || {});
    return;
  }
}
// A rejected sign-in does not create a restricted session. Clear already-open
// anonymous purchase/status tools as well as their launchers.
function limitDeniedLogin(root) {
  root.setAttribute('data-login-limited', 'true');
  $('#authTools', root).innerHTML = '';
  $('#li-pass', root).value = '';
  const manualResult = root.querySelector('[data-api-manual-result]');
  if (manualResult) manualResult.textContent = '';
  root.querySelectorAll('[data-act="go-purchase"],[data-act="go-status"],[data-act="go-rebind"],[data-act="go-register"],[data-api-manual],[data-api-manual-result],[data-api-preview-local],[data-login-guide]').forEach(el => {
    if (!el.hidden) { el.hidden = true; el.setAttribute('data-hidden-on-denial', ''); }
  });
}

// /license/api/me carries the SOFTWARE decision. Only webEnabled confirms
// the additional Web condition. No admin, Pro, trial, cache or UA shortcuts.
function restrictedEntry(me) {
  if (!me || me.forceLogout || me.activeBan) return null;
  const d = me.decision || {};
  if (me.ok !== true || !me.username) return 'PENDING';
  if (d.allow === false) {
    if (d.code === 'G1') return me.hasKey === false ? 'NO_KEY' : me.hasKey === true ? 'G1' : 'PENDING';
    if (['G2','G4','G5'].includes(d.code)) return d.code;
    return 'PENDING';
  }
  if (d.allow !== true || (d.code && d.code !== 'OK')) return 'PENDING';
  if (me.webEnabled === false) return 'G4';
  if (me.hasKey !== true || me.webEnabled !== true) return 'PENDING';
  return null;
}
QFHooks.isRestrictedEntry = () => waitingForColdIdentity || BanLock.active() || !!(S.license && S.license.activeBan) || !!restrictedEntry(S.license);
function presentRestricted(me) {
  if (me && me.activeBan) { BanLock.enter(publicAccountLimit(me)); return true; }
  const code = restrictedEntry(me);
  if (!code) return false;
  const r = document.getElementById('authRoot');
  if (r && !r.hidden && r.querySelector('[data-restricted="'+code+'"][data-restricted-generation="'+String(S.sessGen)+'"]')) {
    const info = $('#gt-info', r); if (info) info.textContent = gateDescription(code, me).b;
    return true;
  }
  showAuth('gate', { code, me }); return true;
}
function gateDescription(code, me) {
  // Expiry in the decision describes the actual gate, not necessarily the
  // primary display key. Missing or malformed dates must stay unknown.
  const expiry = key => {
    const ms = [(me.decision || {})[key], me[key]].find(v => Number.isFinite(v) && v > 0 && Number.isFinite(new Date(v).getTime()));
    return ms ? '已于 ' + fmtDate(ms) + ' 到期。' : '已到期。';
  };
  return {
    G1: { t: '密钥待激活', b: '请先激活已购买的密钥，再检查网页版资格。' },
    G2: { t: '试用已到期', b: '免费试用' + expiry('trialExpiresMs') + '若已付款，先核对原订单，不要重复付款。先点“重新检查资格”核对当前状态；确认未下单后再按需选择，或联系智能客服。' },
    G4: { t: '网页版尚未开通', b: '试用及免费权益不含网页版远控。可在客户端用同一账号登录，没有必要重新注册，也不需要等管理员开通试用。要使用网页版，请激活符合条件的付费密钥。' },
    NO_KEY: { t: '尚未取得激活资格', b: '请先购买密钥取得激活资格，或联系智能客服咨询。' },
    G5: { t: '密钥已过期', b: '您的密钥' + expiry('keyExpiresMs') + '若已付款，先核对原订单，不要重复付款。先点“重新检查资格”核对当前状态，再决定是否需要续费。' },
    SIGNED_OUT: { t: '本设备已退出登录', b: '请重新登录，按账号状态继续处理。' },
    PENDING: { t: '网页版资格待确认', b: '暂时无法确认账号的网页版资格，不代表已过期。网络恢复后，点“重新检查资格”，不用退出登录；已有订单不要重复付款。' }
  }[code];
}
Views.gate = function (root, extra) {
  const me = (extra && extra.me) || S.license || {};
  if (S.auth === 'in' && me.activeBan) { BanLock.enter(publicAccountLimit(me)); return; }
  const code = S.auth !== 'in' ? 'SIGNED_OUT' : restrictedEntry(me) || 'PENDING';
  const conf = gateDescription(code, me);
  const pendingEligibility = code === 'PENDING';
  const eligibilityHelp = pendingEligibility
    ? 'https://qfremote.top/help/#entitlement-unconfirmed'
    : 'https://qfremote.top/help/#expiry-next-steps';
  const eligibilityHelpTitle = pendingEligibility ? '权益待确认与原订单核对说明' : '权益与到期说明';
  const canActivate = ['G1', 'G2', 'G4'].includes(code);
  const canBuy = canActivate || code === 'NO_KEY' || code === 'G5';
  root.innerHTML = `<div class="authwrap"><div class="auth">${brandBlock()}
    <h1 data-restricted="${code}" data-restricted-generation="${Number(S.sessGen) || 0}">${esc(conf.t)}</h1><p class="psub">${esc(S.displayName || S.user || '')}</p>
    <div class="note blue" role="status" id="gt-info">${esc(conf.b)}</div>
    <p><a class="txtlink" href="${eligibilityHelp}" target="_blank" rel="noopener noreferrer">查看${eligibilityHelpTitle}</a></p>
    ${code === 'G2' || code === 'G5' ? '<p><a class="txtlink" href="https://qfremote.top/help/#entitlement-unconfirmed" target="_blank" rel="noopener noreferrer">已付款？查看原订单核对说明</a></p>' : ''}
    <details id="gt-public-help">
      <summary class="txtlink">手动查看权益说明地址</summary>
      <div class="field">
        <label for="gt-public-help-url">官方${eligibilityHelpTitle}地址</label>
        <input id="gt-public-help-url" type="text" value="${eligibilityHelp}" readonly autocomplete="off" aria-describedby="gt-public-help-note">
        <p class="hint" id="gt-public-help-note">新标签页打不开时，可选取并复制地址。这只提供说明，不会重新核验、购买或续费。</p>
      </div>
    </details>
    ${code === 'G4' ? '<p class="mt-10"><a class="btn block ghost task-action--outline" href="https://qfremote.top/download/#download-release-title" target="_blank" rel="noopener noreferrer">打开官网查看客户端下载</a></p>' : ''}
    ${canActivate ? `<div class="field"><label for="gt-key">输入激活密钥</label><input id="gt-key" placeholder="粘贴完整密钥串" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
      <button type="button" class="btn block" id="gt-claim">激活并检查资格</button>` : ''}
    ${canBuy ? `<button type="button" class="btn block${canActivate ? ' black mt-12' : ''}" id="gt-buy">${code === 'G5' ? '续费密钥' : '购买密钥'}</button>` : ''}
    ${code === 'SIGNED_OUT' ? '<button type="button" class="btn block" id="gt-login">重新登录</button>' :
      '<button type="button" class="txtlink" id="gt-recheck" aria-describedby="gt-recheck-status">重新检查资格</button><p id="gt-recheck-status" class="hint" role="status" aria-atomic="true"></p>'}
    <button type="button" class="txtlink" id="gt-support">联系智能客服</button>
    ${code === 'SIGNED_OUT' ? '' : '<button type="button" class="txtlink" id="gt-logout">退出登录</button>'}
    <div id="gt-tools"></div>
  </div></div>`;
  const manualHelp = $('#gt-public-help-url', root);
  manualHelp?.addEventListener('focus', () => manualHelp.select());
  const gen = S.sessGen;
  const tools = $('#gt-tools', root);
  const live = () => gen === S.sessGen && tools.isConnected && !root.hidden && !BanLock.active();
  const signin = $('#gt-login', root); if (signin) signin.onclick = () => showAuth('login');
  const recheck = $('#gt-recheck', root), recheckStatus = $('#gt-recheck-status', root);
  if (recheck && recheckStatus) recheck.onclick = async () => {
    if (recheck.getAttribute('aria-disabled') === 'true' || !live()) return;
    // A pending request must not disable the keyboard's current focus target.
    recheck.setAttribute('aria-disabled', 'true');
    recheckStatus.textContent = '正在重新检查网页版资格…';
    try {
      const probe = {};
      await checkSession(true, {force:true, probe});
      if (live()) recheckStatus.textContent = probe.confirmed && code !== 'PENDING'
        ? '网页版资格尚未恢复。' : '暂时无法确认，请稍后再试。';
    } catch (_) {
      if (live()) recheckStatus.textContent = '暂时无法确认，请稍后再试。';
    } finally { recheck.removeAttribute('aria-disabled'); }
  };
  const claim = $('#gt-claim', root);
  if (claim) claim.onclick = async () => {
    if (claim.disabled || !live()) return;
    const key = $('#gt-key', root).value.trim();
    if (!key) { toast('请先粘贴密钥。', 'warn'); return; }
    claim.disabled = true;
    try {
      const r = await api('/license/api/transfer/claim', { method: 'POST', json: { key } });
      if (!live()) return;
      if (r.json && r.json.ok) {
        $('#gt-key', root).value = '';
        toast('激活请求已处理，正在重新检查网页版资格。', 'info');
        await checkSession(true, {force:true});
      } else toast((r.json && r.json.msg) || '激活失败，请核对密钥后重试。', 'err');
    } finally { claim.disabled = false; }
  };
  const buy = $('#gt-buy', root); if (buy) buy.onclick = () => {
    if (!live() || $('#purList', tools)) return;
    tools.innerHTML = ''; Views.purchase(tools, null, 0, { restricted:true });
  };
  $('#gt-support', root).onclick = () => {
    if (!live() || $('#supMsgs', tools)) return;
    tools.innerHTML = ''; Views.support(tools, null, 0, { guest:true });
  };
  const logout = $('#gt-logout', root); if (logout) logout.onclick = () => doLogout();
};
Views.register = function (root) {
  if (QF_INDEPENDENT_SIGNIN_UNWIRED) return showAuth('login-unavailable');
  root.innerHTML = `<div class="authwrap"><div class="auth">${brandBlock()}
    <h1 id="rg-heading" tabindex="-1">注册新账号</h1><p class="psub">注册新账号可获 3 天免费试用，以发放回执为准。免费试用仅限 Windows 和 Android 客户端；网页版远控须真实付费并具备有效授权。</p>
    <form id="regForm">
      <div class="field"><label for="rg-user">账号</label><input id="rg-user" autocomplete="username" placeholder="8 至 32 位字母与数字组合" aria-describedby="rg-user-hint" maxlength="32"><p id="rg-user-hint" class="hint">至少包含一个字母和一个数字。账号注册后不可更改。</p></div>
      <div class="field"><label for="rg-pass">设置密码</label><input id="rg-pass" maxlength="64" autocomplete="new-password" aria-describedby="rg-pass-hint" type="password" placeholder="请输入密码"><p id="rg-pass-hint" class="hint">使用 8 至 64 个字符。</p></div>
      <div class="field"><label for="rg-pass2">确认密码</label><input id="rg-pass2" maxlength="64" autocomplete="new-password" type="password" placeholder="请再次输入密码"></div>
      <nav class="authlinks" aria-label="注册前阅读（在新标签页打开）">
        <a href="/terms" target="_blank" rel="noopener noreferrer">用户协议</a>
        <a href="/privacy" target="_blank" rel="noopener noreferrer">隐私说明</a>
      </nav>
      <label class="check-row check-row-mb14 fs-13x5"><input type="checkbox" id="rg-agree">我已阅读并同意上述文件</label>
      <p id="rg-status" class="hint" role="status"></p>
      <div class="note err" id="rg-err" role="alert" hidden></div>
      <button class="btn block task-action--primary" id="rg-btn" type="submit">注册并开通试用</button>
    </form>
    <div class="authlinks"><span>已有账号？</span><a href="#back" data-act="back">返回登录</a></div>
    <div class="note warn">当前设备已有账号时，请用原账号登录。多人共用网络不等于共用账号；短时间内请求过多时请稍后再试。</div>
    <div class="authlinks"><a href="${AUTH_RECOVERY_GUIDE_URL}" target="_blank" rel="noopener noreferrer">查看账号恢复说明</a></div>
    ${authPublicAddresses()}
  </div></div>`;
  wireAuthPublicAddresses(root);
  const form = $('#regForm', root);
  const err = $('#rg-err', root);
  const userField = $('#rg-user', root), passField = $('#rg-pass', root);
  const confirmField = $('#rg-pass2', root), agreeField = $('#rg-agree', root);
  let submitting = false, departed = false, invalidField = null, uncertainName = null, pendingName = null;
  const clearLocalError = () => {
    if (!invalidField) return;
    invalidField.removeAttribute('aria-invalid');
    invalidField.removeAttribute('aria-errormessage');
    invalidField = null;
    err.hidden = true;
  };
  form.addEventListener('input', ({ target }) => {
    if (target === invalidField || (invalidField === confirmField && target === passField)) clearLocalError();
  });
  const live = () => !departed && root.isConnected && $('#regForm', root) === form;
  const backLink = $('[data-act="back"]', root);
  const loginWithNotice = extra => {
    showAuth('login', extra);
    $('#li-user', root)?.focus();
  };
  backLink.onclick = (ev) => {
    ev.preventDefault();
    if (!live()) return;
    departed = true;
    if (submitting) loginWithNotice({
      notice: '注册请求已提交，结果尚未确认。请用刚才填写的账号尝试登录，不要重复注册。',
      registrationLoginName: pendingName
    });
    else if (uncertainName) loginWithNotice({
      notice: '注册结果未确认。请用刚才填写的账号尝试登录，不要重复注册。',
      registrationLoginName: uncertainName
    });
    else {
      showAuth('login');
      $('[data-act="go-register"]', root)?.focus();
    }
  };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!live() || submitting || uncertainName) return;
    clearLocalError(); err.hidden = true;
    delete err.dataset.offlineSubmit;
    const status = $('#rg-status', root);
    if (status) status.textContent = '';
    const u = userField.value.trim(), p1 = passField.value, p2 = confirmField.value;
    const fail = (m, field = null) => {
      err.textContent = m; err.hidden = false;
      if (field) {
        invalidField = field;
        field.setAttribute('aria-invalid', 'true');
        field.setAttribute('aria-errormessage', err.id || 'rg-err');
        field.focus();
      }
    };
    if (!/^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d]{8,32}$/.test(u)) return fail('账号需为 8 至 32 位字母与数字组合。', userField);
    if (!p1 || p1.length < 8 || p1.length > 64) return fail('密码须为 8 至 64 位。', passField);
    if (p1 !== p2) return fail('两次输入的密码不一致。', confirmField);
    if (!agreeField.checked) return fail('请先阅读并同意《用户协议》与《隐私说明》。', agreeField);
    if (navigator.onLine === false) {
      err.dataset.offlineSubmit = 'true';
      return fail('网络未连接，未发送注册请求。恢复网络后请手动提交。');
    }
    const btn = $('#rg-btn', root);
    const setPending = (pending) => {
      submitting = pending;
      for (const field of [userField, passField, confirmField]) field.readOnly = pending;
      agreeField.disabled = pending;
      btn.disabled = pending;
      btn.textContent = pending ? '注册中…' : '注册并开通试用';
      if (status) status.textContent = pending ? '正在提交当前资料，仍可返回登录。' : '';
    };
    const submittedWithFocus = document.activeElement === btn;
    pendingName = u;
    setPending(true);
    let r;
    try { r = await api('/api/register', { method: 'POST', json: { username: u, password: p1, password2: p1 } }); }
    catch { r = {}; }
    finally { if (live()) setPending(false); }
    if (!live()) return;
    const restoreLostFocus = target => {
      if (submittedWithFocus && document.activeElement === document.body) target.focus();
    };
    if (r.status === 429) {
      fail('注册请求太频繁，请稍后再试。已填写的信息仍在本页。');
      restoreLostFocus(btn);
      return;
    }
    if (r.ok === true && r.json?.accountCreated === true && r.json.ok === true && r.json.trialActivated === true) {
      toast('注册成功，已开通 3 天免费试用，请登录。', 'ok');
      loginWithNotice({ notice: '注册成功，请使用新账号登录。',
        firstDeviceAccount: u, registrationLoginName: u });
    }
    else if (r.ok === true && r.json?.accountCreated === true) {
      loginWithNotice({ notice: '账号已创建，试用权益尚未确认。请先登录查看状态，不要重复注册。',
        registrationLoginName: u });
    } else {
      // A timeout or a server error can happen after the account was written.
      // The register endpoint also reports business rejections as HTTP 200.
      // A positive or pending account receipt, timeout, or 5xx must not unlock Submit.
      const explicitRejection = r.status === 200 || (r.status >= 400 && r.status < 500 && r.status !== 408);
      const body = r.json;
      const message = explicitRejection && body?.ok === false &&
        body.code !== 'TRIAL_UNCONFIRMED' && body.trialActivated !== true &&
        typeof body.msg === 'string' && body.msg.trim();
      if (message) {
        fail(message);
        restoreLostFocus(btn);
        return;
      }
      uncertainName = u;
      passField.value = ''; confirmField.value = '';
      userField.readOnly = true; passField.disabled = true; confirmField.disabled = true;
      agreeField.disabled = true; btn.disabled = true;
      if (status) status.textContent = '请返回登录核对结果。此页不会再次提交注册。';
      fail('注册结果未确认：账号可能已创建，请先返回登录试一次，不要重复注册。');
      restoreLostFocus(backLink);
    }
  });
};

/* ================= 首页（登录落点，#32） ================= */
Views.home = async function (view, param, seq) {
  // WEB244 e5d8f54 R04：未加载/失败与真实未激活、真实空分开；缓存壳阶段不闪现确定状态
  const licKnown = !!S.license;
  const statsKnown = !!S.stats;
  const lic = S.license || {};
  const name = esc(S.displayName || S.user || '');
  view.innerHTML = `
    <h1 class="pt">首页</h1><p class="psub">${greetWord()}，${name}。这是您的 QFRemote 总览，点开即在当前页面切换，不再整页跳转。</p>
    <div id="homeLic">${(!S.license || !lic.hasKey) ? '<div class="skel sk-h46"></div>' : ''}</div>
    <div class="card"><h2 class="section-title">账户安全</h2><div id="homeSec"><div class="skel sk-h52"></div></div></div>
    <div class="card"><h2 class="section-title">我的设备</h2><div id="homeDev"><div class="skel sk-h52"></div></div></div>
    <div class="card"><h2 class="section-title">付费与激活</h2><div id="homePay"><div class="skel sk-h52"></div></div></div>`;
  // 许可条
  const licBox = $('#homeLic', view);
  if (lic.hasKey) {
    const trial = /试用/.test(lic.planName || '');
    const stateTxt = (lic.displayStatus && lic.displayStatus !== '正常') ? lic.displayStatus : (lic.keyLifecycle === 'unactivated' ? '未激活' : (lic.displayStatus || '正常'));
    // #49 首页入口显隐（以 /license/api/me 当前生效钥为准）：永久套餐双入口
    // 皆不显示；时效套餐已激活（keyExpiresMs 已落点）只留「购买叠加」；
    // 试用中与时效未激活（持有未激活钥）按未激活对待，双入口保留。
    const perm = lic.keyPlan === 'permanent' || /永久/.test(lic.planName || '');
    let entries;
    if (perm) entries = '';
    else if (!trial && lic.keyExpiresMs) entries = '<button class="btn sm ghost" data-go="purchase">购买叠加</button>';
    else entries = '<button class="btn sm" data-go="profile">输入密钥激活</button> <button class="btn sm ghost" data-go="purchase">购买密钥</button>';
    licBox.innerHTML = `<div class="note ${trial ? 'blue' : 'ok'}"><b>${esc(lic.planName || '已激活')}</b> · ${esc(stateTxt)}${lic.remainText ? ' · ' + esc(lic.remainText) : (lic.keyExpiresMs ? ' · 到期：' + fmtDate(lic.keyExpiresMs) : '')}${lic.webEnabled ? '' : ' · 网页版购买付费密钥后开通'}${entries ? `<span class="note-ops">${entries}</span>` : ''}</div>`;
  } else if (!licKnown) {
    licBox.innerHTML = `<div class="note blue"><b>权益状态确认中</b>　正在向服务器确认您的套餐与激活状态，确认完成前不显示确定结论。<span class="note-ops"><button class="btn sm ghost" id="homeRetry">重新确认</button></span></div>`;
  } else {
    licBox.innerHTML = `<div class="note warn"><b>尚未激活</b>　可输入已有密钥并重新核对。激活不代表全部功能都已开放；请以核对后的账号和设备权限为准。<span class="note-ops"><button class="btn sm" data-go="profile">输入密钥激活</button><button class="btn sm ghost" data-go="purchase">购买密钥</button></span></div>`;
  }
  // 账户安全
  // 预取：首页即预热 name→id 映射，避免用户点设备时才冷启（手机每次开页都是冷页）
  fetchNodeMap().catch(() => {});
  const sec = $('#homeSec', view);
  sec.innerHTML =
    rowHtml('shield', '账号状态', (!licKnown ? '状态确认中' : (lic.displayStatus || '正常')) + (lic.everBanned ? ' · 该密钥曾被封禁（已恢复）' : ''), 'profile') +
    rowHtml('lock', '更改密码帮助', '在「我的 · 账号与安全」查看办理方式', 'profile') +
    rowHtml('file', '账号最近登录', recentAccountLoginText(S.stats, S.user) + ' · 不含设备来源', 'profile');
  // 设备
  const devBox = $('#homeDev', view);
  const hint = document.createElement('p');
  hint.className = 'psub';
  hint.textContent = '设备状态以受信目录核对结果为准。';
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'txtlink cardmore';
  link.setAttribute('data-go', 'devices');
  link.textContent = '查看已授权设备';
  devBox.replaceChildren(hint, link);
  // 付费与激活
  const pay = $('#homePay', view);
  const pts = S.points && (S.points.balance != null ? S.points.balance : (S.points.points != null ? S.points.points : null));
  pay.innerHTML =
    rowHtml('key', '我的密钥', !licKnown ? '状态确认中' : (lic.hasKey ? (esc(lic.planName || '') + ' · ' + esc(lic.maskedKey || '')) : '尚未激活'), 'profile') +
    rowHtml('cart', '购买密钥', '1 日 2 元 / 7 日 6 元 / 30 日 9.9 元 / 永久 18 元', 'purchase') +
    rowHtml('monitor', '设备名额', accountDeviceQuota(S.license).byPool, 'profile') +
    rowHtml('award', 'QFRemote 积分商城', pts != null ? `当前积分 ${pts} 分 · 200 分兑换 1 日密钥 / 500 分兑换 7 日密钥` : '签到与在线计时赚积分，积分可兑换密钥', 'points');
  view.querySelectorAll('[data-go]').forEach(el => el.addEventListener('click', () => navigate(el.getAttribute('data-go'))));
  if (!licKnown || !statsKnown) {
    const retry = $('#homeRetry', view);
    const refresh = () => {
      const hadLic = !!S.license, hadStats = !!S.stats;
      checkSession(true, { force: true }).then(() => {
        if ((seq == null || seq === renderSeq) && S.route.name === 'home' && ((!hadLic && S.license) || (!hadStats && S.stats))) render();
      }).catch(() => {});
    };
    if (retry) retry.onclick = refresh;
    refresh();
  }
};
function devRowHtml(d, owned) {
  /* 2.4.0 数据携带解析：渲染时能查到节点 id 就直接盖进按钮（data-nodeid），
     仅使用本行已有的设备编号；QFCore 目录另走自己的授权查询。
     X-07：共享设备在线态未知时（onlineUnknown）不再写死「离线」——显示
     「状态未知」，且不给远程按钮（未确认在线前不让点进会话）。 */
  const nid = d.nodeid ? bareNodeId(d.nodeid) : nodeIdFor(d.name);
  const nidAttr = nid ? ` data-nodeid="${esc(nid)}"` : '';
  const pill = d.onlineUnknown
    ? '<span class="pill unknown">状态未知</span>'
    : `<span class="pill ${d.online ? 'ok' : 'off'}">${d.online ? '在线' : '离线'}</span>`;
  const ops = d.online
    ? `<button class="btn sm" data-remote="${esc(d.name)}"${nidAttr}>远程桌面</button><button class="btn sm ghost" data-files="${esc(d.name)}"${nidAttr}>文件管理</button>`
    : ''; // 排版深查批2：离线/未知时 .ops 只留详情按钮——此前 ops 内又放一条状态 pill，与外层 pill 重复（「离线」＋「设备离线时不可连接」并列）；状态由外层 pill 承担。
  return `<div class="dev" data-devname="${esc(d.name)}"${owned === true ? ' data-owned-device="1"' : ''}><span class="devic">${ic('monitor')}</span><span class="devtx"><b>${esc(d.name)}</b><small>${esc(d.os || '')}${d.group ? ' · 分组：' + esc(d.group) : ''}</small></span>${pill}<span class="ops">${ops}<button class="btn sm grey" data-detail="${esc(d.name)}">详情</button></span></div>`;
}
/* 点按反馈：立即置忙＋一句可见文案（本稿唯一新增可见文案，7 字内）＋6s 兜底恢复。
   跳转类（远程桌面/终端）走 CANON 导航，页面会离开，无需回收；导航类（文件/详情）
   走 SPA 内部 navigate，反馈仅作防连点用。 */
function bindDevRows(view) {
  const tap = (el, fn, feedback) => {
    el.onclick = () => {
      if (el.dataset.busy === '1') return; // 防连点重复跳转
      el.dataset.busy = '1';
      let tip = null;
      if (feedback && el.tagName === 'BUTTON') {
        el.disabled = true;
        tip = document.createElement('span');
        tip.className = 'qftap';
        tip.textContent = '正在打开…';
        tip.style.marginLeft = '6px';
        tip.style.opacity = '0.75';
        el.appendChild(tip);
      }
      const release = () => {
        el.dataset.busy = '';
        if (el.tagName === 'BUTTON') el.disabled = false;
        if (tip && tip.parentNode) tip.parentNode.removeChild(tip);
      };
      setTimeout(release, 6000); // 兜底：跳转被拦/失败时恢复可点
      try {
        const r = fn();
        if (r && typeof r.catch === 'function') r.catch(release);
      } catch (e) { release(); }
    };
  };
  view.querySelectorAll('[data-remote]').forEach(el => tap(el, () => openSession('desktop', { name: el.getAttribute('data-remote'), nodeid: el.getAttribute('data-nodeid') }), true));
  view.querySelectorAll('[data-terminal]').forEach(el => tap(el, () => openSession('terminal', { name: el.getAttribute('data-terminal'), nodeid: el.getAttribute('data-nodeid') }), true));
  view.querySelectorAll('[data-files]').forEach(el => tap(el, () => openSession('files', { name: el.getAttribute('data-files'), nodeid: el.getAttribute('data-nodeid') }), true));
  view.querySelectorAll('[data-detail]').forEach(el => tap(el, () => navigate('device', el.getAttribute('data-detail')), false));
}
function ctrlInstanceId() {
  try {
    let v = localStorage.getItem('qfCtrlInstanceId');
    if (!v) {
      const a = new Uint8Array(16);
      (window.crypto || {}).getRandomValues ? crypto.getRandomValues(a) : a.forEach((_, i) => a[i] = Math.floor(Math.random() * 256));
      v = Array.from(a).map(x => x.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('qfCtrlInstanceId', v);
    }
    return v;
  } catch (e) { return ''; }
}
function bareNodeId(id) { return String(id || '').replace(/^node\/\//, '').replace(/^node\//, ''); }
function nodeIdFor(name) {
  if (!name || !nodeMapCache || !nodeMapCache.byName) return '';
  if (nodeMapCache.ambig && nodeMapCache.ambig.has(name)) return ''; // 第三批#19 同名不猜，走 resolve 候选
  return bareNodeId(nodeMapCache.byName.get(name) || '');
}
function sessionDeepLink() { return null; }

/* ---------- 预热（phase-0 E8：Chromium 节流冷启 18–39s，预热是承重项） ---------- */
const QF_PRE = { frame: null, nodeid: '', vm: 0, ready: false, t0: 0, warmMs: 0, navGen: 0, owner: '' };
/* W-08：预热框导航世代号——每次 frameNavigate/location.replace 前 ++navGen，
   onload 闭包捕获当时的世代值，回调首行比对，不符即丢弃（晚到回调不得把正在
   升格的会话框又导航去别的设备）。frameNavigate 本身也 ++navGen（见该函数）。 */

/* ---------- 会话运行态 ---------- */
const Sess = {
  active: false, gen: 0, root: null, frame: null, adopted: false,
  name: '', nodeid: '', kind: 'desktop', vm: 11, linkedVm: 0, pendingVm: 0, pendingGen: 0,
  state: 'idle', t0: 0, connectMs: 0, reloaded: false, guardN: 0, guardToastShown: false,
  discN: 0, blankSince: 0, timers: [], listeners: [], kbMode: 'auto', trapArmed: false,
  /* W-02 阶段态：iframe-attach → webapp-ready → peer-connecting → video-ready
     （preflight 在 t0 置位前，见 buildSessionFrame；iframe-load 12 秒预算见
     哨兵：onload 后 12 秒 probe 仍为 blank 即 TIMEOUT_IFRAME_LOAD）。
     stageAt 以 performance.now() 计；超时码与文案见 failStage/showSessionMask。 */
  stage: '', stageAt: 0, webappReady: false, preflight: null, maskCode: '', navFallback: '', identityCheck: '',
  sm: null, // S-075：连接状态机（QFSessionSM，纯逻辑；teardown 时清掉）
  lostSince: 0, lostReloaded: false, reconnectN: 0, lastLostTry: 0,
  /* RC-04：重连会话 id（sess-＋16 hex，首次建连生成，同一会话内复用、新会话
     重置，见 teardownSession）＋重连控制器（QFReconnect，内存态）＋恢复标记。 */
  resumeId: '', reconnectCtl: null, recovery: null, _restoredByReconnect: false,
  /* L5 客户端（RC-03/07/09/10）：中继 id、IDR 请求器、FEC 接收器、画质探针、
     录制控制。只在会话内存活，teardownSession 时全部停掉。 */
  idrCtl: null, fecCtl: null, qualityCtl: null, recCtl: null, qualityBp: null,
  lastFailCode: '', lastFailNodeid: '', lastFailVm: 0, morphTries: 0, morphRetryAt: 0, morphTryVm: 0, stageTextSec: -1,
  attemptGen: 0, attemptState: 'idle', clickT0: 0, lastProgressAt: 0, sentinelTimer: null,
  effKind: 'desktop', effVm: 11, morphPrev: null, morphAwaitConfirm: false,
  retryBusy: false, sendGen: 0, sendBusy: false, fsNative: false, fsImmersive: false,
  fsCtl: null, desktopTools: null, layers: null, refreshQuality: null,
  lastProbe: '', lastProbeAt: 0, lastConnectedProbeAt: 0, sheetTrigger: null,
};
let QF_SESS_CTX = null;
function sessOn(target, type, fn, opts) { target.addEventListener(type, fn, opts); Sess.listeners.push([target, type, fn, opts]); }
function destroySessionFrame() {
  const f = QF_PRE.frame;
  QF_PRE.navGen++;
  QF_PRE.frame = null; QF_PRE.nodeid = ''; QF_PRE.vm = 0; QF_PRE.ready = false; QF_PRE.owner = '';
  const bd = document.getElementById('qfSessBackdrop'); if (bd) bd.remove();
  if (f) {
    try { if (f.contentWindow) f.contentWindow.location.replace('about:blank'); } catch (e) {}
    try { f.removeAttribute('src'); } catch (e) {}
    try { f.remove(); } catch (e) {}
  }
}
/* RC03/RC05：连接尝试状态机 + session-scoped scheduler。回调绑定创建时
   Sess.gen/attemptGen，退出或重建后迟到任务直接丢弃；句柄执行后自移除。 */
function sessAttempt(state) { Sess.attemptState = state; Sess.lastProgressAt = performance.now(); }
function sessDelay(fn, ms) {
  const g = Sess.gen, ag = Sess.attemptGen;
  const t = setTimeout(() => {
    const i = Sess.timers.indexOf(t); if (i >= 0) Sess.timers.splice(i, 1);
    if (g !== Sess.gen || ag !== Sess.attemptGen || !Sess.active) return;
    fn();
  }, ms);
  Sess.timers.push(t);
  return t;
}
function stopSentinel() {
  releaseDesktopPaint();
  sentinelGen++;
  if (Sess.sentinelTimer) { clearTimeout(Sess.sentinelTimer); Sess.sentinelTimer = null; }
}
function teardownSession(forceDestroy) {
  if (forceDestroy) closeProductDirectory();
  if (Sess.fsCtl) Sess.fsCtl.dispose();
  if (Sess.layers) Sess.layers.dispose();
  Sess.fsCtl = Sess.desktopTools = Sess.layers = Sess.refreshQuality = Sess.sheetTrigger = null;
  Sess.gen++; Sess.attemptGen++; stopSentinel();
  Sess.timers.forEach(t => { clearInterval(t); clearTimeout(t); });
  Sess.timers = [];
  Sess.listeners.forEach(([t, ty, fn, o]) => { try { t.removeEventListener(ty, fn, o); } catch (e) {} });
  Sess.listeners = [];
  // 断开必须真断：曾升格为会话的帧一律导航空白并拆掉，不再降格保留连接；
  // forceDestroy（登出/封禁/换账号/强制下线）连预热帧一并拆，防旧账号帧复用。
  if (forceDestroy || (Sess.frame && Sess.frame === QF_PRE.frame)) destroySessionFrame();
  const bd = document.getElementById('qfSessBackdrop'); if (bd) bd.remove();
  Sess.active = false; Sess.trapArmed = false; Sess.root = null; Sess.frame = null; Sess.adopted = false; Sess.state = 'idle';
  Sess.pendingVm = 0;
  Sess.stage = ''; Sess.stageAt = 0; Sess.webappReady = false; Sess.stageTextSec = -1;
  Sess.sm = null; // S-075：拆会话即清状态机
  Sess.lostSince = 0; Sess.lostReloaded = false; Sess.reconnectN = 0; Sess.lastLostTry = 0;
  Sess.morphTries = 0; Sess.morphRetryAt = 0; Sess.morphTryVm = 0; Sess.morphPrev = null; Sess.morphAwaitConfirm = false;
  Sess.retryBusy = false; Sess.sendBusy = false; Sess.sendGen++; Sess.attemptState = 'ended';
  Sess.fsNative = false; Sess.fsImmersive = false;
  /* RC-04：拆会话即作废重连控制器与会话 id——新会话须新 session_id（规范 §1），
     旧票据不得跨会话复用；控制器先停（清定时器、防旧循环在新会话里续跑）。 */
  if (Sess.reconnectCtl) { try { Sess.reconnectCtl.stop('restored', ''); } catch (e) {} Sess.reconnectCtl = null; }
  Sess.resumeId = ''; Sess.recovery = null; Sess._restoredByReconnect = false;
  /* L5 客户端全停：探针停、录制 end、FEC 接收器停；控制器置空。 */
  sessStopL5Clients();
}

/* ---------- L5 客户端（RC-03/09/10）会话接线 ---------- */
/* L5 客户端启动（setConnected 后调用）：IDR join、画质探针、FEC 接收器、录制。
 * 各服务失败只影响本功能，不阻断会话；服务端端点未实现时（503）服务返回
 * 码，调用方不伪造成功。 */
function sessStartL5Clients(view) {
  const agentId = bareNodeId(Sess.nodeid || '');
  const sessionId = Sess.resumeId || (Sess.resumeId = qfNewSessionId());
  // RC-03：IDR 请求器＋新观看端 join（绑定后 10s 宽限内发，利用免令牌桶机会）。
  try {
    Sess.idrCtl = QFIdrRequester({});
    if (agentId) Sess.idrCtl.request(sessionId, agentId, 'join').catch(() => {});
  } catch (e) {}
  // RC-03：FEC 接收器（解码端库；分片到达通道在上游帧流内，待捕获埋点落地
  // 后接线 ingest；不可恢复帧触发一次受控 IDR reason=loss）。
  try {
    Sess.fecCtl = QFFecReceiver({
      onUnrecoverable: (frameId) => { try { if (Sess.idrCtl && agentId) Sess.idrCtl.request(sessionId, agentId, 'loss'); } catch (e) {} },
    });
  } catch (e) {}
  // RC-09：RTT/丢包/抖动由探针自身测量。目前帧流留在 iframe，
  // 本地 FEC 收不到实际帧，不能把空块表当作渲染器没有积帧。
  try {
    const quality = Sess.qualityCtl = QFQualityProbe({
      sessionId, agentId, idr: Sess.idrCtl,
      onPolicy: () => { if (quality === Sess.qualityCtl && Sess.active) Sess.refreshQuality?.(); },
      onTierChange: (from, to, split, decision) => {
        if (quality !== Sess.qualityCtl || !Sess.active) return;
        try { if (Sess.fecCtl) Sess.fecCtl.resetOnKeyframe(); } catch (e) {} // 清旧参考帧
        try { if (Sess.recCtl) Sess.recCtl.sendEvent({ type: 'quality-change', at: Date.now(), from, to }); } catch (e) {}
        if (decision && decision.decision === 'downgrade-to' &&
            QF_QUALITY_TIERS.includes(to) && QF_QUALITY_TIERS.indexOf(to) < QF_QUALITY_TIERS.indexOf(from))
          toast('已收到降档策略，实际清晰度以画面为准。', 'warn');
      },
      onBackpressure: (level, action) => {
        if (quality !== Sess.qualityCtl || !Sess.active) return;
        // 背压执行（QF-QUALITY-1 §5）：L1 降帧率 / L2 降分辨率码率的编码器侧
        // 动作在网页端无法直接执行（画面在 iframe 内）——只记级别、更新画质
        // 行状态，不擅自降档；L3 丢弃到关键帧：清本地参考帧＋受控 IDR。
        try { observeQualityBackpressure(quality, level, action); } catch (e) {}
        if (level === 'L3') {
          try { if (Sess.fecCtl) Sess.fecCtl.resetOnKeyframe(); } catch (e) {}
          try { if (Sess.idrCtl && agentId) Sess.idrCtl.request(sessionId, agentId, 'loss'); } catch (e) {}
        }
      },
    });
    Sess.qualityCtl.start();
    if (Sess.refreshQuality) Sess.refreshQuality();
  } catch (e) {}
  // RC-10：录制控制（sessionId 传桌面会话 id 以便关联；POLICY_OFF 默认不录，
  // 不发事件、不提示）。真实输入/剪贴板/关键帧捕获埋点在上游，待落地后接线。
  try {
    Sess.recCtl = QFRecording({});
    Sess.recCtl.start(agentId, '', (Sess.qualityCtl && Sess.qualityCtl.tier) || 'balanced', sessionId).catch(() => {});
  } catch (e) {}
}
function sessStopL5Clients() {
  try { if (Sess.qualityCtl) Sess.qualityCtl.stop(); } catch (e) {}
  Sess.qualityCtl = null;
  clearQualityBackpressure();
  if (Sess.refreshQuality) Sess.refreshQuality();
  try { if (Sess.recCtl && Sess.recCtl.state === 'recording') Sess.recCtl.end().catch(() => {}); } catch (e) {}
  Sess.recCtl = null;
  try { if (Sess.fecCtl) Sess.fecCtl.stop(); } catch (e) {}
  Sess.fecCtl = null;
  Sess.idrCtl = null;
}
/* 画质设定行更新（设置抽屉内）：当前档位名＋背压级别。 */
function setQualityTierUI(tier) {
  const el = document.getElementById('qfQualityTier');
  if (el) el.textContent = QF_QUALITY_TIERS.includes(tier) ?
    ('策略档位：' + t('quality.tier.' + tier)) : '暂无可确认的画质策略';
}
function setQualityBpUI(level, action) {
  const el = document.getElementById('qfQualityBp');
  const message = { 'reduce-fps': '建议降低帧率', 'reduce-resolution-bitrate': '建议降低分辨率和码率',
    'drop-to-keyframe': '建议恢复到关键帧' };
  if (el) el.textContent = level && typeof action === 'string' && Object.hasOwn(message, action) ? (' · 网络压力 ' + level + ' · ' + message[action]) : '';
}

// This is a recent policy observation, not a persistent network or encoder state.
const QUALITY_BP_FRESH_MS = 7500; // Includes the 5s hidden-page probe interval.
function clearQualityBackpressure() {
  if (Sess.qualityBp) clearTimeout(Sess.qualityBp.timer);
  Sess.qualityBp = null;
  setQualityBpUI('');
}
function observeQualityBackpressure(quality, level, action) {
  if (quality !== Sess.qualityCtl || !Sess.active || Sess.state !== 'connected') return;
  if (!level) { clearQualityBackpressure(); return; }
  if (Sess.qualityBp) clearTimeout(Sess.qualityBp.timer);
  const observation = { quality, at: performance.now(), timer: null };
  Sess.qualityBp = observation;
  setQualityBpUI(level, action);
  observation.timer = setTimeout(() => {
    if (Sess.qualityBp === observation) clearQualityBackpressure();
  }, QUALITY_BP_FRESH_MS);
}

/* ---------- presence 预检与阶段文案（W-01/W-02/W-12 共用） ---------- */
function fmtAgeMs(ms) {
  if (ms == null || !(ms >= 0)) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return s + ' 秒前';
  const m = Math.round(s / 60);
  if (m < 60) return m + ' 分钟前';
  return Math.round(m / 60) + ' 小时前';
}
function setStage(view, stage) {
  Sess.stage = stage; Sess.stageAt = performance.now(); Sess.lastProgressAt = Sess.stageAt;
  const t = STAGE_TEXT[stage] || '正在建立会话…';
  const b = $('#qfBadgeTxt', view); if (b) b.textContent = t.replace(/…$/, '');
  const c = $('#qfConnecting', view);
  if (c) {
    const tt = c.querySelector('.sv-connecting__t');
    const si = STAGE_ORDER.indexOf(stage);
    if (tt) tt.textContent = t + (si >= 0 ? '（第 ' + (si + 1) + '/' + STAGE_ORDER.length + ' 步）' : '');
    // 阶段不是完成率。只有亲历的步骤才可标记「已经过」，跳过或回退均不推断成功。
    c.querySelectorAll('#qfStages li').forEach((li, i) => {
      const current = i === si;
      const passed = i < si && (li.classList.contains('now') || li.classList.contains('done'));
      li.classList.toggle('done', passed);
      li.classList.toggle('now', current);
      if (current) li.setAttribute('aria-current', 'step');
      else li.removeAttribute('aria-current');
      li.querySelector('.st-t').textContent = current ? '进行中' : passed ? '已经过' : i < si ? '未报告' : '等待';
    });
    const device = c.querySelector('#qfConnTarget');
    if (device) device.textContent = device.title = '目标设备：' + (Sess.name || Sess.nodeid || '');
  }
  Sess.stageTextSec = -1;
  refreshStageClock(view);
  // 解析与预检早于哨兵启动；沿用会话计时器，关闭、失败、重试或换阶段即停。
  if (c && (stage === 'resolving' || stage === 'preflight')) {
    const started = Sess.stageAt;
    sessDelay(function tick() {
      if (!c.isConnected || c.hidden || Sess.stage !== stage || Sess.stageAt !== started) return;
      refreshStageClock(view);
      sessDelay(tick, 1000);
    }, 1000);
  }
  try { console.debug('[qf-sess] stage=' + stage); } catch (e) {}
}
/* 每秒刷新一次连接中文案里的已耗时（避免每 250ms 密探都写 DOM）。 */
function refreshStageClock(view) {
  const c = $('#qfConnecting', view);
  if (!Sess.active || !c || c.hidden) return;
  const time = performance.now();
  const sec = Math.max(0, Math.floor((time - (Sess.clickT0 || Sess.t0 || Sess.stageAt)) / 1000));
  const step = Math.max(0, Math.floor((time - Sess.stageAt) / 1000));
  if (sec === Sess.stageTextSec && step === Sess.phaseTextSec) return;
  Sess.stageTextSec = sec; Sess.phaseTextSec = step;
  const elapsed = c.querySelector('#qfConnElapsed');
  if (elapsed) elapsed.textContent = '已用 ' + sec + ' 秒';
  const tip = c.querySelector('#qfConnTip');
  if (tip) tip.hidden = sec < 12;
  const now = c.querySelector('#qfStages li.now .st-t');
  if (now) now.textContent = '进行中 · ' + step + ' s';
}
/* 旧帧的状态显示口径；不用于启动连接。 */
function frameNodeMatches(w) {
  try {
    const cn = w && w.currentNode;
    if (!cn) return true;
    const id = bareNodeId(cn._id || cn.id || cn.nodeid || '');
    return !id || id === Sess.nodeid;
  } catch (e) { return true; }
}
/* W-08：给预热/会话框装一次带世代校验的 onload（导航前调用）。
   捕获值 g＝下一次导航将产生的 navGen；frameNavigate 里 ++navGen 后两者相等
   才放行。Sess.gen 快照同理——晚到回调拿旧会话世代即丢弃。 */
function armFrameLoad(view, onload) {
  const f = QF_PRE.frame;
  if (!f) return;
  const g = QF_PRE.navGen + 1;
  const sg = Sess.gen;
  f.onload = () => {
    if (g !== QF_PRE.navGen || sg !== Sess.gen) return;
    QF_PRE.ready = true; QF_PRE.warmMs = Math.round(performance.now() - QF_PRE.t0);
    if (typeof onload === 'function') onload();
  };
}

/* 八入口唯一收敛点：kind ∈ desktop/terminal/files；ctx.name 必备，ctx.nodeid 为数据携带 id（可缺） */
function openSession() {
  toast('请从「我的设备」选择已授权的设备。', 'info');
  navigate('devices');
}

function sessionMarkup(name, kind) {
  // RC13: no interactive backend attests these settings. An iframe callback,
  // saved preference, privacy-lock status or an AI session is not evidence.
  // Do not advertise a checked/unchecked value or send a request on reconnect.
  const capRows = QF_CAP_DEFS.map(c =>
    `<li><div class="sv-opt sv-opt--set"><span class="sv-opt__ic">${ic(c.icon)}</span><span class="sv-opt__tx"><span class="sv-opt__n">${esc(c.name)}</span><span class="sv-opt__d">${esc(c.desc)}</span></span><span id="qfCap-${c.key}" class="sv-opt__s" role="status">当前客户端未接入</span><button type="button" class="sv-opt__k" data-cap="${c.key}" disabled aria-describedby="qfCap-${c.key}" aria-label="${esc(c.name)}"></button></div></li>`
  ).join('');
  return `<div class="qf-session-layer"><div class="viewer" id="qfViewer" data-morph="${kind}" data-fs="false">
    <header class="sv-bar"><div class="sv-bar__inner">
      <button class="sv-iconbtn" data-act="back" aria-label="返回设备详情（会先确认是否断开）" title="返回设备详情（会先确认是否断开）">${ic('back')}</button>
      <div class="sv-bar__id">
        <span class="sv-title" id="qfTitle">${esc(name || '设备')}</span>
        <span class="sv-badge sv-badge--wait" id="qfBadge" role="status"><i class="sv-badge__dot"></i><span id="qfBadgeTxt">连接中</span></span>
      </div>
      <button class="sv-iconbtn" data-act="fullscreen" aria-label="全屏显示（不断开连接）" title="全屏显示（不断开连接）" aria-pressed="false">${ic('expand')}</button>
      <button class="sv-iconbtn sv-iconbtn--line" data-act="disconnect" aria-label="断开连接" title="断开连接">${ic('power')}</button>
    </div></header>
    <main class="sv-stage" id="qfStage">
      <div class="sv-wall" aria-hidden="true"><span class="sv-wall__tag">${ic('monitor')}远程画面</span></div>
      <div class="sv-canvas qf-frame-slot" id="qfFrameSlot" aria-hidden="true"></div>
      <div class="sv-connecting" id="qfConnecting">
        <div class="sv-connection-card">
          <p class="sv-connecting__t" id="qfConnStage" role="status">正在建立会话…</p>
          <p class="sv-connecting__d" id="qfConnDev"><span id="qfConnTarget">目标设备：${esc(name || '')}</span><span id="qfConnElapsed"></span></p>
          <div class="sv-progress" role="progressbar" aria-labelledby="qfConnStage"><div class="sv-progress__bar"></div></div>
          <ol class="sv-stages" id="qfStages">${STAGE_ORDER.map(key =>
            '<li data-stage="' + esc(key) + '"><span class="st-dot"></span><span>' + esc(STAGE_TEXT[key].replace(/^正在/, '').replace(/…$/, '')) +
            '</span><span class="st-t">等待</span></li>').join('')}</ol>
          <p id="qfConnTip" hidden>仍在等待，点左上角返回可取消连接</p>
        </div>
      </div>
      <div class="sv-strip" id="qfStrip" hidden><span class="sv-strip__spin"></span><span class="sv-strip__txt" id="qfStripTxt">连接中断，正在自动重连…</span></div>
      <div class="sv-mask" id="qfMask" role="alertdialog" aria-modal="true" aria-labelledby="qfMaskT" aria-describedby="qfMaskD" tabindex="-1" hidden><div class="sv-card">
        <h2 class="sv-card__t" id="qfMaskT">无法建立会话</h2>
        <p class="sv-card__d" id="qfMaskD"></p>
        <p class="sv-mask-meta" id="qfMaskMeta"></p>
        <div id="qfMaskCands"></div>
        <div class="sv-card__acts">
          <button class="sv-btn sv-btn--primary" data-act="retry">重试</button>
          <button class="sv-btn" data-act="mask-back">返回设备详情</button>
          <button class="sv-btn" data-act="mask-list">回设备列表</button>
          <button class="sv-btn" data-act="copy-log" id="qfCopyLogBtn">复制诊断日志</button>
        </div>
      </div></div>
    </main>
    <form class="sv-input" id="qfInput" hidden>
      <input class="sv-input__field" id="qfInputField" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="send" placeholder="输入命令，点发送或回车落到终端">
      <button class="sv-iconbtn" type="button" data-act="keyboard" id="qfKbBtn" aria-label="召唤键盘">${ic('keyboard')}</button>
      <button class="sv-iconbtn sv-iconbtn--brand" type="submit" aria-label="发送">${ic('send')}</button>
    </form>
    <footer class="sv-tools">
      <div class="sv-seg" role="tablist" aria-label="会话形态">
        <button class="sv-seg__btn" role="tab" aria-selected="${kind === 'desktop'}" data-morph="desktop">${ic('monitor')}<span>桌面</span></button>
        <button class="sv-seg__btn" role="tab" aria-selected="${kind === 'terminal'}" data-morph="terminal">${ic('terminal')}<span>终端</span></button>
        <button class="sv-seg__btn" role="tab" aria-selected="${kind === 'files'}" data-morph="files">${ic('folder')}<span>文件</span></button>
      </div>
      <div class="sv-acts">
        <button class="sv-iconbtn sv-iconbtn--line sv-actbtn" data-act="settings" aria-label="设定">${ic('gear')}<span class="sv-actbtn__lbl">设定</span></button>
        <button class="sv-iconbtn sv-iconbtn--line sv-actbtn" data-act="send-to-phone" aria-label="发送到手机">${ic('phone')}<span class="sv-actbtn__lbl">发送到手机</span></button>
      </div>
    </footer>
    <button class="sv-fsx" data-act="exit-fullscreen" aria-label="退出全屏">${ic('expand')}<span class="sv-fsx__tx">退出全屏</span></button>
    <div class="sv-scrim" id="qfScrimSend" data-open="false" hidden><div class="sv-sheet" role="dialog" aria-modal="true" aria-labelledby="qfSendTtl">
      <div class="sv-sheet__grab"></div>
      <div class="sv-sheet__h"><div class="sv-sheet__hd"><h3 class="sv-sheet__ttl" id="qfSendTtl">发送到手机</h3></div><button class="sv-sheet__x" data-close="qfScrimSend" aria-label="关闭">${ic('x')}</button></div>
      <div class="sv-sheet__b">
        <div id="qfSendList">
          <ul class="sv-opts"><li><button class="sv-opt" role="radio" aria-checked="true"><span class="sv-opt__ic">${ic('phone')}</span><span class="sv-opt__tx"><span class="sv-opt__n">我的手机</span><span class="sv-opt__d">本账号手机控制器，在「我的文件 · 待接收」领取后打开会话</span></span><span class="sv-opt__r"></span></button></li></ul>
          <div class="sp-h14"></div>
          <button class="sv-btn sv-btn--primary" id="qfSendGo">发送</button>
        </div>
        <div id="qfSendSent" hidden>
          <div class="sv-sheet__ok"><span class="sv-sheet__ok-ic">${ic('check')}</span><p class="sv-sheet__ok-tx">已发送到你的手机，正在打开远程桌面</p></div>
          <div class="sp-h14"></div>
          <button class="sv-btn sv-btn--primary" data-close="qfScrimSend">完成</button>
        </div>
        <div id="qfSendFail" hidden>
          <div class="sv-sheet__fail"><span class="sv-sheet__fail-ic">${ic('x')}</span><p class="sv-sheet__fail-tx" id="qfSendFailTxt">指令未能送达手机，请稍后重试。</p></div>
          <div class="sv-state-acts">
            <button class="sv-btn sv-btn--primary" id="qfSendRetry">重试</button>
            <button class="sv-btn" data-close="qfScrimSend">关闭</button>
          </div>
        </div>
      </div>
    </div></div>
    <div class="sv-scrim" id="qfScrimSettings" data-open="false" hidden><div class="sv-sheet" role="dialog" aria-modal="true" aria-labelledby="qfSetTtl">
      <div class="sv-sheet__grab"></div>
      <div class="sv-sheet__h"><div class="sv-sheet__hd"><h3 class="sv-sheet__ttl" id="qfSetTtl">设定</h3></div><button class="sv-sheet__x" data-close="qfScrimSettings" aria-label="关闭">${ic('x')}</button></div>
      <div class="sv-sheet__b">
        <section id="qfDesktopTools" aria-labelledby="qfDeskHeading" hidden>
          <h4 class="sv-sheet__lbl" id="qfDeskHeading">显示与操作</h4>
          <p class="sv-sheet__sub" data-display-info></p>
          <div data-desk-controls hidden>
          <div class="sv-desk-row">
            <select aria-label="远端显示器" data-monitor-choice disabled></select>
            <button class="sv-btn" data-desktop-action="monitor" disabled>切换显示器</button>
          </div>
          <div class="sv-desk-row">
            <select aria-label="画面传输比例" data-stream-choice disabled>
              <option value="1024">100%</option><option value="768">75%</option><option value="512">50%</option>
            </select>
            <button class="sv-btn" data-desktop-action="scale" disabled>预选传输比例</button>
          </div>
          <p class="sv-sheet__sub">比例只调整视频流，须在桌面设置中确认，不改电脑系统分辨率。</p>
          <div class="sv-desk-tools">
            <button class="sv-btn" data-desktop-action="input" disabled>定位键鼠开关</button>
            <button class="sv-btn" data-desktop-action="combo" disabled>选择组合键</button>
            <button class="sv-btn" data-desktop-action="clip" disabled>手动剪贴板</button>
          </div>
          <p class="sv-sheet__sub">组合键须在桌面内点发送。剪贴板仅打开对话框，读取或写入由你选择。</p>
          </div>
          <p class="sv-sheet__sub" role="status" data-tool-feedback></p>
        </section>
        <p class="sv-sheet__lbl" id="qfKbHeading">终端键盘</p>
        <ul class="sv-opts" role="radiogroup" aria-labelledby="qfKbHeading">
          <li><button class="sv-opt" data-kbmode="auto" role="radio" aria-checked="${Sess.kbMode !== 'manual'}"><span class="sv-opt__ic">${ic('keyboard')}</span><span class="sv-opt__tx"><span class="sv-opt__n">自动弹出</span><span class="sv-opt__d">点输入行即唤起键盘</span></span><span class="sv-opt__r"></span></button></li>
          <li><button class="sv-opt" data-kbmode="manual" role="radio" aria-checked="${Sess.kbMode === 'manual'}"><span class="sv-opt__ic">${ic('keyboard')}</span><span class="sv-opt__tx"><span class="sv-opt__n">仅点按召唤</span><span class="sv-opt__d">点键盘按钮才唤起，输入行键盘钮实底常亮</span></span><span class="sv-opt__r"></span></button></li>
        </ul>
        <p class="sv-sheet__lbl" id="qfCapHeading">会话能力（状态未知）</p>
        <ul class="sv-opts" aria-labelledby="qfCapHeading">${capRows}</ul>
        <p class="sv-sheet__lbl">画质策略</p>
        <p class="sv-sheet__sub" role="status"><span id="qfQualityTier">暂无可确认的画质策略</span><span id="qfQualityBp"></span></p>
        <button class="sv-btn" id="qfQualityUpgrade" disabled>申请提升画质档位</button>
        <p class="sv-sheet__sub">升档需网络持续健康 20 秒。当前未接入被控端编码参数回读，策略不代表分辨率、码率或帧率已生效。</p>
        <p class="sv-sheet__lbl">浏览器操作</p>
        <p class="sv-sheet__sub">全屏不可用时改用页面内沉浸模式。按 Esc 或点退出按钮返回，不会断开。系统和浏览器保留的快捷键可能仍在本机生效。</p>
      </div>
    </div></div>
    <div class="sv-scrim" id="qfScrimConfirm" data-open="false" hidden><div class="sv-sheet" role="dialog" aria-modal="true" aria-labelledby="qfCfTtl" aria-describedby="qfCfSub">
      <div class="sv-sheet__grab"></div>
      <div class="sv-sheet__h"><div class="sv-sheet__hd"><h3 class="sv-sheet__ttl" id="qfCfTtl">断开连接？</h3><p class="sv-sheet__sub" id="qfCfSub">断开后可从设备详情重新连接。选择“继续会话”即可回到当前画面。全屏只是放大画面，不会断开。</p></div></div>
      <div class="sv-sheet__f">
        <button class="sv-btn sv-btn--danger" id="qfDiscGo">断开并返回设备详情</button>
        <button class="sv-btn" id="qfDiscList">断开并回设备列表</button>
        <button class="sv-btn" data-close="qfScrimConfirm" id="qfCfCancel">继续会话（不返回）</button>
      </div>
    </div></div>
  </div></div>`;
}
/* Agent 1.3.1: only hand off to the current, authorized engine. No generic
   native bridge, replay, DOM clicks, synthetic keys, screen/image capture or
   clipboard read/write. A menu, local flag or selected option is not a grant. */
function wireDesktopTools(root, closeSheet) {
  const panel = root.querySelector('#qfDesktopTools');
  const info = panel.querySelector('[data-display-info]');
  const controls = panel.querySelector('[data-desk-controls]');
  const result = panel.querySelector('[data-tool-feedback]');
  const monitor = panel.querySelector('[data-monitor-choice]');
  const display = panel.querySelector('[data-desktop-action="monitor"]');
  const scale = panel.querySelector('[data-stream-choice]');
  const items = [...panel.querySelectorAll('[data-desktop-action]')];
  const owner = S.user, auth = S.sessGen;
  let shown = null, pending = null, notice = null;
  const text = (el, value) => { if (el.textContent !== value) el.textContent = value; };
  const label = id => id === 65535 ? '全部显示器' : '显示器 ' + id;
  function visible(el) {
    if (!el?.isConnected || el.matches(':disabled') || el.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    if (el.checkVisibility && !el.checkVisibility({visibilityProperty:true,opacityProperty:true})) return false;
    const style = el.ownerDocument.defaultView.getComputedStyle(el);
    return el.getClientRects().length > 0 && style.visibility === 'visible' && style.opacity !== '0';
  }
  // Read-only observation during a switch may outlive the healthy badge.
  // Only read() (fresh picture + stable input) can enable a tool or initiate it.
  function inspect() {
    try {
      if (root !== Sess.root || !Sess.active || !Sess.adopted || Sess.vm !== 11 || Sess.effVm !== 11 ||
          document.getElementById('shellRoot')?.hidden !== false ||
          Sess.state !== 'connected' || Sess.recovery || navigator.onLine === false ||
          !owner || S.user !== owner || S.sessGen !== auth || S.auth !== 'in' || S.license?.username !== owner ||
          S.license.forceLogout || QFHooks.isRestrictedEntry() || Sess.identityCheck !== 'match' ||
          QF_PRE.frame !== Sess.frame || QF_PRE.owner !== owner || QF_PRE.nodeid !== Sess.nodeid ||
          !Sess.frame?.isConnected || !Sess.nodeid || document.querySelector('#modalRoot .mask')) return null;
      const w = Sess.frame.contentWindow, doc = Sess.frame.contentDocument;
      if (!sessionFrameTarget(w) || !sessInputReady() || !doc ||
          !/^\s*(?:connected\b|已连接)/i.test(doc.getElementById('deskstatus')?.textContent || '')) return null;
      const el = id => doc.getElementById(id);
      const d = w.desktop, m = d.m, node = w.currentNode;
      if (d.contype !== 1 || !node?._id || d.nodeid !== node._id || !node.meshid || !w.meshes?.[node.meshid] ||
          !node.agent || !Number.isInteger(node.agent.id) || node.agent.id === 14 || !(node.conn & 1) ||
          !w.userinfo?._id || w.userinfo.name !== owner || !Number.isInteger(w.features2) || (w.features2 & 0x2000) ||
          typeof w.GetNodeRights !== 'function' || !visible(el('DeskControl'))) return null;
      // Same effective rights check as the engine's updateDesktopButtons.
      // Unknown, view-only or restricted input always stays in the host UI.
      const rights = w.GetNodeRights(node);
      if (!Number.isInteger(rights) || rights < 0 || rights > 0xffffffff ||
          (rights !== 0xffffffff && (!(rights & 8) || (rights & (256 | 4096))))) return null;
      const combo = el('deskkeys'), clip = el('DeskClip'), prefs = el('deskActionsSettings');
      const choices = el('d7bitmapscaling');
      const nativeScales = choices?.tagName === 'SELECT' ? [...choices.options].filter(o => !o.disabled).map(o => o.value) : [];
      const map = m.displays, current = m.selectedDisplay, group = el('DeskMonitorSelectionSpan');
      let ids = [];
      if (map && typeof map === 'object' && Number.isInteger(current) && visible(group) &&
          typeof m.SetDisplay === 'function' && typeof m.GetDisplayNumbers === 'function') {
        ids = Object.keys(map).filter(key => /^(0|[1-9][0-9]{0,4})$/.test(key) && Number(key) <= 65535 &&
          group.contains(el('DeskMonitorSelectionX' + key)) && visible(el('DeskMonitorSelectionX' + key))).map(Number);
        if (ids.length < 2 || !ids.includes(current)) ids = [];
      }
      const nav = QF_PRE.navGen, canvas = el('Desk');
      return { w, doc, d, m, node, nav, canvas, map, current, ids, combo, choices,
        gen:Sess.gen, attempt:Sess.attemptGen, frame:Sess.frame, target:node._id, user:w.userinfo._id,
        enabled:{
          input:visible(el('DeskControl')),
          combo:visible(combo) && !!combo.options?.length && visible(el('DeskWD')) && typeof w.deskSendKeys === 'function',
          clip:visible(clip) && ![11,16].includes(node.agent.id) && (w.features2 & 0x1800) !== 0x1800 &&
            w.desktopsettings?.autoclipboard === false && typeof w.showDeskClip === 'function',
          scale:visible(prefs) && typeof w.showDesktopSettings === 'function' && typeof m.SendCompressionLevel === 'function' &&
            [...scale.options].every(o => nativeScales.includes(o.value)),
          monitor:ids.length > 1
        }};
    } catch (e) { return null; }
  }
  function read(snapshot = inspect()) {
    return snapshot && desktopDrawn() && Sess.sm?.state === 'HEALTHY' ? snapshot : null;
  }
  function same(a,b) {
    return !!a && !!b && a.nav === b.nav && a.doc === b.doc && a.d === b.d && a.m === b.m &&
      a.gen === b.gen && a.attempt === b.attempt && a.frame === b.frame && a.target === b.target &&
      a.user === b.user && a.node === b.node && a.canvas === b.canvas;
  }
  function finishSelection(live, message) {
    const p = pending.paint;
    p.selection = null;
    if (!pending.confirmed) {
      invalidateDesktopPaint(p);
      excludeQueuedPaint(p);
    }
    pending = null;
    notice = live && message ? {live, message, paint:p, epoch:p.epoch} : null;
    Sess.layers?.sync();
  }
  function sampleSelection(live) {
    const req = pending, p = req.paint;
    if (!same(req.source,live) || desktopPaint !== p || p.renderer !== live.m ||
        p.listener !== live.m.onPreDrawImage) { finishSelection(null); return; }
    if (!live.enabled.monitor || performance.now() - req.at >= 5000) {
      finishSelection(live,req.accepted ? '未收到所选显示器的新画面，请核对桌面。' : '未收到目标显示器回读，请核对桌面。');
      return;
    }
    // Consume mismatching lists too: mutating selectedDisplay on an old
    // response cannot retroactively turn it into an acknowledgement.
    if (req.map !== live.map || (req.accepted && live.current !== req.id)) {
      req.accepted = req.map !== live.map && live.current === req.id;
      req.map = live.map;
      invalidateDesktopPaint(p);
      // Decodes already queued at read-back may belong to the previous
      // display. Retain only their identities, never the picture payload.
      excludeQueuedPaint(p);
    }
    if (req.accepted && p.drawn && desktopDrawn()) {
      req.confirmed = true;
      finishSelection(live,'引擎报告已选' + label(req.id) + '，已收到新绘制。请核对实际画面。');
    }
  }
  function refresh() {
    const hidden = panel.closest('.sv-scrim').hidden;
    if (hidden && !pending) {
      shown = null;
      if (!desktopPaint || Sess.state !== 'connected') notice = null;
      return;
    }
    const currentView = inspect();
    if (pending) sampleSelection(currentView);
    if (notice && (!same(notice.live,currentView) || notice.live.current !== currentView.current ||
        notice.paint !== desktopPaint || notice.epoch !== desktopPaint.epoch)) notice = null;
    if (hidden) { shown = null; return; }
    panel.hidden = Sess.vm !== 11;
    const live = pending ? null : read(currentView), changed = !same(shown,live);
    controls.hidden = !live && !pending;
    text(result,pending ? (pending.accepted ? '引擎报告已选' + label(pending.id) + '，等待新画面…' :
      '正在等待显示器回读…') : notice?.message || '');
    if (!live) {
      shown = null;
      text(info,currentView ? '画面或输入尚未确认，工具暂不可用。' :
        '当前会话未确认操作权限。仅在受支持的已授权桌面显示可用工具。');
      if (!pending) monitor.replaceChildren();
      items.forEach(b => { b.disabled = true; });
      monitor.disabled = scale.disabled = true;
      return;
    }
    const {canvas,ids,current} = live;
    const pixels = canvas.width + ' × ' + canvas.height;
    const local = Number(window.devicePixelRatio);
    const density = Number.isFinite(local) && local > 0 ? ' · 本机像素比 ' + Number(local.toFixed(2)) : '';
    text(info,'当前画布 ' + pixels + density + (ids.length ? ' · 引擎选择：' + label(current) : '') + '。远端系统分辨率与 DPI 未上报。');
    if (changed || ids.join() !== shown.ids.join() || current !== shown.current) {
      monitor.replaceChildren(...ids.map(id => new Option(label(id),String(id),false,id === current)));
      if (!ids.length) monitor.add(new Option('暂无可切换显示器',''));
      if (changed) scale.value = '1024';
    }
    shown = live;
    items.forEach(b => { b.disabled = !live.enabled[b.dataset.desktopAction]; });
    scale.disabled = !live.enabled.scale;
    monitor.disabled = !live.enabled.monitor;
    display.disabled ||= monitor.value === String(current);
  }
  monitor.onchange = refresh;
  for (const btn of items) btn.onclick = ev => {
    if (!ev.isTrusted || !btn.isConnected || btn.disabled || pending || panel.hidden ||
        panel.closest('.sv-scrim').dataset.open !== 'true' || document.visibilityState !== 'visible') return;
    const live = read(), action = btn.dataset.desktopAction;
    if (!same(shown,live) || !live.enabled[action] || live.map !== shown.map || live.current !== shown.current) {
      refresh(); text(result,'会话或权限已变化，请重新确认。'); return;
    }
    try {
      if (action === 'monitor') {
        const id = Number(monitor.value);
        if (!live.ids.includes(id) || id === live.current) return;
        const paint = desktopPaint;
        notice = null;
        pending = paint.selection = {id,paint,source:live,map:live.map,at:performance.now(),accepted:false,
          valid:() => same(live,inspect())};
        invalidateDesktopPaint(paint);
        // No replay or sticky preference. Recheck this exact renderer and
        // grant after the user action, before its one passive list query.
        live.m.SetDisplay(id);
        const after = inspect();
        if (same(live,after) && after.enabled.monitor && desktopPaint === paint && paint.renderer === live.m &&
            paint.listener === live.m.onPreDrawImage) live.m.GetDisplayNumbers();
        setBadge(root,'retry','画面确认中');
        return;
      }
      // Focus is handed back only after the sheet releases its own inert.
      closeSheet('qfScrimSettings');
      Sess.layers.sync();
      if (Sess.frame.inert || !same(live,read())) return;
      const focus = el => { el.scrollIntoView({block:'nearest'}); el.focus({preventScroll:true}); };
      if (action === 'input') focus(live.doc.getElementById('DeskControl'));
      if (action === 'combo') focus(live.combo); // user chooses and presses native Send
      if (action === 'clip') live.w.showDeskClip(); // blank dialog, no clipboard operation
      if (action === 'scale') {
        const value = scale.value;
        live.w.showDesktopSettings();
        // Changing the visible selection is local only: OK remains a separate
        // user decision in the engine. No synthetic events or silent writes.
        if (live.w.xxdialogMode === 7 && visible(live.choices) &&
            live.doc.getElementById('d7bitmapscaling') === live.choices &&
            ['512','768','1024'].includes(value)) {
          live.choices.value = value;
          focus(live.choices);
        }
      }
    } catch (e) {
      if (pending) { finishSelection(null); setBadge(root,'retry','画面确认中'); }
      else refresh();
      toast('当前会话工具不可用，请核对连接。','warn');
    }
  };
  return {refresh, switching:() => !!pending};
}

/* ---------- 会话视图 ---------- */
Views.session = function (view) {
  teardownSession(true);
  QF_SESS_CTX = null;
  renderPendingCoreGateway(view);
};

function sessionDeepLinkCurrent() { return sessionDeepLink(Sess.nodeid, Sess.vm); }
/* 框导航唯一通道：恒走框内 location.replace —— 框 src 赋值会在联合历史里新增条目，
   且当框的当前条目落后于顶层条目时，提交瞬间把顶层 URL 回卷到框上次导航时的位置
   （影子 rig 实证：会话中切换设备被打回旧会话），replace 只覆写框的当前条目、
   不新增、不回卷（phase-0 条 12「SPA 接管返回语义」的落地式）。 */
function frameNavigate() {}
async function buildSessionFrame(view) { renderPendingCoreGateway(view); }

function syncSessionFrameGeometry() {
  const f = Sess.frame, slot = document.getElementById('qfFrameSlot');
  if (!f || !slot || !slot.isConnected) return;
  const r = slot.getBoundingClientRect();
  f.style.left = r.left + 'px'; f.style.top = r.top + 'px';
  f.style.width = Math.max(0, Math.round(r.width)) + 'px'; f.style.height = Math.max(0, Math.round(r.height)) + 'px';
  try { const br = getComputedStyle(slot).borderRadius; if (br) f.style.borderRadius = br; } catch (e) {}
}

function onFrameLoad(view, gen) {
  // W-08：onload 首行双重世代校验（armFrameLoad 的闭包已验过一次，此处再验
  // 直接调用方传的世代——复用分支同步调用时 gen 即当前 Sess.gen）。
  if (gen != null && gen !== Sess.gen) return;
  if (!Sess.active) return;
  injectFrameGuard();
  if (Sess.sentinelTimer) desktopDrawn();
  injectFrameReady(); // §5.1：往框内插 ready 探针脚本（同源才插得进，跨域降级见该函数）
  if (Sess.stage === 'iframe-attach') setStage(view, 'iframe-load');
  if (Sess.pendingVm) {
    const pv = Sess.pendingVm, pg = Sess.pendingGen;
    Sess.pendingVm = 0; Sess.morphRetryAt = 0;
    /* DS P2-1：消费时校验世代——待办形态须为当前会话世代登记者，
       跨会话/跨构建残留一律丢弃，不把下一会话切去旧形态。 */
    if (pv !== Sess.linkedVm && pg === Sess.gen) { if (tryGo(pv)) { Sess.linkedVm = pv; Sess.effVm = pv; Sess.effKind = Sess.kind; Sess.morphPrev = null; Sess.morphTries = 0; } }
  }
}
function injectFrameGuard() {
  try {
    const doc = Sess.frame && Sess.frame.contentDocument;
    if (!doc || !doc.head || doc.getElementById('qfGuardStyle')) return;
    const st = doc.createElement('style');
    st.id = 'qfGuardStyle';
    st.textContent = '#masthead,#page_leftbar,#topbar,#footer{display:none!important}';
    doc.head.appendChild(st);
  } catch (e) {}
}
/* §5.1 webapp-ready 探针（2.4.5 P1 增强，非必选项的落地）：
   与 injectFrameGuard 同位置、同源检查——往框内插一段小脚本，等引擎出现
   currentNode 或 #deskstatus 即向父层 postMessage qf-remote-webapp-ready。
   父层监听（wireSession 里注册）验 event.source 与 event.origin，防任意页面冒充。
   插不进去（跨域直连 :8443）或 MC 页升级覆盖导致脚本丢失时，不死等消息：
   onFrameLoad 后 15 秒仍按 probe 信号推进（哨兵的 webapp-ready 超时分支里，
   probe 已为 binding 即视为引擎已起、直接进 peer-connecting，不落超时遮罩）。 */
function injectFrameReady() {
  try {
    const f = Sess.frame;
    const doc = f && f.contentDocument;
    if (!doc || !doc.head || doc.getElementById('qfReadyScript')) return;
    const sc = doc.createElement('script');
    sc.id = 'qfReadyScript';
    sc.textContent = '(function(){var done=false;function fire(){if(done)return;done=true;try{window.parent.postMessage({type:"qf-remote-webapp-ready"},location.origin);}catch(e){}}'
      + 'function check(){try{if(window.currentNode||document.getElementById("deskstatus")){fire();return;}}catch(e){}setTimeout(check,300);}'
      + 'if(document.readyState==="complete")check();else window.addEventListener("load",check);setTimeout(check,300);})();';
    doc.head.appendChild(sc);
  } catch (e) { /* 跨域插不进：哨兵按 probe 信号降级，不报错、不卡住 */ }
}
function onWebappReadyMessage(ev) {
  try {
    if (!ev || !ev.data || ev.data.type !== 'qf-remote-webapp-ready') return;
    if (!Sess.active || !Sess.frame || Sess.state !== 'connecting') return; // RC01 绑定当前连接尝试
    if (ev.source !== Sess.frame.contentWindow) return;
    if (ev.origin !== location.origin) return;
    if (Sess.webappReady) return;
    Sess.webappReady = true;
    try { console.debug('[qf-sess] webapp-ready 收到。'); } catch (e) {}
    Sess.lastProgressAt = performance.now();
    if (Sess.stage === 'webapp-ready' || Sess.stage === 'iframe-load') {
      const view = $('#view');
      if (view) setStage(view, 'peer-connecting');
    }
  } catch (e) {}
}
function tryGo(vm) {
  try {
    const w = Sess.frame && Sess.frame.contentWindow;
    if (w && typeof w.go === 'function') { w.go(vm); return true; }
  } catch (e) {}
  return false;
}

// The legacy engine target is retired in the 3.0 Web surface.
function sessionFrameTarget() { return false; }

/* W-02 阶段超时落点：专用码＋阶段名＋已耗时间＋connectN/重载信息（文案见
   showSessionMask 的 TIMEOUT_* 分支）。同时记 lastFail，供 W-04 复用门禁。 */
function failStage(view, code, stageName) {
  Sess.state = 'failed';
  Sess.lastFailCode = code; Sess.lastFailNodeid = Sess.nodeid; Sess.lastFailVm = Sess.vm;
  showSessionMask(view, code, { stage: stageName, elapsedMs: Math.round(performance.now() - Sess.t0), connectN: Sess.connectN || 0, reloaded: !!Sess.reloaded, preflight: Sess.preflight || null });
}

/* 哨兵：onload＋8 秒同源尺寸/结构观察＋三级错误卡（空白/被拒/无 id），
   兼容模式顶层打开为用户主动触发的第 3 级（DS-DESIGN 哨兵规格）。
   2.4.5（W-02/W-07）：阶段超时阶梯——iframe-attach 8s / iframe-load 12s /
   webapp-ready 15s / peer-connecting 25s / video-ready 20s；总闸 30 秒兜底
   （深查原规格：总闸缩到 30 秒且只重载一次的语义不变——连接 20 秒未完成
   自动重载一次，Sess.reloaded 只许一次，总闸按首次 t0 计、不因重载顺延；
   任一阶段超时或总闸到即按该阶段落专用码遮罩）。
   lost 态（RC-04）：离线等待不消耗 5 次重试；恢复仍需本次画面，最多等 60 秒，
   取消、拒绝或耗尽转为手动重试。不自动重建，不缓存输入。 */
let sentinelGen = 0;
function startSentinel(view) {
  stopSentinel(); // RC02 重建/重试先取消上一轮，任一时刻至多一条有效轮询
  const myGen = ++sentinelGen;
  const mySessGen = Sess.gen;
  let tickN = 0, transportSamples = 0;
  desktopDrawn();
  const tick = () => {
    if (myGen !== sentinelGen || mySessGen !== Sess.gen || !Sess.active || !Sess.frame) return;
    tickN++;
    Sess.sentinelTimer = setTimeout(tick, tickN < 12 ? 250 : 700); // RC04 单句柄替换，不进 timers 数组
    /* 顶层 URL 规范化守卫（条 12）：引擎内部历史若把顶层 URL 回卷到别处，
       以 replaceState 静默复位本会话路由（不触发渲染）；用户退出走 popstate
       链与 exitSession（Sess.active 先置假），不被本守卫打架。 */
    try { const want = '#session/' + encodeURIComponent(Sess.name || Sess.nodeid); if (location.hash !== want) history.replaceState(null, '', want); } catch (e) {}
    injectFrameGuard();
    /* URL 规范化守卫：框内逃逸（丢 qfm 标记）拉回 hide 形态，上限 3 次防循环；
       X-18：第 4 次逃逸不再放任，直接落 FAIL 遮罩（不再是裸引擎页、无提示）。 */
    try {
      const href = Sess.frame.contentWindow.location.href;
      if (href && href.indexOf('about:blank') !== 0 && href.indexOf('qfm=') < 0 && Sess.state !== 'failed') {
        if (Sess.guardN < 3) {
          Sess.guardN++;
          armFrameLoad(view, () => onFrameLoad(view, Sess.gen)); // W-08：拉回导航也重装世代校验
          frameNavigate(sessionDeepLinkCurrent());
          if (!Sess.guardToastShown) { Sess.guardToastShown = true; toast('已回到会话界面。', 'info'); }
          return;
        }
        Sess.state = 'failed'; showSessionMask(view, 'FAIL', { reason: 'guard-escape' }); return;
      }
    } catch (e) {}
    const offline = navigator.onLine === false;
    if (offline && Sess.state === 'connected') { setLost(view, true); return; }
    if (Sess.state === 'lost') {
      const episode = Sess.recovery;
      if (!episode || !episode.owns()) { sessReconnectStopped(view, 'credential'); return; }
      if (performance.now() - Sess.lostSince >= 60000) { sessReconnectStopped(view, 'exhausted'); return; }
      if (offline) { transportSamples = 0; return; }
    }
    const p = probeFrame();
    // Keep the two-sample transport threshold for manual access. Only the
    // independent evidence below can advance desktop VIDEO_FIRST_FRAME.
    const desktop = Sess.vm === 11;
    const drawn = desktopDrawn();
    const readyProbe = desktop && p === 'connected' && !drawn ? 'videopending' : p;
    const input = sessInputReady();
    transportSamples = desktop && p === 'connected' ? Math.min(2, transportSamples + 1) : 0;
    const canShow = () => desktop ? transportSamples >= 2 : p === 'connected' && (!Sess.sm || Sess.sm.state === 'HEALTHY');
    const now = performance.now();
    if (p !== Sess.lastProbe) { Sess.lastProbe = p; Sess.lastProgressAt = now; }
    Sess.lastProbeAt = now;
    if (p === 'connected') Sess.lastConnectedProbeAt = now;
    if (p === 'reject') { Sess.state = 'failed'; showSessionMask(view, 'REJECT', null); return; }
    if (Sess.state === 'connecting') {
      refreshStageClock(view);
      // The shell can show a usable manual view even when no observer is available.
      if (Sess.sm) {
        Sess.sm.observe(readyProbe, { inputReady: input }, now);
        const to = Sess.sm.checkTimeout(now);
        if (to && to.failed && to.failed.state === 'INPUT_READY') { failStage(view, 'TIMEOUT_INPUT_READY', 'input-ready'); return; }
      }
      if (canShow()) { setConnected(view, readyProbe, input); return; }
      if (p === 'videopending') {
        if (Sess.stage !== 'video-ready') setStage(view, 'video-ready');
        else if (now - Sess.stageAt > 20000) { failStage(view, 'TIMEOUT_VIDEO_READY', 'video-ready'); return; }
      } else if (p === 'binding') {
        if (Sess.stage === 'iframe-load') setStage(view, 'webapp-ready');
        else if (Sess.stage === 'webapp-ready' && Sess.webappReady) setStage(view, 'peer-connecting');
        else if (Sess.stage === 'webapp-ready' && now - Sess.stageAt > 15000) {
          // §5.1 fallback：15 秒没收到 ready 消息、但 probe 已是 binding——
          // 引擎已起（消息丢了或同源注入不可用），按 probe 信号推进，不死等。
          setStage(view, 'peer-connecting');
        }
      }
      // 阶段超时阶梯（每阶段只看本阶段内耗时）＋总闸 30 秒兜底（W-02 深查原规格）。
      if (Sess.stage === 'iframe-attach' && now - Sess.stageAt > 8000) { failStage(view, 'TIMEOUT_IFRAME_LOAD', 'iframe-attach'); return; }
      if (Sess.stage === 'iframe-load' && now - Sess.stageAt > 12000) { failStage(view, 'TIMEOUT_IFRAME_LOAD', 'iframe-load'); return; }
      if (Sess.stage === 'webapp-ready' && !Sess.webappReady && now - Sess.stageAt > 15000 && p === 'blank') { failStage(view, 'TIMEOUT_WEBAPP_READY', 'webapp-ready'); return; }
      if (Sess.stage === 'peer-connecting' && now - Sess.stageAt > 25000) { failStage(view, 'TIMEOUT_PEER_CONNECTING', 'peer-connecting'); return; }
      // W-02：连接 20 秒未完成且尚未重载过，自动重载一次（只许一次）：重建帧、
      // 阶段回到 iframe-attach、连接计数清零；总闸按首次 t0 计，不因重载顺延，
      // 重载后最多再给 10 秒（30 秒总闸到即 FAIL）。failStage 经 reloaded 透传，
      // FAIL 遮罩「已自动重载过一次」只在真的重载过时才出现（非死文案）。
      if (!Sess.reloaded && now - Sess.t0 > 20000 && now - (Sess.lastProgressAt || Sess.t0) > 8000) { // RC06 有进展不重载
        Sess.reloaded = true; Sess.connectN = 0;
        setStage(view, 'iframe-attach');
        armFrameLoad(view, () => onFrameLoad(view, Sess.gen)); // W-08：重载导航也重装世代校验
        try { frameNavigate(sessionDeepLinkCurrent()); } catch (e) {}
        try { console.debug('[qf-sess] 连接 20 秒未完成，自动重载一次。'); } catch (e2) {}
        return;
      }
      if (now - Sess.t0 > 30000) { failStage(view, 'TIMEOUT', 'connecting'); return; }
    } else if (Sess.state === 'connected') {
      if (p === 'lost') { setLost(view); return; }
      // A status sample is not proof of decoded motion or actual remote input.
      updateSessionReadiness(view, readyProbe, input, now);
      retryPendingMorph(view); // X-11：已连接态待办形态到点自动再试一次 go()（只一次，两次失败才弹确认）
      if (p === 'blank') {
        if (!Sess.blankSince) Sess.blankSince = now;
        else if (now - Sess.blankSince > 16000) { Sess.state = 'failed'; showSessionMask(view, 'FAIL', null); return; }
      } else Sess.blankSince = 0;
    } else if (Sess.state === 'lost') {
      /* S-075：lost 态同样喂状态机（重连恢复须再走一遍 input 段才显已连接）。 */
      if (Sess.sm) Sess.sm.observe(readyProbe, { inputReady: input }, now);
      const ctl = Sess.reconnectCtl;
      // Browser 'online' and an old Connected label are not proof that this
      // network can carry a new picture. Never transmute a pending admission
      // into a successful reconnect just because the old DOM was left behind.
      if (canShow() && !ctl?._issuePending && !ctl?.ticket && !qfIsCredentialFailure(ctl?.lastError) &&
          (!Sess.recovery.requireDraw || drawn)) { setConnected(view, readyProbe, input); return; }
      if (p === 'reject') { Sess.state = 'failed'; showSessionMask(view, 'REJECT', null); return; }
      // RC-04 owns bounded attempts. The sentinel alone admits a new surface.
    }
  };
  Sess.sentinelTimer = setTimeout(tick, 250);
}
/* S-075 desktop evidence: the legacy status/size probe still owns transport
   and manual view access. It is not a draw receipt or an input receipt.
   Upstream renderer resets its tile counters on drain and FirstDraw on
   resize. Observe only a free renderer notification; never wrap drawImage,
   read canvas pixels, inspect the tile payload or issue a test operation. */
let desktopPaint = null;
function invalidateDesktopPaint(p) {
  if (p.drawn && Sess.vm === 11 && Sess.sm === p.sm) p.sm?.reset(performance.now());
  p.drawn = false;
  p.epoch++;
}
function releaseDesktopPaint() {
  const p = desktopPaint;
  desktopPaint = null;
  if (!p) return;
  p.observer?.disconnect();
  try { p.release?.(); } catch (e) {}
}
function desktopBound(w, desk) {
  const d = w?.desktop, m = d?.m, cn = w?.currentNode;
  return !!Sess.nodeid && !!cn && bareNodeId(cn._id || cn.id || cn.nodeid) === Sess.nodeid &&
    bareNodeId(d?.nodeid) === Sess.nodeid && d.State === 3 && m?.State === 3 &&
    desk instanceof w.HTMLCanvasElement && m.CanvasId === desk && m.Canvas?.canvas === desk;
}
// Listen to native monitor changes too, including changes outside our sheet.
// A list identifies the engine selection, never what is on the display.
function excludeQueuedPaint(p) {
  const queue = p.renderer?.PendingOperations;
  if (Array.isArray(queue)) p.excluded = new WeakSet(queue.filter(Array.isArray));
}
function displayMatches(p, m) {
  if (p.selected !== m.selectedDisplay) {
    p.selected = m.selectedDisplay;
    invalidateDesktopPaint(p);
  }
  const req = p.selection;
  return !req || (req.accepted && req.id === p.selected && req.map === m.displays);
}
function desktopDrawn() {
  try {
    const frame = Sess.frame, doc = frame?.contentDocument, w = frame?.contentWindow;
    const status = doc?.getElementById('deskstatus'), desk = doc?.getElementById('Desk');
    if (!Sess.active || navigator.onLine === false || Sess.vm !== 11 || !status || !desk ||
        !sessionFrameTarget(w)) { releaseDesktopPaint(); return false; }
    let p = desktopPaint;
    if (!p || p.desk !== desk || p.status !== status || p.nav !== QF_PRE.navGen || p.gen !== Sess.gen || p.sm !== Sess.sm ||
        p.attempt !== Sess.attemptGen || p.owner !== S.user || p.auth !== S.sessGen || p.target !== Sess.nodeid) {
      releaseDesktopPaint();
      p = desktopPaint = {desk, status, nav:QF_PRE.navGen, gen:Sess.gen, sm:Sess.sm, drawn:false, epoch:0,
        attempt:Sess.attemptGen, owner:S.user, auth:S.sessGen, target:Sess.nodeid};
      // Arm on status changes as well as polls: a static desktop might send
      // just one picture between ticks. Width/height assignment clears it.
      p.observer = new MutationObserver(changes => {
        if (desktopPaint !== p) return;
        if (changes.some(r => r.target === desk)) invalidateDesktopPaint(p);
        desktopDrawn();
      });
      p.observer.observe(status, {childList:true, characterData:true, subtree:true});
      p.observer.observe(desk, {attributes:true, attributeFilter:['width','height']});
    }
    const d = w.desktop, m = d?.m;
    const linked = desktopBound(w, desk) && m.protocol === 2 && Array.isArray(m.PendingOperations) &&
      typeof m.DoPendingOperations === 'function' && /^\s*(?:connected\b|已连接)/i.test(status.textContent);
    if (p.release && (!linked || p.engine !== d || p.renderer !== m || m.onPreDrawImage !== p.listener)) p.release();
    if (!linked) return false;
    if (!p.release) {
      if (m.onPreDrawImage != null) return false; // never displace another subscriber
      const own = Object.prototype.hasOwnProperty.call(m, 'onPreDrawImage'), prior = m.onPreDrawImage;
      p.engine = d; p.renderer = m;
      const listener = p.listener = () => {
        try {
          if (desktopPaint !== p || p.listener !== listener || m.onPreDrawImage !== listener) return;
          const changes = p.observer.takeRecords();
          if (changes.some(r => r.target === desk)) invalidateDesktopPaint(p);
          if (changes.some(r => r.target !== desk)) desktopDrawn();
          if (p.listener !== listener || w.desktop !== d || d.m !== m) return;
          if (!displayMatches(p,m) || p.drawn) return;
          // Pre-draw also fires on copy, cancellation and decode failure.
          // Only a picture removed from the queue *after* drawImage returned
          // has had its payload slot deleted by this renderer.
          const op = m.PendingOperations.find(row => row?.[0] === m.TilesDrawn + 1);
          if (op?.[1] !== 2 || !(2 in op) || p.excluded?.has(op)) return;
          const epoch = p.epoch;
          queueMicrotask(() => {
            try {
              if (desktopPaint === p && !p.drawn && p.listener === listener &&
                  !(2 in op) && !m.PendingOperations.includes(op) && w.desktop === d && d.m === m &&
                  desktopBound(w, desk) && sessionFrameTarget(w) && displayMatches(p,m) &&
                  epoch === p.epoch && !m.Canvas.isContextLost?.() &&
                  (!p.selection || p.selection.valid())) p.drawn = true;
            } catch (e) {}
          });
        } catch (e) {} // telemetry must never interrupt a render
      };
      p.release = () => {
        invalidateDesktopPaint(p);
        p.listener = p.engine = p.renderer = p.release = null;
        if (m.onPreDrawImage === listener) {
          if (own) m.onPreDrawImage = prior; else delete m.onPreDrawImage;
        }
      };
      m.onPreDrawImage = listener;
    }
    return displayMatches(p,m) && p.drawn && desk.clientWidth > 0 && desk.clientHeight > 0 && !m.Canvas.isContextLost?.();
  } catch (e) { releaseDesktopPaint(); return false; }
}
/* Local input readiness only: no simulated key, click or remote acknowledgement. */
function sessInputReady() {
  try {
    const w = Sess.frame && Sess.frame.contentWindow;
    if (!w) return false;
    if (Sess.vm !== 11) return !!(Sess.vm === 12 ? w.terminal : w.files) && frameNodeMatches(w);
    const doc = Sess.frame.contentDocument, toggle = doc.getElementById('DeskControl');
    const group = doc.getElementById('DeskControlSpan');
    return desktopBound(w, doc.getElementById('Desk')) && w.xxcurrentView === 11 &&
      !w.xxdialogMode && w.desktop.m.stopInput === false &&
      !!group && !group.hidden && group.style.display !== 'none' && group.contains(toggle) &&
      toggle.type === 'checkbox' && toggle.checked === true && !toggle.hidden && !toggle.matches(':disabled');
  } catch (e) { return false; }
}
function probeFrame() {
  let doc = null, w = null;
  try { w = Sess.frame.contentWindow; doc = Sess.frame.contentDocument; } catch (e) { return 'blank'; }
  if (!doc || !doc.body) return 'blank';
  /* 身份先行：框内当前文档必须是本会话目标设备的融合页——预热暖页（qfm=warm）
     本身也带桌面画布与 Connected 字样，帧导航未提交时误判「已连接」即假绿
     （影子 rig 重载荷实证）。非目标文档一律按绑定中处理。 */
  try {
    if (/login/i.test(w.location.pathname || '') || doc.querySelector('#loginform, form[action*="login" i]')) return 'reject';
    if (!sessionFrameTarget(w)) return 'binding';
  } catch (e) { return 'binding'; }
  const st = doc.querySelector('#deskstatus');
  const stTxt = st ? String(st.textContent || '') : '';
  if (/disconnect|not connected|断开|未连接/i.test(stTxt)) return 'lost';
  const desk = doc.querySelector('#Desk');
  /* W-05：桌面形态的「已连接」须三重成立——状态文本给出完整 Connected（Connecting
     不算）＋画布有尺寸＋引擎会话对象真实存在且 currentNode 是本台设备（只看
     文本与画布会在引擎尚在加载/串设备时假绿）。文本已 Connected 但画布仍为 0
     时回 videopending（引擎已连、画面通道未就绪，走 video-ready 阶段超时）。 */
  if (Sess.vm === 11 && (/^\s*connected\b/i.test(stTxt) || stTxt.indexOf('已连接') >= 0)) {
    if (desk && desk.width > 10 && desk.height > 10 && w.desktop && frameNodeMatches(w)) return 'connected';
    if (desk) return 'videopending'; // 画布元素已在、但尺寸/会话对象未就绪：画面通道未就绪
    // #Desk 元素尚未出现：仍在绑定中，落到下方的 binding/blank 判定
  }
  /* X-19：终端/文件形态不再只看容器 offsetParent（静态容器加载完即存在，与
     通道连通无关）。终端须引擎终端会话对象存在且 currentNode 是本台；文件须
     列表容器已渲染出条目或明确的空目录文案。未达标一律判 binding（继续等），
     宁可晚绿、不假绿。 */
  if (Sess.vm === 12) {
    const p12 = doc.querySelector('#p12');
    if (p12 && p12.offsetParent !== null && w.terminal && frameNodeMatches(w)) return 'connected';
  }
  if (Sess.vm === 13) {
    const p13 = doc.querySelector('#p13');
    if (p13 && p13.offsetParent !== null) {
      const txt = String(p13.textContent || '').trim();
      const hasEntry = !!p13.querySelector('[data-file], .file') || /\.(txt|pdf|zip|png|jpg|jpeg|docx?|xlsx?|mp4|mp3)\b/i.test(txt);
      const emptyNote = /空目录|没有文件|暂无文件|empty/i.test(txt);
      if (hasEntry || emptyNote) return 'connected';
    }
  }
  if (desk || doc.querySelector('#p11')) return 'binding';
  return 'blank';
}
function updateSessionReadiness(view, probe, available, now) {
  const sample = Sess.sm && Sess.sm.observe(probe, { inputReady: available }, now);
  paintSessionReadiness(view, probe, available, sample?.healthy);
}
function paintSessionReadiness(view, probe, available, healthy) {
  if (healthy && Sess._restoredByReconnect) {
    Sess._restoredByReconnect = false;
    try { toast(t('reconnect.restored'), 'ok'); } catch (e) {}
  }
  if (healthy) setBadge(view, '', '会话已连接');
  else setBadge(view, 'retry', probe === 'connected' && !available ? '输入待确认' : '画面确认中');
}
function setBadge(view, kind, txt) {
  Sess.desktopTools?.refresh();
  const b = $('#qfBadge', view); if (!b) return;
  b.className = 'sv-badge' + (kind ? ' sv-badge--' + kind : '');
  b.title = txt === '会话已连接' ? '会话信号已确认，连接质量未知，实际画面和输入效果仍需核实。' :
    txt === '画面确认中' ? '尚未确认本次会话的画面绘制和输入状态。' :
    txt === '输入待确认' ? '已收到画面信号，输入是否可用尚未确认。' : txt;
  const t = $('#qfBadgeTxt', view); if (t) t.textContent = txt;
}
function setConnected(view, probe, available) {
  Sess.state = 'connected'; sessAttempt('connected'); Sess.lastConnectedProbeAt = performance.now();
  Sess.stage = 'video-ready';
  Sess.connectMs = Math.round(performance.now() - Sess.t0);
  // 成功连上即清失败标记（W-04：下次同设备同形态可正常复用预热框）。
  Sess.lastFailCode = ''; Sess.lastFailNodeid = ''; Sess.lastFailVm = 0;
  Sess.lostSince = 0; Sess.lostReloaded = false; Sess.reconnectN = 0; Sess.lastLostTry = 0;
  /* RC-04：若本次是由重连恢复的，Toast 一声；随后为下次掉线申领一张新票据
     （只存内存，旧票据已消费/过期不复用；部署的服务端未加载该端点时 issue() 回 404，
     控制器记 endpointMissing、走 legacy 路径，不伪造成功）。 */
  Sess._restoredByReconnect = !!Sess.recovery;
  Sess.recovery = null;
  delete Sess.root.dataset.qfRecovery;
  Sess.layers?.sync();
  Sess.refreshQuality?.();
  if (Sess.reconnectCtl) { try { Sess.reconnectCtl.stop('restored', ''); } catch (e) {} Sess.reconnectCtl = null; }
  if (Sess.nodeid) {
    try {
      const ctl = QFReconnect({ account:S.user, deviceId: bareNodeId(Sess.nodeid), sessionId: Sess.resumeId || (Sess.resumeId = qfNewSessionId()) });
      Sess.reconnectCtl = ctl;
      ctl.issue().catch(() => {});
    } catch (e) {}
  }
  const c = $('#qfConnecting', view); if (c) c.hidden = true;
  const s = $('#qfStrip', view); if (s) s.hidden = true;
  paintSessionReadiness(view, probe, available, Sess.sm?.state === 'HEALTHY');
  /* L5 客户端启动：IDR join、画质探针、FEC 接收器、录制（RC-03/09/10）。 */
  // The same logical session keeps its recorder and sampling clients; never
  // start a second timer or a second recording for one restored connection.
  if (!Sess.qualityCtl && !Sess.recCtl && !Sess.fecCtl) {
    try { sessStartL5Clients(view); } catch (e) {}
  }
  if (Sess.name) { try { localStorage.setItem('qfLastSessionDevice', Sess.name); } catch (e) {} }
  // X-11：连上后若有待办形态切换，重试一次 go()（setMorph 的等待路径）。
  if (Sess.pendingVm && Sess.pendingGen === Sess.gen) {
    const pv = Sess.pendingVm; Sess.pendingVm = 0; Sess.morphRetryAt = 0;
    if (pv !== Sess.linkedVm && tryGo(pv)) { Sess.linkedVm = pv; Sess.effVm = pv; Sess.effKind = Sess.kind; Sess.morphPrev = null; Sess.morphTries = 0; }
  }
}
function setLost(view, offline = false) {
  if (!Sess.active || !Sess.frame || !['connected','lost'].includes(Sess.state)) return;
  if (Sess.state === 'connected') {
    const gen = Sess.gen, attempt = Sess.attemptGen, frame = Sess.frame;
    const owner = S.user, auth = S.sessGen, node = Sess.nodeid, mode = Sess.vm;
    Sess.recovery = {
      owns: () => Sess.active && Sess.state === 'lost' && gen === Sess.gen && attempt === Sess.attemptGen &&
        owner === S.user && auth === S.sessGen && frame === Sess.frame && node === Sess.nodeid && mode === Sess.vm,
      driving:false, requireDraw:false
    };
    Sess.lostSince = performance.now(); Sess.reconnectN = 0; Sess.lastLostTry = 0;
    Sess.discN++;
  }
  Sess.state = 'lost';
  clearQualityBackpressure();
  Sess.root.dataset.qfRecovery = 'web';
  if (offline && Sess.vm === 11) Sess.recovery.requireDraw = true;
  Sess._restoredByReconnect = false;
  releaseDesktopPaint();
  Sess.sm?.reset(performance.now());
  Sess.layers?.sync();
  Sess.refreshQuality?.();
  const s = $('#qfStrip', view); if (s) s.hidden = false;
  const tx = $('#qfStripTxt', view);
  if (tx) tx.textContent = offline ? '网络已断开，等待恢复' : '连接中断，正在自动重连…';
  setBadge(view, 'retry', offline ? '等待网络' : '重连中');
  sessEnsureReconnect(view);
}
function sessEnsureReconnect(view) {
  let ctl = Sess.reconnectCtl;
  if (ctl?.state === 'reconnecting') return;
  if (!ctl || ctl.state === 'restored' || ctl.state === 'stopped') {
    ctl = QFReconnect({ account:S.user, deviceId: bareNodeId(Sess.nodeid || ''), sessionId: Sess.resumeId || (Sess.resumeId = qfNewSessionId()) });
    Sess.reconnectCtl = ctl;
  }
  const episode = Sess.recovery;
  const valid = () => episode === Sess.recovery && episode.owns() && ctl === Sess.reconnectCtl;
  const strip = $('#qfStrip', view);
  if (strip) {
    let btn = strip.querySelector('[data-act="reconnect-cancel"]');
    if (!btn) {
      btn = document.createElement('button');
      btn.className = 'sv-btn sm';
      btn.setAttribute('data-act', 'reconnect-cancel');
      btn.textContent = t('reconnect.cancel');
      strip.appendChild(btn);
    }
    btn.onclick = () => { if (valid()) ctl.cancel(); };
  }
  // Do not start an old-engine connection on a retry or a resume callback.
  const retiredReconnect = () => false;
  ctl.start({
    canAttempt: () => valid() && navigator.onLine !== false,
    onAttempt(n, max) {
      if (!valid()) return;
      Sess.reconnectN = n;
      const tx = $('#qfStripTxt', view);
      if (tx) tx.textContent = t('reconnect.attempt', { n, max });
    },
    onLegacyAttempt: retiredReconnect,
    onResumeAccepted: retiredReconnect,
    onStop(reason, code) { if (valid()) sessReconnectStopped(view, reason, code); }
  });
}
function sessReconnectStopped(view, reason, code) {
  if (reason === 'restored') return;
  if (reason === 'credential') { try { toast(t('reconnect.stoppedCredential'), 'err'); } catch (e) {} }
  if (reason === 'exhausted') { try { toast(t('reconnect.exhausted'), 'err'); } catch (e) {} }
  Sess.state = 'failed';
  if (reason === 'cancelled') setBadge(view, 'retry', '已取消重连');
  showSessionMask(view, reason === 'credential' ? 'REJECT' : 'FAIL',
    { reason:reason === 'cancelled' ? 'reconnect-cancelled' : 'lost-reconnect' });
}
function showSessionMask(view, code, r) {
  if (Sess.root && (Sess.recovery || code === 'REJECT' || Sess.root.dataset.qfRecovery)) {
    // Android's independent host watchdog must respect the same stop decision.
    Sess.root.dataset.qfRecovery = 'manual';
  }
  if (Sess.recovery) {
    Sess.recovery = null; Sess._restoredByReconnect = false;
    const ctl = Sess.reconnectCtl;
    Sess.reconnectCtl = null;
    ctl?.stop('restored','');
    const strip = $('#qfStrip', view); if (strip) strip.hidden = true;
    sessStopL5Clients();
    // A manual retry must preflight and build a new document.
    QF_PRE.ready = false;
  }
  const m = $('#qfMask', view); if (!m) return;
  const T = $('#qfMaskT', view), D = $('#qfMaskD', view), cands = $('#qfMaskCands', view);
  const retry = view.querySelector('[data-act="retry"]'), back = view.querySelector('[data-act="mask-back"]'), compat = $('#qfCompatBtn', view);
  const cn = $('#qfConnecting', view); if (cn) cn.hidden = true;
  if (cands) cands.innerHTML = '';
  if (compat) compat.hidden = true;
  if (retry) retry.className = 'sv-btn sv-btn--primary';
  if (back) back.className = 'sv-btn';
  Sess.maskCode = code; sessAttempt('failed'); stopSentinel(); Sess.pendingVm = 0; Sess.morphAwaitConfirm = false; // RC03 终态取消轮询/待办
  const pre = (r && r.preflight) || Sess.preflight || null;
  const lastSeenTxt = pre && pre.lastAgentPong ? ('（最后在线：' + fmtAgeMs(pre.lastAgentPongAgeMs) + '）') : '';
  // W-04：帧级失败（FAIL/TIMEOUT*）记 lastFail——同一 nodeid/vm 组合下次不得复用旧框。
  if (/^(FAIL|TIMEOUT)/.test(code)) { Sess.lastFailCode = code; Sess.lastFailNodeid = Sess.nodeid; Sess.lastFailVm = Sess.vm; }
  if (code === 'REJECT') {
    T.textContent = '无法建立会话';
    D.textContent = '会话请求未获确认，请核对登录状态和设备授权。';
    if (back) back.className = 'sv-btn sv-btn--primary';
    if (retry) retry.className = 'sv-btn';
  } else if (code === 'OFFLINE') {
    T.textContent = '设备当前不在线';
    // W-13：一键修复在手机控笔记本的场景下没有可执行能力（修复脚本是 Windows
    // 侧的旧版恢复脚本，手机跑不了），绝不放点了没反应的假按钮；改为
    // 文字指引＋重试（重试走 W-12 的 presence 预检路径）。
    D.textContent = '设备离线时无法建立会话' + lastSeenTxt + '。请确认被控电脑已开机联网，并在电脑上打开或重启轻帆远程（QFRemote）客户端后，点击重试。';
    if (back) back.className = 'sv-btn sv-btn--primary';
    if (retry) retry.className = 'sv-btn';
  } else if (code === 'AMBIGUOUS') {
    T.textContent = '找到多台同名设备';
    D.textContent = '请选择要连接的设备：';
    if (cands && r && Array.isArray(r.candidates)) {
      cands.innerHTML = r.candidates.map(c => `<button class="sv-btn m-4-4-0" data-cand="${esc(c.nodeid)}">${esc(c.name || c.nodeid)}${c.online ? '' : '（离线）'}</button>`).join('');
      cands.querySelectorAll('[data-cand]').forEach(b => b.onclick = () => {
        if (Sess.retryBusy) return; Sess.nodeid = bareNodeId(b.getAttribute('data-cand')); Sess.clickT0 = performance.now();
        m.hidden = true;
        const cn2 = $('#qfConnecting', view); if (cn2) cn2.hidden = false;
        buildSessionFrame(view);
      });
    }
  } else if (code === 'NOT_FOUND') {
    T.textContent = '无法定位这台设备';
    D.textContent = '未能取得设备的连接标识，请稍后重试，或使用兼容模式打开。';
    if (compat) compat.hidden = false;
  } else if (code === 'TIMEOUT_IFRAME_LOAD' || code === 'TIMEOUT_WEBAPP_READY' || code === 'TIMEOUT_PEER_CONNECTING' || code === 'TIMEOUT_VIDEO_READY' || code === 'TIMEOUT_INPUT_READY') {
    // W-02/W-13：阶段超时专用分支（不再落入通用 else）——阶段名＋已耗秒数＋下一步。
    const stageName = (r && r.stage) || '';
    const secs = (r && typeof r.elapsedMs === 'number') ? Math.round(r.elapsedMs / 1000) : null;
    const stageCn = { 'iframe-attach': '加载会话框', 'iframe-load': '加载控制台页面', 'webapp-ready': '启动控制台', 'peer-connecting': '连接设备', 'video-ready': '建立画面通道', 'input-ready': '确认输入可用', preflight: '检查设备在线状态' }[stageName] || '建立连接';
    T.textContent = '连接超时';
    D.textContent = '「' + stageCn + '」尚未完成' + (secs != null ? '（本次连接累计 ' + secs + ' 秒）' : '')
      + (code === 'TIMEOUT_PEER_CONNECTING' ? '：设备可能离线或 agent 未响应，请确认设备在线后重试。' : '，请检查网络后重试。')
      + '（诊断码：' + code + '）';
    if (compat) compat.hidden = false;
  } else if (code === 'TIMEOUT') {
    T.textContent = '连接超时';
    const stageCn = (r && r.stage === 'preflight') ? '检查设备在线状态' : '建立连接';
    const secs = (r && typeof r.elapsedMs === 'number') ? Math.round(r.elapsedMs / 1000) : null;
    D.textContent = '在「' + stageCn + '」阶段等待' + (secs != null ? '超过 ' + secs + ' 秒' : '') + '仍未完成，请检查网络后重试。（诊断码：TIMEOUT）';
    if (compat) compat.hidden = false;
  } else if (code === 'RELAY_DEGRADED') {
    // RC-07 降级态（QF-RELAY-1 §2.3）：只保留已建会话＋文件暂存通道，不新开
    // 桌面会话；重试入口即遮罩重试按钮（清空 failedIds、重新取宣告列表）。
    T.textContent = '中继全部不可用';
    D.textContent = (r && r.relay === 'L5_UNAVAILABLE')
      ? t('relay.unavailable') + '（诊断码：L5_UNAVAILABLE）。'
      : t('relay.degraded') + '（诊断码：RELAY_DEGRADED）。';
    if (retry) retry.className = 'sv-btn sv-btn--primary';
  } else if (r?.reason === 'reconnect-cancelled') {
    T.textContent = '已取消重连';
    D.textContent = '已停止自动连接。需要继续时，请点重试。';
  } else { /* FAIL */
    T.textContent = '会话组件加载失败';
    const detail = [];
    if (r && r.reason === 'guard-escape') detail.push('会话页面多次偏离');
    if (r && r.reason === 'lost-reconnect') detail.push('连接中断且重连失败');
    if (r && typeof r.connectN === 'number') detail.push('已尝试连接 ' + r.connectN + ' 次');
    if (r && r.reloaded) detail.push('已自动重载过一次');
    D.textContent = (detail.length ? detail.join('，') + '。' : '') + '请检查网络与设备状态后重试。（诊断码：FAIL）';
    if (compat) compat.hidden = false;
  }
  /* C §2.5：仅记录可核实的错误与步骤，不把设备标识当作会话 ID 复制。 */
  const meta = $('#qfMaskMeta', view);
  if (meta) {
    const d = new Date();
    const ts = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
    const tried = [];
    if (r && typeof r.connectN === 'number') tried.push('已尝试连接 ' + r.connectN + ' 次');
    if (r && r.reloaded) tried.push('已自动重载 1 次');
    if (r && r.stage) tried.push('卡在「' + (r.stage || '') + '」阶段');
    meta.textContent = '错误码 ' + code + ' · 发生时间 ' + ts + (tried.length ? ' · ' + tried.join('；') : '');
  }
  if (Sess._anySheetOpen && Sess._anySheetOpen()) Sess._closeAllSheets();
  m.hidden = false;
  if (!document.querySelector('#modalRoot .mask')) m.focus({ preventScroll: true });
}

/* ---------- 会话内交互 ---------- */
function wireSession(view) {
  const root = Sess.root;
  const SCRIMS = ['qfScrimSend', 'qfScrimSettings', 'qfScrimConfirm'];
  /* UX-10/31：确认框文案随连接状态变（连接中＝取消连接，已连接＝断开；
     文件形态明示传输中断）；默认聚焦「继续会话」而非危险按钮，防回车误断。 */
  const syncConfirmText = () => {
    const ttl = $('#qfCfTtl', view), sub = $('#qfCfSub', view), go = $('#qfDiscGo', view), lst = $('#qfDiscList', view);
    const connecting = Sess.state === 'connecting';
    if (ttl) ttl.textContent = connecting ? '取消连接？' : '断开连接？';
    if (sub) sub.textContent = (connecting ? '连接尚未建立，取消后可重新连接。' : '断开后可从设备详情重新连接。选择“继续会话”即可回到当前画面。')
      + (Sess.kind === 'files' && !connecting ? '文件页内正在进行的传输将中断。' : '')
      + '全屏只是放大画面，不会断开。';
    if (go) go.textContent = connecting ? '取消连接并返回设备详情' : '断开并返回设备详情';
    if (lst) lst.textContent = connecting ? '取消连接并回设备列表' : '断开并回设备列表';
  };
  const openSheet = (id, trigger = document.activeElement) => {
    if (id === 'qfScrimConfirm') syncConfirmText();
    Sess.sheetTrigger = trigger;
    SCRIMS.forEach(s => {
      const el = root.querySelector('#' + s);
      if (!el) return;
      if (s !== id) { el.dataset.open = 'false'; el.hidden = true; return; }
      el.hidden = false;
      void el.offsetWidth;
      el.dataset.open = 'true';
      const f = id === 'qfScrimConfirm' ? $('#qfCfCancel', view) : el.querySelector('button:not([disabled]),input,select,textarea');
      if (f) try { f.focus(); } catch (e) {}
    });
  };
  const closeSheet = (id) => {
    const el = root.querySelector('#' + id);
    if (!el || el.dataset.open !== 'true') return;
    el.dataset.open = 'false';
    el.hidden = true;
    const trigger = Sess.sheetTrigger;
    Sess.sheetTrigger = null;
    if (trigger && trigger.isConnected) try { trigger.focus({ preventScroll: true }); } catch (e) {}
  };
  /* UX-10/31：点遮罩空白＝取消（关框留在会话），与 Esc/继续会话同义，绝不等于确认断开。 */
  SCRIMS.forEach(sid => { const el = document.getElementById(sid); if (el) el.addEventListener('click', (e) => { if (e.target === el) closeSheet(sid); }); });
  const closeAllSheets = () => SCRIMS.forEach(s => closeSheet(s));
  const anySheetOpen = () => SCRIMS.some(s => { const el = document.getElementById(s); return el && el.dataset.open === 'true'; });
  Sess._closeAllSheets = closeAllSheets; Sess._anySheetOpen = anySheetOpen;
  // The active iframe is a body sibling: a dialog inside the viewer cannot
  // trap its focus by itself. Release only inert attributes this layer owns.
  let blockedFrame = null;
  const restoreFrame = () => {
    if (blockedFrame) blockedFrame.removeAttribute('inert');
    blockedFrame = null;
  };
  const syncLayers = () => {
    const frame = Sess.frame;
    const mask = root.querySelector('#qfMask');
    const cover = Sess.state === 'lost' || Sess.state === 'failed' || Sess.desktopTools?.switching() || anySheetOpen() ||
      (mask && !mask.hidden) || document.querySelector('#modalRoot .mask');
    if (frame !== blockedFrame || !cover) restoreFrame();
    if (cover && frame && !frame.hasAttribute('inert')) {
      frame.setAttribute('inert', '');
      blockedFrame = frame;
    }
  };
  const layerObserver = new MutationObserver(syncLayers);
  const modal = document.getElementById('modalRoot');
  if (modal) layerObserver.observe(modal, { childList: true });
  layerObserver.observe(root, { subtree: true, attributes: true, attributeFilter: ['hidden', 'data-open'] });
  Sess.layers = {
    sync: syncLayers,
    // History navigation may start inside the frame. Give keyboard focus
    // back to a local control, never to the remote surface or document body.
    confirmExit(trigger) {
      openSheet('qfScrimConfirm', trigger || root.querySelector('[data-act="back"]'));
    },
    dispose() { layerObserver.disconnect(); restoreFrame(); }
  };
  sessOn(window, 'beforeunload', e => {
    if (!Sess.active || Sess.root !== root || !['connecting', 'connected', 'lost'].includes(Sess.state)) return;
    // Native confirmation depends on prior interaction and browser policy.
    e.preventDefault();
    e.returnValue = '';
  });
  sessOn(window, 'offline', () => {
    if (navigator.onLine === false && root === Sess.root) setLost(view, true);
  });
  sessOn(window, 'online', () => {
    if (navigator.onLine === false || root !== Sess.root || !Sess.recovery?.owns()) return;
    const tx = $('#qfStripTxt', view);
    if (tx) tx.textContent = Sess.vm === 11 ? '网络已恢复，等待新画面' : '网络已恢复，正在确认会话';
    setBadge(view, 'retry', '重连中');
    desktopDrawn();
  });
  Sess.desktopTools = wireDesktopTools(root,closeSheet);
  root.querySelectorAll('[data-close]').forEach(b => b.onclick = () => closeSheet(b.getAttribute('data-close')));
  root.querySelectorAll('.sv-seg__btn').forEach(b => b.onclick = () => setMorph(view, b.getAttribute('data-morph')));
  const act = (n) => root.querySelector('[data-act="' + n + '"]');
  act('settings').onclick = () => {
    refreshQuality();
    openSheet('qfScrimSettings');
    Sess.desktopTools.refresh();
  };
  act('send-to-phone').onclick = () => { resetSendSheet(view); openSheet('qfScrimSend'); };
  act('fullscreen').onclick = () => setFs(view, root.dataset.fs !== 'true');
  act('exit-fullscreen').onclick = () => setFs(view, false);
  act('disconnect').onclick = e => Sess.layers.confirmExit(e.currentTarget);
  act('back').onclick = e => { if (!sessionBackChain(view, e.currentTarget)) exitSession(); };
  act('retry').onclick = event => {
    if (root !== Sess.root || (root.dataset.qfRecovery && !event?.isTrusted)) return;
    retryFromMask(view);
  };
  /* RC-09 手动升档（QF-QUALITY-1 §4.2）：仅在健康时可点，拒绝时展示服务端
     code 对应的原因；升档后 10s 观察窗内被降回记一次乒乓（服务端判定）。 */
  const qUp = $('#qfQualityUpgrade', view);
  function refreshQuality() {
    const ctl = Sess.qualityCtl;
    const policyTier = ctl?.running && ctl.confirmedPolicyTier;
    qUp.disabled = Sess.state === 'lost' || !policyTier || qUp.hasAttribute('aria-busy');
    setQualityTierUI(policyTier);
    const pressure = Sess.qualityBp;
    if (!ctl?.running || (pressure && (pressure.quality !== ctl || performance.now() - pressure.at >= QUALITY_BP_FRESH_MS)))
      clearQualityBackpressure();
    if (!ctl || !ctl.running) setQualityBpUI('');
  }
  Sess.refreshQuality = refreshQuality;
  refreshQuality();
  qUp.onclick = async () => {
    const ctl = Sess.qualityCtl;
    if (Sess.state === 'lost' || !ctl || !ctl.running || qUp.disabled) return;
    const previous = ctl.tier;
    qUp.disabled = true;
    qUp.setAttribute('aria-busy', 'true');
    try {
      const r = await ctl.upgrade();
      if (root !== Sess.root || ctl !== Sess.qualityCtl || !ctl.running) return;
      if (r && r.ok === true && r.decision === 'upgrade-to' && r.decisionId &&
          r.to === ctl.tier && QF_QUALITY_TIERS.includes(previous) &&
          QF_QUALITY_TIERS.indexOf(ctl.tier) > QF_QUALITY_TIERS.indexOf(previous)) {
        toast('已收到升档策略，实际清晰度以画面为准。', 'info');
      } else {
        const msg = { AT_TOP: t('quality.atTop'), NOT_HEALTHY: t('quality.notHealthy'),
          NO_HEALTH_WINDOW: t('quality.noHealthWindow'), PINGPONG_COOLDOWN: t('quality.pingpong'),
          NETWORK_ERROR: '网络异常，未能确认升档。', L5_UNAVAILABLE: '画质服务暂不可用。' }[r && r.code];
        toast(msg || '未收到有效的画质升档确认。', 'warn');
      }
    } catch (e) {
      if (root === Sess.root && ctl === Sess.qualityCtl) toast('画质请求失败，请稍后再试。', 'warn');
    } finally {
      qUp.removeAttribute('aria-busy');
      if (root === Sess.root) refreshQuality();
    }
  };
  /* MOBILE-FIX 2026-11-14（F-02）：mask-back（失败遮罩里的“返回设备详情”）
     保持直接退出，不另弹确认——它是显式安全出口：遮罩只在会话未能建立时
     出现，此时没有进行中的会话可保护；进行中的会话仍走断开确认（bnav／
     返回／顶栏断开按钮均先弹确认单）。 */
  act('mask-back').onclick = () => exitSession();
  act('mask-list').onclick = () => exitSession(true);
  const copyLog = act('copy-log');
  if (copyLog) copyLog.onclick = async () => {
    const meta = $('#qfMaskMeta', view);
    const txt = 'QFRemote 诊断日志\n' + (meta ? meta.textContent : '') + '\n' + ($('#qfMaskD', view) ? $('#qfMaskD', view).textContent : '');
    try { await navigator.clipboard.writeText(txt); toast('诊断日志已复制，包含错误码与发生时间。', 'ok'); /* C §5.1 */
    } catch (e) { toast('复制失败，请手动记录错误码。', 'warn'); }
  };
  $('#qfDiscGo', view).onclick = () => exitSession();
  $('#qfDiscList', view).onclick = () => exitSession(true);
  wireSendSheet(view);
  /* 设定：终端键盘二选项（DS2 §1.3/§4.3；[data-kb="manual"] 机制，D-11） */
  root.querySelectorAll('[data-kbmode]').forEach(o => o.onclick = () => {
    Sess.kbMode = o.getAttribute('data-kbmode');
    try { localStorage.setItem('qfKbMode', Sess.kbMode); } catch (e) { toast('键盘偏好仅在本次会话生效。', 'info'); }
    root.querySelectorAll('[data-kbmode]').forEach(x => x.setAttribute('aria-checked', x === o ? 'true' : 'false'));
    updateKbBtn(view);
  });
  updateKbBtn(view);
  /* 终端输入行（bp-form 820 以下、终端形态显示；DS2 §4.3 软键盘 dvh 锁高在下方视口监听） */
  const form = $('#qfInput', view), field = $('#qfInputField', view);
  field.addEventListener('compositionstart', () => { field._qfComposing = true; });
  field.addEventListener('compositionend', () => { field._qfComposing = false; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (field._qfComposing) return; // RC12 输入法组合未完成不提交
    const v = field.value;
    if (!v) return;
    /* DS P2-4：发送失败必须可见——不清空输入行、明示未送达，不静默吞。 */
    if (sendTermText(v + '\r')) field.value = '';
    else toast('未能送入终端（终端输入未就绪），内容已保留在输入行，连接稳定后请重试。', 'warn');
  });
  $('#qfKbBtn', view).onclick = () => { field.focus(); };
  field.addEventListener('focus', () => { if (Sess.kbMode === 'auto') updateKbBtn(view); });
  /* 返回链（A4 合并）：sheet → 全屏 → 断开确认；再次返回取消确认，留在会话。
     浏览器返回先于本处理把 URL 改到上一条，链内消化时以 pushState 复位会话 URL
     （伴随的同会话渲染由 render 的活性守卫跳过）；链走完直接 exitSession 收尾。 */
  sessOn(window, 'popstate', () => {
    if (!Sess.active || !Sess.trapArmed) return;
    if (sessionBackChain(view)) {
      history.pushState({ qfSessTrap: 1 }, '', '#session/' + encodeURIComponent(Sess.name || Sess.nodeid));
    } else { Sess.trapArmed = false; exitSession(); }
  });
  Sess.fsCtl = wireSessionFullscreen(view);
  sessOn(window, 'resize', () => { syncSessionFrameGeometry(); applyMorphChrome(view); });
  sessOn(window, 'orientationchange', () => sessDelay(() => { syncSessionFrameGeometry(); applyMorphChrome(view); }, 120));
  /* §5.1：webapp-ready 探针消息监听（验 source 与 origin，见 onWebappReadyMessage）；
     sessOn 登记、teardownSession 时随会话一并注销。 */
  sessOn(window, 'message', onWebappReadyMessage);
  sessOn(document, 'keydown', (e) => {
    if (!Sess.active) return;
    // RC15：全局 modal 在上层时先交全局层，远控 sheet 不抢 Escape/Tab（3.0 单层 modal 以 #modalRoot 内容判定）
    const modalRoot = document.getElementById('modalRoot');
    if (modalRoot && modalRoot.querySelector('.mask')) return;
    const errorLayer = root.querySelector('#qfMask:not([hidden])');
    if (e.key === 'Tab' && (anySheetOpen() || errorLayer)) {
      const open = SCRIMS.map(id => document.getElementById(id)).find(el => el && el.dataset.open === 'true') || errorLayer;
      if (open) {
        const items = Array.from(open.querySelectorAll('button:not([disabled]),input:not([disabled]),select,textarea,a[href]')).filter(el => el.offsetParent !== null);
        if (items.length) {
          const first = items[0], last = items[items.length - 1];
          if (e.shiftKey && (document.activeElement === first || !open.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && (document.activeElement === last || !open.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
        }
      }
      return;
    }
    if (e.key !== 'Escape') return;
    if (anySheetOpen()) { closeAllSheets(); return; }
    if (root.dataset.fs === 'true' || Sess.fsCtl.pending()) setFs(view, false);
  });
  /* 软键盘弹出时以 visualViewport 高度锁定会话层（dvh 锁高，DS2 §4.3） */
  if (window.visualViewport) {
    const layer = view.querySelector('.qf-session-layer');
    const onVv = () => {
      if (!Sess.active || !layer) return;
      const vv = window.visualViewport;
      if (vv.height < window.innerHeight * 0.78) { layer.style.height = vv.height + 'px'; layer.style.top = vv.offsetTop + 'px'; }
      else { layer.style.height = ''; layer.style.top = ''; }
      syncSessionFrameGeometry();
    };
    sessOn(window.visualViewport, 'resize', onVv);
    sessOn(window.visualViewport, 'scroll', onVv);
  }
  applyMorphChrome(view);
}
function sessionBackChain(view, trigger) {
  // Even a second Back only dismisses the sheet. Disconnect requires
  // selecting one of the two explicit actions, not a history traversal.
  if (Sess._anySheetOpen && Sess._anySheetOpen()) { Sess._closeAllSheets(); return true; }
  if (Sess.root && (Sess.root.dataset.fs === 'true' || Sess.fsCtl?.pending())) { setFs(view, false); return true; }
  if (Sess.layers && view.contains(Sess.root)) Sess.layers.confirmExit(trigger);
  return true;
}
function retryFromMask(view) {
  // A leftover legacy button cannot issue presence or device lookup requests.
  // A late callback also must not replace an unrelated current view.
  if (S.route.name === 'session' && view?.isConnected) Views.session(view);
}
function exitSession(toList) {
  const name = Sess.name; const closedNodeid = Sess.nodeid;
  teardownSession();
  QF_SESS_CTX = null;
  /* A4 收尾：当前条目 replaceState 为设备详情（toList 时为设备列表，不留会话条目）；
     历史里更深一层的旧会话条目以 sessionStorage 关闭标记拦截重开（Views.session 入口校验）。 */
  try { sessionStorage.setItem('qfSessClosed', JSON.stringify([name || '', closedNodeid || ''].filter(Boolean))); } catch (e) {}
  try { history.replaceState(null, '', (!toList && name) ? ('#device/' + encodeURIComponent(name)) : '#devices'); } catch (e) {}
  render();
}
function syncFsBtn(view) {
  const button = view.querySelector('[data-act="fullscreen"]');
  const exit = view.querySelector('[data-act="exit-fullscreen"]');
  const on = Sess.root.dataset.fs === 'true';
  const label = Sess.fsImmersive ? '退出沉浸模式' : '退出全屏';
  button.setAttribute('aria-pressed', String(on));
  button.title = (on ? label : '全屏显示') + '（不断开连接）';
  button.setAttribute('aria-label', button.title);
  exit.setAttribute('aria-label', label);
  exit.title = label;
}
/* RC10. The preheated iframe remains a sibling of the shell under <body>:
   moving or cloning it would reload the session. Fullscreen their common host,
   never the transparent viewer by itself. Only release requests we own. */
function wireSessionFullscreen(view) {
  const root = Sess.root, host = document.documentElement;
  const toggle = root.querySelector('[data-act="fullscreen"]');
  const exit = root.querySelector('[data-act="exit-fullscreen"]');
  const mobile = window.matchMedia('(max-width:600px)');
  let owned = false, entering = false, leaving = false, wanted = false;
  let returnTo = null, disposed = false;
  const current = () => !disposed && Sess.active && Sess.root === root && root.isConnected;
  const native = () => owned && document.fullscreenElement === host;
  const focus = el => { if (el && el.isConnected) el.focus({ preventScroll: true }); };
  function paint(immersive) {
    if (!current()) return;
    const previous = root.dataset.fs === 'true';
    Sess.fsNative = native();
    Sess.fsImmersive = !Sess.fsNative && immersive;
    const on = Sess.fsNative || Sess.fsImmersive;
    root.dataset.fs = String(on);
    syncFsBtn(view);
    if (on && !previous && document.activeElement !== Sess.frame) focus(mobile.matches ? exit : toggle);
    if (!on && previous) {
      if (document.activeElement !== Sess.frame && !Sess._anySheetOpen()) {
        focus(returnTo && returnTo.isConnected && returnTo.getClientRects().length ? returnTo : toggle);
      }
      returnTo = null;
    }
    syncSessionFrameGeometry();
    sessDelay(syncSessionFrameGeometry, 60);
  }
  function leave() {
    wanted = false;
    if (!native()) {
      if (!entering) owned = false;
      paint(false);
      return;
    }
    if (leaving) return;
    leaving = true;
    const settle = () => {
      leaving = false;
      if (!native()) owned = false;
      if (!current()) return;
      paint(false);
      if (native()) toast('浏览器尚未退出全屏，请再试一次或按 Esc。', 'warn');
    };
    try { Promise.resolve(document.exitFullscreen()).then(settle, settle); }
    catch (e) { settle(); }
  }
  function enter() {
    if (!current() || entering || leaving || root.dataset.fs === 'true') return;
    wanted = true;
    returnTo = root.contains(document.activeElement) ? document.activeElement : toggle;
    if (document.fullscreenElement || !host.requestFullscreen || !document.exitFullscreen || document.fullscreenEnabled === false) {
      paint(true);
      toast('当前使用应用内沉浸模式，可用退出按钮返回。', 'info');
      return;
    }
    owned = entering = true;
    const settle = () => {
      entering = false;
      if (!current() || !wanted) {
        // A late resolution may only undo this request, not another viewer's.
        if (native() && !(Sess.root && Sess.root !== root && Sess.fsCtl && Sess.fsCtl.owns())) leave();
        else owned = false;
        return;
      }
      if (native()) { paint(false); return; }
      owned = false;
      paint(true);
      toast('原生全屏未开启，已切换为应用内沉浸模式。', 'info');
    };
    try { Promise.resolve(host.requestFullscreen()).then(settle, settle); }
    catch (e) { settle(); }
  }
  sessOn(document, 'fullscreenchange', () => {
    if (!current() || !owned) return;
    if (native()) {
      if (wanted) paint(false); else leave();
    } else if (!entering || Sess.fsNative) {
      owned = wanted = false;
      paint(false);
    }
  });
  sessOn(window, 'resize', () => {
    if (!current() || root.dataset.fs !== 'true') return;
    const active = document.activeElement;
    if (active === toggle || active === exit || active === document.body) focus(mobile.matches ? exit : toggle);
  });
  return { enter, leave, owns: () => owned, pending: () => entering && wanted,
    dispose() { disposed = true; leave(); } };
}
function setFs(view, on) {
  if (!Sess.fsCtl || !view || !view.contains(Sess.root)) return;
  if (on) Sess.fsCtl.enter(); else Sess.fsCtl.leave();
}
function applyMorphChrome(view, focusOnce) {
  const form = $('#qfInput', view);
  const narrow = window.matchMedia && window.matchMedia('(max-width: 820px)').matches;
  if (form) form.hidden = !(Sess.kind === 'terminal' && narrow);
  // RC11：resize/旋转/键盘开合不抢焦点；仅用户明确切入终端时聚焦一次
  if (focusOnce && Sess.kind === 'terminal' && Sess.kbMode === 'auto' && narrow) {
    const f = $('#qfInputField', view); if (f) sessDelay(() => { try { f.focus({ preventScroll: true }); } catch (e) {} }, 350);
  }
}
function morphRestorePrev(view) {
  const prev = Sess.morphPrev || { kind: Sess.effKind, vm: Sess.effVm };
  Sess.kind = prev.kind; Sess.vm = prev.vm; Sess.pendingVm = 0; Sess.morphRetryAt = 0; Sess.morphPrev = null;
  if (Sess.root) {
    Sess.root.dataset.morph = prev.kind;
    Sess.root.querySelectorAll('.sv-seg__btn').forEach(b => b.setAttribute('aria-selected', b.getAttribute('data-morph') === prev.kind ? 'true' : 'false'));
  }
  applyMorphChrome(view); syncSessionFrameGeometry();
}
/* X-11：形态切换「重建前确认」框（setMorph 第二次失败与哨兵自动重试第二次
   失败共用）：不静默断连，用户点了才 frameNavigate 重建；取消则留在原形态。 */
function askMorphRebuild(view) {
  if (Sess.morphAwaitConfirm) return; // RC08 确认框唯一
  Sess.morphAwaitConfirm = true;
  Sess.pendingVm = 0; Sess.morphRetryAt = 0;
  const kindCn = Sess.kind === 'terminal' ? '终端' : (Sess.kind === 'files' ? '文件管理' : '桌面');
  const gen0 = Sess.gen; // 扫表 S9：确认框等待期间会话已拆/重建（新会话也是 active），旧确认不得重建新会话
  confirmModal('切换形态需要重建会话', '切换到' + kindCn + '需要重建会话，当前画面将中断，是否继续？', '重建会话', () => {
    Sess.morphAwaitConfirm = false;
    if (gen0 !== Sess.gen || !Sess.active) return;
    Sess.effKind = Sess.kind; Sess.effVm = Sess.vm; Sess.morphPrev = null;
    Sess.pendingVm = 0; Sess.morphRetryAt = 0; Sess.linkedVm = Sess.vm; Sess.state = 'connecting'; Sess.t0 = performance.now(); Sess.clickT0 = Sess.t0; sessAttempt('connecting');
    Sess.sm = QFSessionSM({ now: performance.now() }); // S-075：形态重建即重建状态机
    const cn = $('#qfConnecting', view); if (cn) cn.hidden = false;
    const st = $('#qfStrip', view); if (st) st.hidden = true;
    setBadge(view, 'wait', '连接中');
    setStage(view, 'iframe-attach');
    armFrameLoad(view, () => onFrameLoad(view, Sess.gen));
    frameNavigate(sessionDeepLinkCurrent());
    startSentinel(view);
  }, () => { Sess.morphAwaitConfirm = false; if (gen0 === Sess.gen && Sess.active) morphRestorePrev(view); }); // RC07 取消恢复旧选择
}
/* X-11：已连接态下待办形态的自动再试一次——哨兵每轮复核，到点（setMorph 第一次
   失败后 1.5 秒，给引擎一点就绪时间）才试一次 go()，只试一次：成功即切过去并
   清待办；失败即记第二次失败并弹重建确认框。onFrameLoad/setConnected 的既有
   重试路径不变（帧加载/状态迁移时仍先试）。 */
function retryPendingMorph(view) {
  if (Sess.morphAwaitConfirm) return false;
  if (!Sess.pendingVm || Sess.pendingGen !== Sess.gen) return false;
  if (Sess.morphRetryAt && performance.now() < Sess.morphRetryAt) return false;
  Sess.morphRetryAt = 0;
  const pv = Sess.pendingVm;
  // 高-3：计数按目标形态分桶——待办目标变了即重计，A 形态的失败不算到 B 头上
  if (Sess.morphTryVm !== pv) { Sess.morphTries = 0; Sess.morphTryVm = pv; }
  if (pv !== Sess.linkedVm && tryGo(pv)) { Sess.pendingVm = 0; Sess.linkedVm = pv; Sess.effVm = pv; Sess.effKind = Sess.kind; Sess.morphPrev = null; Sess.morphTries = 0; return true; }
  Sess.morphTries = (Sess.morphTries || 0) + 1;
  if (Sess.morphTries >= 2) { Sess.morphTries = 0; Sess.pendingVm = 0; Sess.morphRetryAt = 0; askMorphRebuild(view); }
  return false;
}
function setMorph(view, kind) {
  if (Sess.state === 'lost') { toast('恢复后可切换会话类型。', 'info'); return; }
  if (!QF_SESSION_VM[kind] || kind === Sess.kind || Sess.morphAwaitConfirm) return;
  Sess.morphPrev = { kind: Sess.effKind, vm: Sess.effVm }; // RC07 requested 与 effective 分离
  Sess.kind = kind; Sess.vm = QF_SESSION_VM[kind];
  // 高-3：切换目标形态即重计——新目标的失败次数从 0 起算，不继承旧目标的计数
  if (Sess.morphTryVm !== Sess.vm) { Sess.morphTries = 0; Sess.morphTryVm = Sess.vm; Sess.morphRetryAt = 0; }
  Sess.root.dataset.morph = kind;
  Sess.root.querySelectorAll('.sv-seg__btn').forEach(b => b.setAttribute('aria-selected', b.getAttribute('data-morph') === kind ? 'true' : 'false'));
  applyMorphChrome(view, true);
  syncSessionFrameGeometry();
  if (Sess.frame && Sess.linkedVm !== Sess.vm) {
    if (tryGo(Sess.vm)) { Sess.linkedVm = Sess.vm; Sess.effKind = kind; Sess.effVm = Sess.vm; Sess.morphPrev = null; Sess.morphTries = 0; }
    else if (Sess.state === 'connected' || Sess.state === 'lost') {
      /* X-11：go() 不可用时先不重建——记为待办形态并 toast 等待，等 onFrameLoad/
         setConnected 下一轮再试一次 go()；已连接态下既无 frame load 也无状态迁移
         时，由哨兵经 retryPendingMorph 在 1.5 秒后自动再试一次；两次都失败才弹
         确认框，用户点了才 frameNavigate 重建（原来是点一下就直接断连重建，
         无确认、无回退）。 */
      Sess.pendingVm = Sess.vm; Sess.pendingGen = Sess.gen;
      Sess.morphTries = (Sess.morphTries || 0) + 1;
      const kindCn = kind === 'terminal' ? '终端' : (kind === 'files' ? '文件管理' : '桌面');
      if (Sess.morphTries >= 2) {
        Sess.morphTries = 0; Sess.morphRetryAt = 0; Sess.pendingVm = 0; // 高-3：第二次失败即清待办形态，不留半残重试态
        askMorphRebuild(view);
      } else {
        Sess.morphRetryAt = performance.now() + 1500; // 哨兵到点自动再试一次
        toast('正在切换到' + kindCn + '，请稍候…', 'info');
      }
    } else { Sess.pendingVm = Sess.vm; Sess.pendingGen = Sess.gen; }
  }
}
function updateKbBtn(view) {
  const b = $('#qfKbBtn', view);
  if (b) b.classList.toggle('sv-iconbtn--brand', Sess.kbMode === 'manual');
}
/* 终端输入转发：只认框内终端真实输入元（insertText 且查其返回值）；
   引擎终端输入元选择器以翻牌日实捕为准（phase-0 SELECTORS 纪律）。
   DS P2-4/欠账③降级：无真实输入元命中即 return false，绝不向文档盲派
   键盘事件假报成功；失败由调用方明示（输入行保留内容＋提示）。 */
function sendTermText(text) {
  let doc = null;
  try { doc = Sess.frame.contentDocument; } catch (e) { return false; }
  if (!doc) return false;
  try {
    const ta = doc.querySelector('#p12 textarea, #p12 input[type="text"], textarea.xterm-helper-textarea, #termInput');
    if (!ta) return false;
    ta.focus();
    const before = String(ta.value || '');
    const ok = !!doc.execCommand('insertText', false, text);
    // RC12：execCommand 返回值只证明本地插入被处理；再核输入元内容确有变化/被引擎消费才算送入本地终端，失败保留草稿
    const after = String(ta.value || '');
    return ok && (after !== before || after === '');
  } catch (e) { return false; }
}
/* 发送到手机（会话邀请）：四态 idle/picking/sending/sent/failed，失败文案照 DS2 §2.6 */
function resetSendSheet(view) {
  Sess.sendGen++; Sess.sendBusy = false; // RC14 每次打开新面板代次，旧回包不写新界面
  const l = $('#qfSendList', view), s = $('#qfSendSent', view), f = $('#qfSendFail', view);
  if (l) l.hidden = false; if (s) s.hidden = true; if (f) f.hidden = true;
  const go = $('#qfSendGo', view); if (go) { go.disabled = false; go.textContent = '发送'; }
}
function wireSendSheet(view) {
  const go = $('#qfSendGo', view); if (!go || go._qfWired) return; go._qfWired = true;
  go.onclick = async () => {
    if (Sess.sendBusy) return;
    const mySendGen = Sess.sendGen, myNodeid = Sess.nodeid, myVm = Sess.vm;
    if (!Sess.nodeid) {
      /* DS P2-2：nodeid 未解析（连接中/解析中/离线卡）时不发空邀请，
         提交处直接失败提示，不生成 qf-invite-.json 空载荷。 */
      const l = $('#qfSendList', view), f = $('#qfSendFail', view), ft = $('#qfSendFailTxt', view);
      if (ft) ft.textContent = '设备连接尚未就绪，暂时无法发送邀请，请等会话连接建立后再试。';
      if (l) l.hidden = true; if (f) f.hidden = false;
      return;
    }
    const ft0 = $('#qfSendFailTxt', view); if (ft0) ft0.textContent = '指令未能送达手机，请稍后重试。';
    Sess.sendBusy = true; go.disabled = true; go.textContent = '发送中…';
    const payload = JSON.stringify({ v: 1, kind: 'session', nodeid: Sess.nodeid, vm: Sess.vm, from: ctrlInstanceId(), at: Date.now() });
    let okSend = false;
    try {
      const r = await api('/license/api/files/send', { method: 'POST', json: { filename: 'qf-invite-' + Sess.nodeid + '.json', toNode: QF_CTRL_MAILBOX, fromNode: Sess.nodeid, contentBase64: btoa(payload) } });
      okSend = !!(r.json && r.json.ok);
    } catch (e) { okSend = false; }
    Sess.sendBusy = false;
    if (!Sess.active || mySendGen !== Sess.sendGen || myNodeid !== Sess.nodeid || myVm !== Sess.vm) return; // RC14 旧结果不改变新面板/新会话
    if (okSend) {
      const okTx = view.querySelector('.sv-sheet__ok-tx'); if (okTx) okTx.textContent = '已提交发送，等待手机打开远程桌面';
      const l = $('#qfSendList', view), s = $('#qfSendSent', view);
      if (l) l.hidden = true; if (s) s.hidden = false;
    } else {
      const l = $('#qfSendList', view), f = $('#qfSendFail', view);
      if (l) l.hidden = true; if (f) f.hidden = false;
    }
  };
  const rt = $('#qfSendRetry', view); if (rt) rt.onclick = () => resetSendSheet(view);
}

/* ================= 设备 ================= */
Views.devices = function (view, param, seq) {
  return renderProductDirectory(view, seq);
};

Views.device = function(view) {
  renderPendingCoreGateway(view);
};

function setDevConnState(view, name, online, pending = false) {
  const label = online === true ? '在线' : (online === false ? '离线' : pending ? '状态核对中' : '状态未知');
  const card = $('#devConnCard', view);
  if (card) card.querySelectorAll('[data-remote],[data-files],[data-terminal]').forEach(b => { b.disabled = online !== true; });
  const stCell = view.querySelector('[data-devstatus]'); if (stCell) stCell.textContent = label;
  const head = view.querySelector('[data-devheadstate]'); if (head) head.textContent = label;
  const tm = view.querySelector('[data-devtime]');
  if (tm) tm.textContent = online == null ? '' : '· 核对于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const ops = $('#devHeadOps', view);
  if (ops) {
    ops.innerHTML = online === true ? `<button class="btn" data-remote="${esc(name)}">连接远程桌面</button>` :
      `<span class="pill ${online === false ? 'off' : 'unknown'}">${online === false ? '设备离线时不可连接' : pending ? '正在核对设备状态' : '状态未知，请刷新后重试'}</span>`;
    bindDevRows(ops);
  }
}
/* 屏幕锁面板（四态：未锁/已锁/未装组件/他人设备；三操作：arm/reset/disarm）。
   形态照安卓 LockPage 与电脑端 lock.html：未锁时点开关先在卡内展开设密码
   表单、提交成功才真正上锁；已锁时可关锁（二次确认）或用登录密码重设。 */
/* C 线 · 网页端关闭确认独立弹窗（定夺 §4.4，LOCK-P1-01）：
   弹窗写进 #modalRoot（应用级弹窗层，与 #view 平级），initLockPanel 重建
   #lockBody 时碰不到它；会话对象模块级保存，面板 5 秒补拉／refresh 重渲染
   都不重置；无自动过期定时器（旧实现“再次点击＋3.5 秒自动取消”即缺陷根源）。
   打开时冻结 device_id／lockId／revision＋操作挑战＋操作编号；提交中按钮
   禁用；revision-stale 时留在弹窗内刷新快照＋取新挑战；超时／掉线只显示
   准确错误，不改写成“未锁定”。不用通用 showModal——它点任何按钮都会关
   弹窗，失败态留不住。 */
let webLockConfirm = null; // {view, deviceName, dev, lockId, revision, challenge, expiresAt, operationId, busy, token}
function webLockStateText(ls, locked, degraded) {
  let t;
  switch (ls) {
    case 'LOCKED': t = '已锁定'; break;
    case 'UNLOCKED': t = '未锁定'; break;
    case 'LOCKING': t = '正在锁定…'; break;
    case 'UNLOCKING': t = '正在解除…'; break;
    case 'RECOVERY_REQUIRED': t = '状态冲突，需恢复'; break;
    case 'UNKNOWN': t = '状态未知'; break;
    default: t = locked ? '已锁定' : '未锁定';
  }
  if (degraded) t += '（保护降级）';
  return t;
}
function webLockNewOpId() {
  try { if (window.crypto && typeof window.crypto.randomUUID === 'function') return 'op-' + window.crypto.randomUUID(); } catch (e) {}
  return 'op-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}
function webLockConfirmStateLine(s) {
  return '设备：' + s.dev.name + '　状态：' + webLockStateText(s.dev.lockState, s.dev.locked, s.dev.degraded)
    + '（' + (s.lockId || '—') + '，版本 ' + s.revision + '）';
}
function closeWebLockConfirm() {
  webLockConfirm = null;
  const root = $('#modalRoot');
  if (root) root.innerHTML = '';
}
function webLockConfirmErr(text) {
  const el = $('#lk-cf-err');
  if (!el) return;
  el.textContent = text || '';
  el.hidden = !text;
}
function webLockConfirmModalAlive(token) {
  return !!webLockConfirm && webLockConfirm.token === token && !!document.querySelector('#modalRoot .modal');
}
async function webLockFetchChallenge(s) {
  // P3-03：把弹窗打开时生成的操作编号随取挑战请求带上（opId），服务端把
  // 挑战与该编号绑定，提交时编号不符即拒绝（防挑战被挪用到另一操作）。
  const r = await lockApi('GET', '/challenge?id=' + encodeURIComponent(s.dev.id) + '&op=disarm&opId=' + encodeURIComponent(s.operationId));
  if (r.json && r.json.ok && r.json.challenge) return { ok: true, challenge: r.json.challenge, expiresAt: r.json.expiresAt };
  return { ok: false, error: apiErrText(r, '操作确认信息获取失败，请重新打开确认窗口。') };
}
async function openWebLockConfirm(view, dev, deviceName) {
  const token = webLockNewOpId();
  webLockConfirm = { view, deviceName, dev, lockId: dev.lockId || '', revision: typeof dev.revision === 'number' ? dev.revision : 0,
    challenge: null, expiresAt: 0, operationId: token, busy: false, token };
  const s = webLockConfirm;
  const root = $('#modalRoot');
  if (!root) return;
  root.innerHTML = `<div class="mask"><div class="modal" role="dialog" aria-modal="true" aria-label="关闭屏幕锁"><h3 tabindex="-1">关闭屏幕锁</h3><div class="mbody">`
    + `<p id="lk-cf-state">${esc(webLockConfirmStateLine(s))}</p>`
    + `<p>确定解除这台设备的屏幕锁吗？关闭后，本地人员可能重新看到并操作电脑。当前临时解锁密码将作废。</p>`
    + `<div class="field"><label for="lk-cf-pw">登录密码（重新认证，可选填）</label><input id="lk-cf-pw" type="password" autocomplete="current-password" placeholder="填了会再次验证登录密码"></div>`
    + `<div id="lk-cf-err" class="note err my-10" hidden></div>`
    + `</div><div class="mops">`
    + `<button class="btn grey" id="lk-cf-cancel">取消</button>`
    + `<button class="btn danger solid" id="lk-cf-go" disabled>正在确认…</button>`
    + `</div></div></div>`;
  const goBtn = $('#lk-cf-go', root);
  const cancelBtn = $('#lk-cf-cancel', root);
  if (cancelBtn) cancelBtn.onclick = () => closeWebLockConfirm();
  if (goBtn) goBtn.onclick = () => webLockConfirmSubmit();
  const ch = await webLockFetchChallenge(s);
  if (!webLockConfirmModalAlive(token)) return; // 期间已取消／Esc 关闭
  if (ch.ok) {
    s.challenge = ch.challenge;
    s.expiresAt = ch.expiresAt;
    goBtn.disabled = false;
    goBtn.textContent = '确认关闭';
    goBtn.focus();
  } else {
    webLockConfirmErr(ch.error);
    goBtn.disabled = false;
    goBtn.textContent = '重新获取';
  }
}
async function webLockConfirmSubmit() {
  const s = webLockConfirm;
  if (!s || s.busy) return;
  const token = s.token;
  const goBtn = $('#lk-cf-go');
  if (!s.challenge) { // 挑战未取到时点“重新获取”
    if (goBtn) { goBtn.disabled = true; goBtn.textContent = '正在确认…'; }
    const ch = await webLockFetchChallenge(s);
    if (!webLockConfirmModalAlive(token)) return;
    if (ch.ok) {
      s.challenge = ch.challenge; s.expiresAt = ch.expiresAt;
      webLockConfirmErr('');
      goBtn.disabled = false; goBtn.textContent = '确认关闭'; goBtn.focus();
    } else {
      webLockConfirmErr(ch.error);
      goBtn.disabled = false; goBtn.textContent = '重新获取';
    }
    return;
  }
  if (Date.now() >= s.expiresAt) {
    webLockConfirmErr('操作确认信息已过期（5 分钟），请重新打开确认窗口。');
    return;
  }
  s.busy = true;
  if (goBtn) goBtn.disabled = true;
  const pwEl = $('#lk-cf-pw');
  const body = { id: s.dev.id, challenge: s.challenge, operationId: s.operationId, revision: s.revision };
  if (pwEl && pwEl.value) body.loginPassword = pwEl.value;
  const r = await lockApi('POST', '/disable', body);
  if (pwEl) pwEl.value = '';
  s.busy = false;
  if (!webLockConfirmModalAlive(token)) { // 期间弹窗已被 Esc 关闭：只按结果 toast／刷新，不碰弹窗
    if (r.json && r.json.ok) { toast('屏幕锁已关闭，本次密码已作废。', 'ok'); invalidateNodeMap(); initLockPanel(s.view, s.deviceName); }
    else toast(apiErrText(r, '关闭失败，请稍后再试。'), 'err');
    return;
  }
  if (r.json && r.json.ok) {
    const view = s.view, deviceName = s.deviceName;
    closeWebLockConfirm();
    toast('屏幕锁已关闭，本次密码已作废。', 'ok');
    invalidateNodeMap();
    initLockPanel(view, deviceName);
    return;
  }
  if (r.json && r.json.code === 'revision-stale') {
    // 状态已变化：弹窗不消失，显示错误，后台重取设备刷新冻结快照＋取新挑战，等用户重新确认。
    webLockConfirmErr(apiErrText(r, '设备状态已变化，请核对后再提交。'));
    if (goBtn) { goBtn.disabled = true; goBtn.textContent = '正在确认…'; }
    try {
      const nm = await fetchNodeMap({ force: true });
      const fd = nm.lockDevices.find((x) => x.id === s.dev.id);
      if (fd && webLockConfirmModalAlive(token)) {
        s.dev = fd;
        s.lockId = fd.lockId || s.lockId;
        s.revision = typeof fd.revision === 'number' ? fd.revision : s.revision;
        const st = $('#lk-cf-state');
        if (st) st.textContent = webLockConfirmStateLine(s);
      }
    } catch (e) { /* 快照刷新失败不挡取新挑战，服务端提交时仍会再校验 revision */ }
    const ch = await webLockFetchChallenge(s);
    if (!webLockConfirmModalAlive(token)) return;
    if (ch.ok) {
      s.challenge = ch.challenge;
      s.expiresAt = ch.expiresAt;
      s.operationId = webLockNewOpId();
      webLockConfirmErr('设备状态已变化，已更新为最新状态，请核对后重新确认。');
      if (goBtn) { goBtn.disabled = false; goBtn.textContent = '确认关闭'; }
    } else {
      webLockConfirmErr('设备状态已变化，且未能重新获取确认信息，请关闭后重试。');
      if (goBtn) { goBtn.disabled = false; goBtn.textContent = '重新获取'; }
      s.challenge = null;
    }
    return;
  }
  if (r.json && r.json.code === 'step-up-required') {
    // P3-03：高风险／增强保护须升级认证——弹窗不消失，提示用户在上方密码栏
    // 输入登录密码后重新确认，绝不降级为普通确认。
    webLockConfirmErr(apiErrText(r, '本次解锁风险较高，请重新输入登录密码。'));
    if (pwEl) pwEl.focus();
    if (goBtn) goBtn.disabled = false;
    return;
  }
  // 超时／掉线／拒绝：留在弹窗里显示准确错误，不改写成“未锁定”，不自动关闭。
  webLockConfirmErr(apiErrText(r, '关闭失败，请稍后再试。'));
  if (goBtn) goBtn.disabled = false;
}

async function initLockPanel(view, deviceName) {
  const body = $('#lockBody', view); if (!body) return;
  const gen = S.sessGen; // WEB244 8222058
  const stale = () => gen !== S.sessGen || !body.isConnected;
  let busy = false;
  // P3-05 R-10：暂停期横幅（GPT 三项定夺 §2.2 原文，一字不改）。插在 #lockCard
  // 层（#lockBody 之外），initLockPanel 重建 #lockBody 时不被洗掉；只作风险
  // 告知，不是安全控制的替代品。解除暂停时须按统一受控流程同步撤下本横幅。
  const PAUSE_NOTICE = '屏幕锁功能已恢复可用。旧版 QFLockUI.exe 已退役，请勿手动运行旧版锁程序。正常远程控制功能不受影响。';
  const lockCardTop = $('#lockCard', view);
  let pauseNote = lockCardTop ? $('#lk-pause-note', lockCardTop) : null;
  if (!pauseNote && lockCardTop) {
    pauseNote = document.createElement('p');
    pauseNote.id = 'lk-pause-note';
    pauseNote.className = 'note warn';
    pauseNote.style.margin = '0 0 10px';
    pauseNote.textContent = PAUSE_NOTICE;
    const lb = $('#lockBody', view);
    if (lb) lockCardTop.insertBefore(pauseNote, lb);
  }
  const nm = await fetchNodeMap();
  if (stale()) return;
  if (nm.lockStatus === 'needlogin') {
    body.innerHTML = `<div class="statebox"><b>登录状态已失效</b><p>${esc(nm.lockError)}</p></div>`;
    return;
  }
  if (nm.lockStatus !== 'ok') {
    body.innerHTML = `<div class="statebox"><b>屏幕锁暂时不可用</b><p>${esc(nm.lockError)}</p><button class="btn sm" id="lk-retry">重新加载</button></div>`;
    const rb = $('#lk-retry', body); if (rb) rb.onclick = () => { invalidateNodeMap(); fetchNodeMap({ force: true }).catch(() => {}).then(() => initLockPanel(view, deviceName)); };
    return;
  }
  // X-13：/lock/devices 回 partial 时面板顶部明示「正在确认其余设备状态…」
  // （不得把 partial 画成「暂无设备」），5 秒后自动再拉一次（每台设备只补拉一次）。
  const card = $('#lockCard', view);
  if (view.dataset.lockPartialDevice !== deviceName) { view.dataset.lockPartialDevice = deviceName; view.dataset.lockPartialRefetched = ''; }
  let partialNote = card ? $('#lk-partial-note', card) : null;
  if (nm.lockPartial) {
    if (!partialNote && card) {
      partialNote = document.createElement('p');
      partialNote.id = 'lk-partial-note';
      partialNote.className = 'note blue';
      partialNote.style.margin = '0 0 10px';
      partialNote.textContent = '正在确认其余设备状态…';
      const lb = $('#lockBody', view);
      if (lb) card.insertBefore(partialNote, lb);
    }
    if (!view.dataset.lockPartialRefetched) {
      view.dataset.lockPartialRefetched = '1';
      setTimeout(() => { if (stale()) return; const hasInput = Array.from(body.querySelectorAll('input')).some(i => i.value); if (hasInput) { view.dataset.lockPartialRefetched = ''; return; } invalidateNodeMap(); initLockPanel(view, deviceName); }, 5000);
    }
  } else {
    if (partialNote) partialNote.remove();
    if (view.dataset.lockPartialRefetched) view.dataset.lockPartialRefetched = '';
  }
  const dev = nm.lockDevices.find(x => x.name === deviceName);
  if (!dev && nm.lockPartial) { body.innerHTML = '<div class="statebox"><b>正在确认屏幕锁状态</b><p>其余设备状态确认中，请稍候自动刷新，不要据此判断管理范围。</p></div>'; return; }
  if (!dev) {
    // 他人设备（或未登记机主）：服务端不下发该设备，不显示任何开关。
    body.innerHTML = `<div class="note blue m-0">该设备不在您的屏幕锁管理范围内。仅设备所有者可管理其屏幕锁；好友共享给您的设备，请由设备所有者管理。</div>`;
    return;
  }
  if (!dev.component) {
    body.innerHTML = `<p class="mb-8"><span class="pill warn">未安装组件</span></p><p class="text-sub fs-13x5">这台设备尚未安装屏幕锁组件，暂无法使用屏幕锁。</p>`;
    return;
  }
  const say = (html) => { const m = $('#lk-msg', body); if (m) m.innerHTML = html || ''; };
  const fail = (r, fb) => say(`<div class="note err my-10">${esc(apiErrText(r, fb))}</div>`);
  const setBusy = (on, label) => {
    busy = on;
    body.querySelectorAll('button').forEach(b => { b.disabled = on; });
    if (on) say(`<p class="ordnote" style="color:var(--sub)">${esc(label || '正在处理，请稍候…')}</p>`);
  };
  const refresh = () => { invalidateNodeMap(); initLockPanel(view, deviceName); };
  if (!dev.locked) {
    body.innerHTML = `
      <div class="dev dev-flat2"><span><b>当前状态</b><small>未锁定</small></span><span class="ops"><span class="pill off">未锁定</span><button class="btn sm" id="lk-arm-open">开启屏幕锁</button></span></div>
      <p class="text-sub fs-13x5 mt-8">开启后，这台设备屏幕熄灭，只保留密码输入框，坐在设备前的人无法查看与操作；远程控制不受影响。</p>
      <div id="lk-arm-form" hidden>
        <div class="field"><label>设置本次密码（至少 4 位）</label><input id="lk-pw1" type="password" autocomplete="off"></div>
        <div class="field"><label>请再次输入</label><input id="lk-pw2" type="password" autocomplete="off"></div>
        <p class="text-sub fs-12x5 mb-12">密码只用这一次：在设备本地解锁成功后自动作废，下次开启时重新设置。</p>
        <button class="btn block" id="lk-arm-go">打开屏幕锁</button>
      </div>
      <div id="lk-msg"></div>`;
    $('#lk-arm-open', body).onclick = () => {
      const f = $('#lk-arm-form', body); f.hidden = !f.hidden;
      if (!f.hidden) { const i = $('#lk-pw1', body); if (i) i.focus(); }
    };
    $('#lk-arm-go', body).onclick = async () => {
      if (busy || stale()) return;
      const pw = $('#lk-pw1', body).value, pw2 = $('#lk-pw2', body).value;
      const bad = validateLockPw(pw);
      if (bad) { say(`<div class="note err my-10">${esc(bad)}</div>`); return; }
      if (pw !== pw2) { say('<div class="note err my-10">两次输入的密码不一致，请检查后重试。</div>'); return; }
      setBusy(true, '正在开启屏幕锁，请稍候…');
      const r = await lockApi('POST', '/enable', { id: dev.id, password: pw });
      if (stale()) return;
      $('#lk-pw1', body).value = ''; $('#lk-pw2', body).value = '';
      if (r.json && r.json.ok) { toast('屏幕锁已开启。', 'ok'); refresh(); }
      else { setBusy(false); fail(r, '开启失败，正在刷新真实状态…'); setTimeout(refresh, 1200); }
    };
    return;
  }
  // 已锁定：关锁（独立确认弹窗，定夺 §4.4）＋忘记密码重设（保持锁定，只换密码）
  // C 线：状态 pill 按权威 lockState 显示；非 LOCKED（未知／冲突）时不提供
  // 关锁入口（不猜状态），只给重新加载。
  const ls = dev.lockState || (dev.locked ? 'LOCKED' : 'UNLOCKED');
  const lsText = webLockStateText(ls, dev.locked, dev.degraded);
  if (ls !== 'LOCKED') {
    body.innerHTML = `
    <div class="dev dev-flat2"><span><b>当前状态</b><small>${esc(lsText)}</small></span><span class="ops"><span class="pill off">${esc(lsText)}</span></span></div>
    <p class="text-sub fs-13x5 mt-8">锁状态暂无法确认（${esc(lsText)}），请稍后刷新重试；不要凭旧的“已锁定”显示操作。</p>
    <p class="flex-row mt-12"><button class="btn grey" id="lk-retry2">重新加载</button></p>
    <div id="lk-msg"></div>`;
    const rb = $('#lk-retry2', body); if (rb) rb.onclick = () => refresh();
    return;
  }
  body.innerHTML = `
    <div class="dev dev-flat2"><span><b>当前状态</b><small>已锁定 · 远程控制不受影响</small></span><span class="ops"><span class="pill warn">已锁定</span></span></div>
    <p class="flex-row mt-12"><button class="btn danger" id="lk-off">关闭屏幕锁</button><button class="btn grey" id="lk-reset-open">忘记密码？用登录密码重设</button></p>
    <div class="mt-12" id="lk-reset-form" hidden>
      <div class="field"><label>您的 QFRemote 登录密码</label><input id="lk-lp" type="password" autocomplete="current-password"></div>
      <div class="field"><label>新锁密码（至少 4 位）</label><input id="lk-np1" type="password" autocomplete="off"></div>
      <div class="field"><label>请再次输入新锁密码</label><input id="lk-np2" type="password" autocomplete="off"></div>
      <button class="btn block" id="lk-reset-go">重设密码（设备保持锁定）</button>
    </div>
    <div id="lk-msg"></div>`;
  // C 线：关锁走独立确认弹窗（定夺 §4.4），不再用“再次点击＋3.5 秒过期”。
  const offBtn = $('#lk-off', body);
  offBtn.onclick = () => {
    if (busy || stale()) return;
    openWebLockConfirm(view, dev, deviceName);
  };
  $('#lk-reset-open', body).onclick = () => {
    const f = $('#lk-reset-form', body); f.hidden = !f.hidden;
    if (!f.hidden) { const i = $('#lk-lp', body); if (i) i.focus(); }
  };
  $('#lk-reset-go', body).onclick = async () => {
    if (busy || stale()) return;
    const lp = $('#lk-lp', body).value, np = $('#lk-np1', body).value, np2 = $('#lk-np2', body).value;
    if (!lp) { say('<div class="note err my-10">请输入登录密码。</div>'); return; }
    const bad = validateLockPw(np);
    if (bad) { say(`<div class="note err my-10">${esc(bad)}</div>`); return; }
    if (np !== np2) { say('<div class="note err my-10">两次输入的密码不一致，请检查后重试。</div>'); return; }
    setBusy(true, '正在重设密码，请稍候…');
    const r = await lockApi('POST', '/reset', { id: dev.id, loginPassword: lp, newPassword: np });
    if (stale()) return;
    ['#lk-lp', '#lk-np1', '#lk-np2'].forEach(s => { const i = $(s, body); if (i) i.value = ''; });
    if (r.json && r.json.ok) { toast('密码已重设，设备保持锁定状态。', 'ok'); refresh(); }
    else { setBusy(false); fail(r, '重设失败，正在刷新真实状态…'); setTimeout(refresh, 1200); }
  };
}
/* 发送文件卡（远程会话与「我的文件」共用同一真功能）：
   选本机文件 → 选同账号目标设备（以节点标识为准）→ 上传暂存 → 正式提示。
   opts: { fromName } 预选来源设备（远程会话上下文）。 */
/* UX 文件任务离开提示：发送/下载进行中关页或刷新时浏览器弹原生确认，
   防传输被静默打断；任务计数归零自动解除。SPA 内切页不拦（任务在原页
   DOM 上，回来可见终态），只拦整页离开。 */
let QF_FILE_TASKS = 0;
function fileTaskBegin() {
  QF_FILE_TASKS++;
  if (!fileTaskBegin._armed) {
    fileTaskBegin._armed = true;
    window.addEventListener('beforeunload', (e) => { if (QF_FILE_TASKS > 0) { e.preventDefault(); e.returnValue = ''; } });
  }
}
function fileTaskEnd() { QF_FILE_TASKS = Math.max(0, QF_FILE_TASKS - 1); }
function mountFileSend(container, opts) {
  opts = opts || {};
  const gen = S.sessGen; // WEB244 8222058
  const stale = () => gen !== S.sessGen || !container.isConnected;
  container.innerHTML = `
    <div class="field"><label>选择文件（单文件上限 200 MB）</label><input type="file" class="fs-file filepick" id="fsFile"><label for="fsFile" class="btn sm ghost">选择文件</label><div class="hint fs-chosen">尚未选择文件</div></div>
    <div class="grid2">
      <div class="field"><label>来源设备</label><select class="fs-from"></select></div>
      <div class="field"><label>目标设备</label><select class="fs-to"></select></div>
    </div>
    <div class="bar fs-barwrap" hidden><i class="fs-bar" style="width:0%"></i></div>
    <p class="fs-note text-sub fs-13 m-8-0-12"></p>
    <button class="btn fs-go">发送文件</button>
    <button class="btn ghost fs-cancel" hidden>取消</button>
    <div class="fs-out mt-12"></div>`;
  const fileIn = $('.fs-file', container), fromSel = $('.fs-from', container), toSel = $('.fs-to', container);
  const barWrap = $('.fs-barwrap', container), bar = $('.fs-bar', container), note = $('.fs-note', container);
  const goBtn = $('.fs-go', container), cancelBtn = $('.fs-cancel', container), out = $('.fs-out', container);
  /* P2-029：已选文件回显——选中即在卡内显示文件名（多选显示数量＋首名），清空回落提示文案 */
  const chosen = $('.fs-chosen', container);
  const syncChosen = () => {
    const fs = fileIn.files;
    if (!fs || !fs.length) { chosen.textContent = '尚未选择文件'; return; }
    chosen.textContent = fs.length > 1 ? '已选择 ' + fs.length + ' 个文件：' + fs[0].name + ' 等' : '已选择文件：' + fs[0].name;
  };
  fileIn.onchange = syncChosen;
  let nm = null, sending = false;
  (async () => {
    nm = await fetchNodeMap();
    if (stale()) return;
    const devs = (S.stats && S.stats.devices) || [];
    const usable = devs.filter(d => nm.byName.has(d.name));
    const optHtml = (list, ph) => (ph ? `<option value="">${ph}</option>` : '') + list.map(d => `<option value="${esc(nm.byName.get(d.name))}">${esc(d.name)}${d.online ? '' : '（离线，暂存待收）'}</option>`).join('');
    fromSel.innerHTML = `<option value="">本设备（网页端）</option>` + optHtml(usable);
    if (opts.fromName && nm.byName.has(opts.fromName)) fromSel.value = nm.byName.get(opts.fromName);
    // 目标列表排除来源设备（来源变更时同步重建），避免来源/目标同机被误判未选。
    const syncTo = () => {
      const fromId = fromSel.value || '';
      const prev = toSel.value;
      const list = usable.filter(d => nm.byName.get(d.name) !== fromId);
      toSel.innerHTML = list.length ? optHtml(list, '请选择目标设备') : '<option value="">暂无其他可接收的设备</option>';
      if (prev && list.some(d => nm.byName.get(d.name) === prev)) toSel.value = prev;
      /* P2-030：候选恰一项时默认选中唯一目标（多项不预选、维持点选） */
      else if (list.length === 1) toSel.value = nm.byName.get(list[0].name);
    };
    fromSel.onchange = syncTo;
    syncTo();
    if (!usable.length) {
      goBtn.disabled = true;
      note.textContent = devs.length ? '暂时无法取得您设备的节点标识，文件发送暂不可用；远程桌面与文件管理不受影响。' : '您的账号下暂无设备，设备上线后即可在此发送文件。';
    } else {
      note.textContent = '文件将暂存于服务器（最长 24 小时），目标设备在「我的文件 · 待接收」中下载后即完成送达。';
    }
  })();
  goBtn.onclick = async () => {
    if (sending || stale()) return;
    const f = fileIn.files && fileIn.files[0];
    out.innerHTML = '';
    if (!f) { out.innerHTML = '<div class="note warn m-0">请先选择要发送的文件。</div>'; return; }
    if (f.size > FILE_MAX_BYTES) { out.innerHTML = '<div class="note err m-0">该文件超过单文件上限（200 MB），无法发送。请选择更小的文件。</div>'; return; }
    const toOpt = toSel.options && toSel.selectedIndex >= 0 ? toSel.options[toSel.selectedIndex] : null;
    const toNode = toSel.value || (toOpt ? toOpt.value : '');
    if (!toNode) { out.innerHTML = '<div class="note warn m-0">请选择目标设备。</div>'; return; }
    if (fromSel.value && toNode === fromSel.value) { out.innerHTML = '<div class="note warn m-0">目标设备不能与来源设备相同，请选择另一台设备。</div>'; return; }
    const fromNode = fromSel.value || undefined; // WEB244 8222058：发送前冻结来源，上传期间改选不串
    sending = true; goBtn.disabled = true; goBtn.textContent = '发送中…（请勿关闭页面）'; barWrap.hidden = false; bar.style.width = '0%';
    fileTaskBegin();
    let outcome = '';
    /* RC-08：新客户端一律走分片流（QF-STREAM-1）——本地算 SHA-256 → init →
       按服务端返回的 chunkSize 切分（File.slice 流式读，不整文件 base64）→
       chunk → commit；断网后 missing 查缺片续传；取消只在 uploading 态可用。 */
    const tf = QFFileTransfer({});
    cancelBtn.hidden = false;
    cancelBtn.onclick = () => { try { tf.cancel(); } catch (e) {} };
    try {
      note.textContent = t('files.hashing');
      const r = await tf.upload(f, toNode, fromNode, (p) => {
        const pc = Math.round((p.sentBytes / Math.max(1, p.size)) * 100);
        bar.style.width = pc + '%';
        if (p.state === 'interrupted') note.textContent = t('files.resume');
        else if (p.state === 'uploading') note.textContent = t('files.uploading', { r: p.received, n: p.totalChunks }) + ' ' + pc + '%（离开页面将中断）';
        else if (p.state === 'committing') note.textContent = t('files.checking');
      });
      if (stale()) { sending = false; goBtn.disabled = false; cancelBtn.hidden = true; return; }
      bar.style.width = '100%';
      if (r.ok) {
        const toName = (nm && nm.byId.get(toNode)) || '目标设备';
        out.innerHTML = `<div class="note ok m-0">文件已发送到「${esc(toName)}」的待接收列表，有效期至 ${esc(fmtDate(r.expiresAt))}。对方下载完成后，本页「我发出的」将显示已送达。</div>`;
        outcome = '已发送，等待对方在待接收列表下载。';
        toast('文件已发送。', 'ok');
        fileIn.value = '';
        syncChosen();
        const cb = container.closest('#view') || document;
        const sentBox = $('#sentList', cb); if (sentBox) loadSentList(cb);
        const inboxBox = $('#inboxList', cb); if (inboxBox) loadInboxList(cb);
      } else if (r.code === 'CANCELLED') { outcome = '发送已取消，可重新选择后发送。';
        out.innerHTML = '<div class="note warn m-0">' + esc(t('files.cancelled')) + '</div>';
      } else if (r.code === 'CORRUPT') { outcome = '发送失败，可修改后重试。';
        out.innerHTML = '<div class="note err m-0">' + esc(t('files.corrupt')) + '（CORRUPT）。</div>';
      } else {
        outcome = '发送失败，可修改后重试。';
        out.innerHTML = '<div class="note err m-0">' + esc('发送失败' + (r.code ? '（' + r.code + '）' : '') + '，请稍后再试。') + '</div>';
      }
    } catch (e) {
      outcome = '发送失败，可重试。';
      out.innerHTML = `<div class="note err m-0">${esc((e && e.message) || '发送失败，请稍后再试。')}</div>`;
    } finally {
      fileTaskEnd();
    }
    if (stale()) return;
    cancelBtn.hidden = true;
    /* 终态文案保留，不再被通用说明覆盖（原实现成功/失败后 note 一律重置，用户看不出任务结果）。 */
    note.textContent = outcome || '文件将暂存于服务器（最长 24 小时），目标设备在「我的文件 · 待接收」中下载后即完成送达。';
    sending = false; goBtn.disabled = false; goBtn.textContent = '发送文件';
    setTimeout(() => { barWrap.hidden = true; }, 600);
  };
}
let inboxSeq = 0, sentSeq = 0;
async function loadInboxList(root, seq, { force = false } = {}) {
  const box = $('#inboxList', root); if (!box) return;
  const mySeq = ++inboxSeq, gen = S.sessGen;
  // Late responses must not paint another page or account.
  const stale = () => gen !== S.sessGen || mySeq !== inboxSeq || (seq != null && seq !== renderSeq) || !box.isConnected;
  box.innerHTML = '<div role="status" class="skel sk-h52" aria-label="正在查询待接收文件"></div>';
  // This page can read the account control mailbox, not per-device inboxes.
  const listing = await api('/license/api/files/inbox?node=' + encodeURIComponent(QF_CTRL_MAILBOX));
  if (stale()) return;
  const records = listing.json?.files;
  const incomplete = listing.ok !== true || listing.json?.ok !== true || !Array.isArray(records) ||
    !records.every(f => f && typeof f.id === 'string' && f.id && typeof f.filename === 'string');
  const all = incomplete ? [] : records;
  if (!incomplete && !all.length) {
    box.innerHTML = `<div class="file-empty"><span class="file-empty-glyph" aria-hidden="true">${ic('file')}</span>
      <div><b>暂无待接收文件</b><p>这个收件箱只显示发给控制端的文件。设备收件箱暂未开放。</p></div></div>`;
    return;
  }
  const notice = incomplete ? `<div class="note ${all.length ? 'warn' : 'err'}" role="status">${all.length ? '待接收列表不完整，以下只显示已确认的结果。' : '暂时无法确认待接收列表。'} <button type="button" class="btn sm grey" data-retry-inbox>重试</button></div>` : '';
  box.innerHTML = notice + all.map(f => {
    const fromName = f.fromNode ? '其他设备' : '网页端';
    if (/^qf-invite-[A-Za-z0-9_-]+\.json$/.test(f.filename)) {
      return `<div class="file-row"><span class="file-glyph">${ic('phone')}</span><span class="file-info"><b>旧会话邀请</b><small>旧会话邀请暂不能在 3.0 打开。</small></span><span class="file-state">暂未开放</span></div>`;
    }
    return `<div class="file-row"><span class="file-glyph">${ic('file')}</span><span class="file-info"><b>${esc(f.filename)}</b><small><span class="tabular-data">${esc(fmtSize(f.size))}</span> · ${esc(fromName)} · <span class="tabular-data">${esc(fmtRemain(f.expiresAt))}</span></small></span><button class="file-download" data-dl="${esc(f.id)}" data-fn="${esc(f.filename)}" aria-label="下载 ${esc(f.filename)}">下载</button><div class="bar" data-dlbar="${esc(f.id)}" hidden><i style="width:0%"></i></div></div>`;
  }).join('');
  const retry = $('[data-retry-inbox]', box);
  if (retry) retry.onclick = () => loadInboxList(root, seq, { force: true });
  box.querySelectorAll('[data-dl]').forEach(btn => btn.onclick = async () => {
    const id = btn.getAttribute('data-dl'), fn = btn.getAttribute('data-fn');
    const barEl = box.querySelector('[data-dlbar="' + CSS.escape(id) + '"]');
    btn.disabled = true; btn.textContent = '下载中… 0%';
    if (barEl) { barEl.hidden = false; }
    const current = () => !stale() && box.contains(btn);
    fileTaskBegin();
    try {
      // RC-08：分片下载。切页、退出或换账号后，旧任务不能继续确认送达。
      const tf = QFFileTransfer({});
      const dl = await tf.download(id, (p) => { if (current() && p.total > 0) { const pc = Math.round(p.received / p.total * 100); if (barEl) barEl.firstElementChild.style.width = pc + '%'; btn.textContent = '下载中… ' + pc + '%'; } });
      if (!current()) return;
      if (!dl.ok) throw new Error(dl.code || '下载失败');
      const url = URL.createObjectURL(dl.blob);
      const a = document.createElement('a');
      a.href = url; a.download = fn || 'file';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      const saved = await new Promise(resolve => {
        let confirmed = false;
        showModal('确认已保存', '<p>文件已开始下载。请确认文件已保存到本机，再标记送达；未保存点「还没保存」，文件会保留在待接收列表。</p>',
          [{ label: '还没保存' }, { label: '已保存，标记送达', primary: true, onClick: () => { confirmed = true; } }],
          { onClose: () => resolve(confirmed) });
      });
      if (!current()) return;
      if (!saved) { toast('未标记送达，文件保留在待接收列表，可重新下载。', 'info'); return; }
      const ack = await api('/license/api/files/' + encodeURIComponent(id) + '/ack', { method: 'POST', json: {} });
      if (!current()) return;
      if (!(ack.ok === true && ack.json?.ok === true && ack.json.id === id && ack.json.status === 'delivered')) {
        toast('文件已下载，但回执确认未成功，请稍后在待接收列表核对。', 'warn');
        return;
      }
      toast('文件已下载，送达回执已确认。', 'ok');
    } catch (e) {
      if (current()) toast((e && e.message) || '下载失败，请稍后再试。', 'err');
      return;
    } finally {
      fileTaskEnd();
      if (current()) {
        btn.disabled = false; btn.textContent = '下载';
        if (barEl) barEl.hidden = true;
        if (document.activeElement === document.body) btn.focus();
      }
    }
    loadInboxList(root, seq);
    const sentBox = $('#sentList', root); if (sentBox) loadSentList(root, seq);
  });
}
function bindFilesReadRetry(box, title, reload) {
  box.innerHTML = `<div role="status" class="note err">${esc(title)} <button type="button" class="btn sm grey" data-files-read-retry>重试</button></div>`;
  $('[data-files-read-retry]', box).onclick = reload;
}
async function loadSentList(root, seq) {
  const mySeq = ++sentSeq;
  const box = $('#sentList', root); if (!box) return;
  const gen = S.sessGen;
  const stale = () => gen !== S.sessGen || mySeq !== sentSeq || (seq != null && seq !== renderSeq) || !box.isConnected;
  box.innerHTML = '<div class="skel sk-h52" role="status" aria-label="正在查询发出记录"></div>';
  const [nm, r] = await Promise.all([fetchNodeMap().catch(() => null), api('/license/api/files/sent')]);
  if (stale()) return;
  if (!(r.ok === true && r.json?.ok === true && Array.isArray(r.json.files) &&
      r.json.files.every(f => f && typeof f.filename === 'string'))) {
    bindFilesReadRetry(box, '发出记录暂时不可用。', () => loadSentList(root, seq));
    return;
  }
  const files = r.json.files;
  if (!files.length) { box.innerHTML = QFComponents.render('empty-state',{title:'暂无发出记录', sub:'您发送到其他设备的文件及送达状态将显示在这里。'}); return; }
  const stText = { staged: '待接收', delivered: '已送达', expired: '已过期' };
  box.innerHTML = files.map(f => {
    const toName = (typeof f.toNode === 'string' && f.toNode.startsWith('ctrl:')) ? '这台手机' : (nm?.byId.get(f.toNode) || '其他设备');
    const st = stText[f.status] || '状态未知';
    return `<div class="dev"><span class="devic">${ic('file')}</span><span class="devtx"><b>${esc(f.filename)}</b><small>${esc(fmtSize(f.size))} · 发送到 ${esc(toName)} · ${esc(fmtDate(f.createdAt))}${f.status === 'delivered' && f.deliveredAt ? ' · 送达于 ' + esc(fmtDate(f.deliveredAt)) : ''}</small></span><span class="ops"><span class="pill ${f.status === 'delivered' ? 'ok' : (f.status === 'expired' ? 'err' : 'warn')}">${esc(st)}</span></span></div>`;
  }).join('');
}
Views.files = function (view, name, seq) {
  view.innerHTML = `<header class="file-header"><div class="file-title"><p class="file-kicker"><span>工作台</span><span aria-hidden="true">／</span>文件</p><h1 class="pt">我的文件</h1><p class="psub">接收文件和查看记录。设备文件会话暂未开放。</p></div>
    <button type="button" class="file-directory" id="files-device-directory">${ic('monitor')}<span>查看已授权设备</span></button></header>
    <div class="files-layout">
      <section class="file-panel file-primary" aria-labelledby="file-inbox-title"><div class="file-panel-header"><div><h2 id="file-inbox-title">待接收</h2><p>控制端收件箱</p></div>${ic('file')}</div><div id="inboxList"><div class="skel sk-h52"></div></div></section>
      <section class="file-panel file-history" aria-labelledby="file-history-title">
        <div class="file-panel-header"><div><h2 id="file-history-title">操作记录</h2><p>查发出文件、传输回执和录像</p></div></div>
        <div class="file-history-block"><h3>我发出的</h3><div id="sentList"><div class="skel sk-h52"></div></div></div>
        <div class="file-history-block"><h3>${t('files.auditTitle')}</h3><div id="auditList"><div class="skel sk-h52"></div></div></div>
        <div class="file-history-block"><h3>${t('rec.title')}</h3><div id="recList"><div class="skel sk-h52"></div></div><div id="recPlayer" hidden></div></div>
      </section>
    </div>`;
  $('#files-device-directory', view).onclick = () => navigate('devices');
  loadInboxList(view, seq);
  loadSentList(view, seq);
  mountAuditList(view, seq);
  mountRecList(view, seq);
};
/* RC-08：只读取本人的传输审计；空表必须来自有效响应。 */
const auditLoads = new WeakMap();
async function mountAuditList(root, seq) {
  const box = $('#auditList', root); if (!box) return;
  const ticket = {}, gen = S.sessGen;
  auditLoads.set(box, ticket);
  const stale = () => auditLoads.get(box) !== ticket || gen !== S.sessGen ||
    (seq != null && seq !== renderSeq) || !box.isConnected;
  const keepFocus = box.contains(document.activeElement);
  box.innerHTML = '<div class="skel sk-h52" tabindex="-1" role="status" aria-label="正在查询传输记录"></div>';
  const loading = box.firstElementChild;
  if (keepFocus) loading.focus({preventScroll:true});
  const r = await api('/license/api/files/audit?limit=50', { retry:false, timeoutMs:8000 });
  if (stale()) {
    if (auditLoads.get(box) === ticket) box.replaceChildren();
    return;
  }
  const refocus = document.activeElement === loading;
  const rows = r.json?.audit, seen = new Set();
  const valid = r.status === 200 && r.ok === true && r.json?.ok === true && Array.isArray(rows) &&
    rows.length <= 50 && rows.every(a => {
      if (!a || typeof a.transferId !== 'string' || !a.transferId.trim() || seen.has(a.transferId) ||
          typeof a.filename !== 'string' || !a.filename.trim() ||
          !Number.isSafeInteger(a.size) || a.size < 0 ||
          !Number.isSafeInteger(a.startedAt) || a.startedAt <= 0 || a.startedAt > 8640000000000000 ||
          !['completed','failed','cancelled'].includes(a.result) ||
          (a.reason != null && typeof a.reason !== 'string')) return false;
      seen.add(a.transferId);
      return true;
    });
  if (!valid) {
    box.innerHTML = '<div class="note err"><span role="status">传输记录暂时不可用。</span> <button type="button" class="btn sm grey" data-audit-retry>重试</button></div>';
    const retry = $('[data-audit-retry]', box);
    retry.onclick = () => { if (!stale()) mountAuditList(root, seq); };
    if (refocus) retry.focus({preventScroll:true});
    return;
  }
  const pill = { completed: 'ok', failed: 'err', cancelled: 'warn' };
  const txt = { completed: t('files.auditCompleted'), failed: t('files.auditFailed'), cancelled: t('files.auditCancelled') };
  const result = document.createElement('div');
  result.tabIndex = -1;
  if (rows.length) {
    result.setAttribute('role','list');
    result.setAttribute('aria-label',t('files.auditTitle'));
    result.innerHTML = rows.map(a => `<div class="dev" role="listitem"><span class="devic">${ic('file')}</span><span class="devtx"><b>${esc(a.filename)}</b><small>${esc(fmtSize(a.size))} · ${esc(fmtDate(a.startedAt))}${a.reason ? ' · ' + esc(a.reason) : ''}</small></span><span class="ops"><span class="pill ${pill[a.result]}">${esc(txt[a.result])}</span></span></div>`).join('');
  } else {
    result.setAttribute('role','status');
    result.innerHTML = QFComponents.render('empty-state',{title:t('files.noAudit')});
  }
  box.replaceChildren(result);
  if (refocus) result.focus({preventScroll:true});
}
/* RC-10 录像列表＋回放器（QF-REC-1 §5）：列表、加载、播放、seek、变速、
 * 边下边播、隐私提示。回放的是事件流（光标轨迹＋档位标记），不是视频画面。 */
let fileRecListSeq = 0;
async function mountRecList(root, seq) {
  const box = $('#recList', root); if (!box) return;
  const id = ++fileRecListSeq, gen = S.sessGen;
  const stale = () => id !== fileRecListSeq || gen !== S.sessGen || (seq != null && seq !== renderSeq) || !box.isConnected;
  box.innerHTML = '<div class="skel sk-h52" role="status" aria-label="正在查询录像"></div>';
  const r = await QFRecording({}).list();
  if (stale()) return;
  if (!r || r.ok !== true || !Array.isArray(r.recordings) ||
      !r.recordings.every(v => v && typeof v.sessionId === 'string' && v.sessionId.trim())) {
    bindFilesReadRetry(box, '录像列表暂时不可用。', () => mountRecList(root, seq));
    return;
  }
  if (!r.recordings.length) { box.innerHTML = QFComponents.render('empty-state',{title:t('rec.noRecordings')}); return; }
  box.innerHTML = r.recordings.map(v => `<div class="dev"><span class="devic">${ic('monitor')}</span><span class="devtx"><b>${esc(v.sessionId)}</b><small>${esc(v.deviceId || '')} · ${esc(v.tier || '')} · ${esc(fmtDate(v.startedAt))} · ${esc(fmtSize(v.bytes || 0))}</small></span><span class="ops"><button class="btn sm" data-rec-play="${esc(v.sessionId)}">${esc(t('rec.play'))}</button></span></div>`).join('');
  box.querySelectorAll('[data-rec-play]').forEach(btn => btn.onclick = () => {
    if (!stale()) mountRecPlayer(root, btn.getAttribute('data-rec-play'));
  });
}
function stopFileReplay() { if (S._stopFileReplay) S._stopFileReplay(); }
function mountRecPlayer(root, sessionId, fromButton = document.activeElement) {
  const wrap = $('#recPlayer', root); if (!wrap || !sessionId) return;
  stopFileReplay();
  const gen = S.sessGen, seq = renderSeq, ctl = new AbortController();
  wrap.hidden = false;
  wrap.innerHTML = `<p class="text-sub fs-13">${esc(t('rec.privacy'))}</p>
    <canvas id="recCanvas" width="640" height="360" style="width:100%;background:var(--bg2)"></canvas>
    <div class="flex-row mt-10"><button class="btn sm" id="recPlayBtn" disabled>${esc(t('rec.play'))}</button>
    <input type="range" id="recSeek" min="0" max="1000" value="0" style="flex:1" aria-label="seek" disabled>
    <select id="recSpeed" aria-label="speed" disabled><option value="0.5">0.5x</option><option value="1" selected>1x</option><option value="2">2x</option></select>
    <span id="recTime" class="fs-13">0:00 / 0:00</span></div>
    <p class="fs-13 text-sub" id="recStatus" role="status">${esc(t('rec.loading'))}</p>
    <button type="button" class="btn sm grey" id="recRetry" hidden>重试读取录像</button>
    <button type="button" class="btn sm grey" id="recClose">关闭回放</button>`;
  const canvas = $('#recCanvas', wrap), playBtn = $('#recPlayBtn', wrap), seekEl = $('#recSeek', wrap),
    speedEl = $('#recSpeed', wrap), timeEl = $('#recTime', wrap), statusEl = $('#recStatus', wrap);
  const ctx2d = canvas.getContext('2d');
  // 画布颜色走 token（lint-no-colors：JS 内不得出现 hex 字面量）：背景由
  // CSS var(--bg2) 承担，前景色运行时从 token 读（F-05：取 --text-1 主文字色；
  // 注册表无 --text，旧写法恒回空串、恒 fallback 到 'CanvasText'）。
  const recFg = () => { try { return (getComputedStyle(document.documentElement).getPropertyValue('--text-1') || '').trim() || 'CanvasText'; } catch (e) { return 'CanvasText'; } };
  const fmtT = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  let maxX = 1920, maxY = 1080; // 远端分辨率未知：先按 1920×1080 归一，载入后按事件最大值重算
  const draw = (player) => {
    if (!ctx2d) return;
    const st = player.state();
    ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    ctx2d.fillStyle = recFg();
    ctx2d.beginPath();
    ctx2d.arc(Math.max(4, Math.min(canvas.width - 4, st.cursor.x / maxX * canvas.width)), Math.max(4, Math.min(canvas.height - 4, st.cursor.y / maxY * canvas.height)), 6, 0, Math.PI * 2);
    ctx2d.fill();
    ctx2d.font = '14px sans-serif';
    ctx2d.fillText(st.tier ? ('tier: ' + st.tier) : '', 10, 20);
    if (timeEl) timeEl.textContent = fmtT(st.playheadMs - player.startAt) + ' / ' + fmtT(st.durationMs);
    if (seekEl && st.durationMs > 0) seekEl.value = String(Math.round((st.playheadMs - player.startAt) / st.durationMs * 1000));
  };
  const rec = QFRecording({ signal: ctl.signal });
  let player = null, tickTimer = null;
  const stopTick = () => { if (tickTimer !== null) { clearInterval(tickTimer); tickTimer = null; } };
  const shell = $('#shellRoot');
  const current = () => S._stopFileReplay === close && gen === S.sessGen && seq === renderSeq &&
    S.auth === 'in' && !shell?.hidden && wrap.isConnected && canvas.isConnected;
  const observer = new MutationObserver(() => { if (!current()) close(); });
  const close = () => {
    if (S._stopFileReplay !== close) return;
    S._stopFileReplay = null;
    ctl.abort();
    observer.disconnect();
    stopTick();
    if (player) player.pause();
    if (wrap.isConnected) { wrap.hidden = true; wrap.replaceChildren(); }
  };
  S._stopFileReplay = close;
  observer.observe(root, { childList: true, subtree: true });
  if (shell) observer.observe(shell, { attributes: true, attributeFilter: ['hidden'] });
  $('#recClose', wrap).onclick = () => {
    const mayFocus = current() && fromButton?.matches?.('[data-rec-play]');
    close();
    if (mayFocus && fromButton.isConnected) fromButton.focus();
  };
  const retry = $('#recRetry', wrap);
  const unavailable = (result) => {
    if (!current()) { close(); return; }
    const definitive = result?.code === 'NOT_FOUND';
    statusEl.textContent = definitive ? '录像不存在或无权限查看。' : '录像暂时无法读取。';
    retry.hidden = definitive;
    if (!definitive) retry.onclick = () => { if (current()) mountRecPlayer(root, sessionId, fromButton); };
  };
  (async () => {
    const idx = await rec.getIndex(sessionId);
    if (!current()) { close(); return; }
    if (!idx || idx.ok !== true) { unavailable(idx); return; }
    const index = idx.index;
    if (index !== null && (!index || !Array.isArray(index.index) || (index.sessionId && index.sessionId !== sessionId))) {
      unavailable(); return;
    }
    const dl = await rec.downloadBytes(sessionId);
    if (!current()) { close(); return; }
    if (!dl || dl.ok !== true) { unavailable(dl); return; }
    player = QFRecPlayer({ onEvent: () => { if (current()) draw(player); else close(); } });
    const loaded = player.load(dl.text, index);
    const skipped = loaded.skipped + (dl.text.slice(player.consumedBytes).trim() ? 1 : 0);
    if (player.events.some(ev => !ev || !Number.isFinite(ev.at) || !QF_REC_EVENT_TYPES.includes(ev.type))) {
      unavailable(); return;
    }
    if (!loaded.events) {
      if (skipped) unavailable();
      else statusEl.textContent = '这段录像没有可回放的事件。';
      return;
    }
    let mx = 0, my = 0;
    player.events.forEach((ev) => { if (ev.type === 'input' && ev.kind === 'mouse') { mx = Math.max(mx, Number(ev.x) || 0); my = Math.max(my, Number(ev.y) || 0); } });
    if (mx > 0) maxX = mx; if (my > 0) maxY = my;
    statusEl.textContent = '共 ' + loaded.events + ' 个可回放事件' + (skipped ? '，另有 ' + skipped + ' 条无法读取。' : '。');
    playBtn.disabled = seekEl.disabled = speedEl.disabled = false;
    draw(player);
    playBtn.onclick = () => {
      if (!current()) { close(); return; }
      if (player.state().playing) { player.pause(); playBtn.textContent = t('rec.play'); stopTick(); }
      else if (player.play()) {
        playBtn.textContent = t('rec.pause');
        tickTimer = setInterval(() => {
          if (!current()) { close(); return; }
          draw(player);
          if (!player.state().playing) { playBtn.textContent = t('rec.play'); stopTick(); }
        }, 200);
      }
    };
    seekEl.oninput = () => {
      if (!current()) { close(); return; }
      player.seek(Math.round(Number(seekEl.value) / 1000 * player.durationMs()));
      draw(player);
    };
    speedEl.onchange = () => { if (current()) player.setSpeed(parseFloat(speedEl.value)); else close(); };
  })().catch(() => unavailable());
}
/* ================= 远程桌面（旧跳板路由，2.4.0 起改道会话融合视图） =================
   历史链接/菜单仍可落到 #/remote/<设备名>：不再顶层跳原生页，统一改道 openSession。 */
Views.remote = async function (view, name) {
  openSession('desktop', { name: name || '' });
};

/* ================= 好友 ================= */
let frPaintSeq = 0;   // 好友页 paint 代次，防止旧回包覆盖新渲染
Views.friends = async function (view, param, seq) {
  view.innerHTML = `<h1 class="pt">好友</h1><p class="psub">添加好友后，可将自己的设备组共享给对方协助处理。官方客服为系统联系人，不可删除、不参与设备共享。</p>
    <div class="card"><h3>好友申请 <span class="fr-cnt" id="frReqCnt" hidden></span></h3><div id="frReqs"><div class="skel sk-h52"></div></div></div>
    <div class="grid2"><div class="card chatlist"><h3>好友列表</h3><div id="frList"><div class="skel sk-h52"></div></div>
      <div class="field mt-16"><label>添加好友（输入对方完整账号）</label><input id="fr-q" placeholder="对方账号"></div>
      <button class="btn sm" id="fr-add">发送好友申请</button> <span class="text-sub fs-13" id="fr-msg"></span>
      <div id="frOutReq"></div></div>
    <div class="card"><h3>共享给我的设备组</h3><div id="frIn"><div class="skel sk-h52"></div></div>
      <h3 class="mt-18">我共享出的</h3><div id="frOut"><div class="skel sk-h40"></div></div></div></div>`;
  ensureChatToken(false);
  const anchor = $('#frList', view), gen = S.sessGen;
  const live = () => gen === S.sessGen && (seq == null || seq === renderSeq) && anchor.isConnected;
  const canWrite = () => live() && S.auth === 'in' && !!S.user && S.license?.username === S.user && !QFHooks.isRestrictedEntry();
  const pending = new Set();
  const support = '<button class="row" data-support="1"><span class="tile">' + ic('users') +
    '</span><span><b>官方客服</b><small>智能客服与人工客服的统一入口</small></span><span class="tag">系统</span><span class="chev">' + ic('chevR') + '</span></button>';
  const validRows = (rows, key) => Array.isArray(rows) && rows.every(row => row && typeof row[key] === 'string' && !!row[key].trim());
  const update = async (key, url, json, liveButton, button, okText) => {
    if (!canWrite() || !liveButton() || pending.has(key)) return;
    pending.add(key);
    if (button) button.disabled = true;
    try {
      const rr = await api(url, { method: 'POST', json });
      if (!liveButton()) return;
      if (rr.ok === true && rr.json?.ok === true) {
        toast(rr.json.msg || okText, 'ok'); paint();
      } else toast(rr.json?.ok === false && rr.json.msg || '操作未确认，请刷新核对后再试。', 'err');
    } finally {
      pending.delete(key);
      if (button?.isConnected) button.disabled = false;
    }
  };
  const paint = async () => {
    if (!live()) return;
    const myPaint = ++frPaintSeq;
    const current = () => live() && myPaint === frPaintSeq;
    // 失败分支（catch 与业务失败共用同一渲染，且都不碰角标）
    const failRender = () => {
      if (!current()) return;
      anchor.innerHTML = support + '<div class="note err" role="status">好友服务暂时不可用。 <button type="button" class="btn sm grey" data-friends-retry>重试</button></div>';
      $('[data-support]', anchor).onclick = () => navigate('support');
      $('[data-friends-retry]', anchor).onclick = paint;
      $('#frReqs', view).innerHTML = '<div class="note warn" role="status">暂时无法确认好友申请。</div>';
      const c = $('#frReqCnt', view); if (c) { c.hidden = true; c.textContent = ''; }
      $('#frOutReq', view).innerHTML = '';
      for (const id of ['#frIn', '#frOut']) $(id, view).innerHTML = '<div class="note warn" role="status">暂时无法确认设备共享。</div>';
    };
    try {
      const r = await api('/api/friends/me');
      if (!current()) return;
      const j = r.json;
      if (r.status !== 200 || j?.ok !== true || !validRows(j.requestsIn, 'from') ||
          !validRows(j.requestsOut, 'to') || !validRows(j.friends, 'name') ||
          !validRows(j.sharesIn, 'owner') || !validRows(j.sharesOut, 'grantee') || !Array.isArray(j.myGroups) ||
          (typeof j.user === 'string' && S.user && j.user.toLowerCase() !== String(S.user).toLowerCase())) {
        failRender(); return;
      }
      const reqN = j.requestsIn.length;

      // ---- 角标与标题计数 ----
      badgeEpoch++;
      setFriendBadge(reqN);
      const cnt = $('#frReqCnt', view);
      if (cnt) { if (reqN > 0) { cnt.hidden = false; cnt.textContent = String(reqN); } else { cnt.hidden = true; cnt.textContent = ''; } }

      // ---- 好友申请（独立整幅卡）----
      const reqBox = $('#frReqs', view);
      let rq = '';
      j.requestsIn.forEach(q => { rq += `<div class="row"><span class="tile">${ic('user')}</span><span><b>${esc(q.from)}</b><small>请求添加您为好友</small></span><span class="ops"><button class="btn sm" data-acc="${esc(q.from)}">同意</button><button class="btn sm grey" data-rej="${esc(q.from)}">拒绝</button></span></div>`; });
      if (!reqN) rq = QFComponents.render('empty-state',{title:'暂无待处理的好友申请', sub:'有新的好友申请时会显示在这里。'});
      reqBox.innerHTML = rq;
      reqBox.querySelectorAll('[data-acc],[data-rej]').forEach(b => b.onclick = () => {
        const accept = b.hasAttribute('data-acc');
        const username = b.getAttribute(accept ? 'data-acc' : 'data-rej');
        return update('respond:' + username, '/api/friends/respond', { username, accept },
          () => current() && b.isConnected, b, accept ? '已同意好友申请。' : '已拒绝好友申请。');
      });

      // ---- 好友列表（删去 requestsIn 段，其余逐字不变）----
      const list = $('#frList', view);
      let h = support;
      (j.friends || []).forEach(f => { /* MOBILE-FIX 2026-11-14（C-04）：副文案不再写死“好友”。
        有可用数据时显示在线态／备注／角色／最近活跃；无可用数据时直接去掉
        副文案（后端未返这些字段时不编假信息，字段齐了自动显示）。 */
        const fParts = [];
        if (f.online === true) fParts.push('在线'); else if (f.online === false) fParts.push('离线');
        if (f.remark || f.note) fParts.push(f.remark || f.note);
        if (f.role) fParts.push(f.role);
        const fLast = f.lastActive || f.lastSeen || f.lastActiveMs;
        if (typeof fLast === 'number' && isFinite(fLast) && fLast > 0) fParts.push('最近活跃 ' + fmtDate(fLast < 1e12 ? fLast * 1000 : fLast));
        const fSub = fParts.join(' · ');
        h += `<div class="row"><span class="tile">${ic('user')}</span><span><b>${esc(f.name)}</b>${fSub ? `<small>${esc(fSub)}</small>` : ''}</span><span class="ops"><button class="btn sm ghost" data-share="${esc(f.name)}">共享设备</button><button class="btn sm grey" data-del="${esc(f.name)}">删除</button></span></div>`; });
      if (!(j.friends || []).length) h += QFComponents.render('empty-state',{title:'暂无好友', sub:'在下方输入对方完整账号发送申请。'});
      list.innerHTML = h;
      const sup = $('[data-support]', list); if (sup) sup.onclick = () => navigate('support');
      list.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
        if (!current() || !b.isConnected) return;
        const username = b.getAttribute('data-del');
        confirmModal('删除好友', '删除后将同时撤销双方的设备共享，确定删除 ' + username + ' 吗？', '删除', () =>
          update('remove:' + username, '/api/friends/remove', { username }, () => current() && b.isConnected, b, '已删除好友。'));
      });
      list.querySelectorAll('[data-share]').forEach(b => b.onclick = () => {
        if (!current() || !b.isConnected) return;
        const username = b.getAttribute('data-share');
        const groups = j.myGroups.map(g => ({ id: typeof g === 'string' ? g : g?.meshid || g?.id, name: g?.name || g?.meshName }))
          .filter(g => typeof g.id === 'string' && g.id.trim());
        if (!groups.length) { toast('暂无经确认可共享的设备组。', 'warn'); return; }
        const opts = groups.map(g => `<option value="${esc(g.id)}">${esc(g.name || g.id)}</option>`).join('');
        const modal = showModal('共享设备给 ' + username,
          `<div class="field"><label>设备组</label><select data-share-group aria-label="设备组">${opts}</select></div>
           <div class="field"><label>共享档位</label><select data-share-tier aria-label="共享档位"><option value="B">只看</option><option value="B2">可操作</option></select></div>
           <p class="text-sub fs-13">共享方随时可撤销；完整控制档不提供共享。</p>`,
          [{ label: '取消' }, { label: '确认共享', primary: true, onClick: async () => {
            const stillCurrent = () => current() && b.isConnected && modal.mask.isConnected;
            if (!stillCurrent()) return;
            const meshid = $('[data-share-group]', modal.mask)?.value;
            const tier = $('[data-share-tier]', modal.mask)?.value;
            if (!groups.some(g => g.id === meshid) || (tier !== 'B' && tier !== 'B2')) return;
            return update('share:' + username + ':' + meshid, '/api/friends/share', { username, meshid, tier: tier === 'B2' ? 'operate' : 'view' },
              stillCurrent, b, '已共享。');
          } }]);
      });

      // ---- 我发送的申请 ----
      const outBox = $('#frOutReq', view);
      outBox.innerHTML = (Array.isArray(j.requestsOut) && j.requestsOut.length)
        ? `<h3 class="mt-18">我发送的申请</h3>` + j.requestsOut.map(o => `<div class="row"><span class="tile">${ic('user')}</span><span><b>${esc(o.to || '')}</b></span><span class="tag">等待对方同意</span></div>`).join('')
        : '';

      // ---- 共享给我的 / 我共享出的（逐字不变）----
      $('#frIn', view).innerHTML = (j.sharesIn || []).length ? j.sharesIn.map(s => rowInfoHtml('monitor', (s.meshName || '共享设备组') + '（来自 ' + (s.owner || '') + '）', ((s.tier === 'operate' || s.tier === 'B2') ? '可操作' : '只看'))).join('') : QFComponents.render('empty-state',{title:'暂无共享给我的设备组', sub:'好友共享后将显示在这里。'});
      $('#frOut', view).innerHTML = (j.sharesOut || []).length ? j.sharesOut.map(s => `<div class="row"><span class="tile">${ic('monitor')}</span><span><b>${esc(s.meshName || '设备组')}</b><small>共享给 ${esc(s.grantee || '')} · ${(s.tier === 'operate' || s.tier === 'B2') ? '可操作' : '只看'}</small></span><span class="ops"><button class="btn sm grey" data-unshare="${esc(s.grantee || '')}|${esc(s.meshid || '')}">撤销</button></span></div>`).join('') : QFComponents.render('empty-state',{title:'暂无共享出的设备组', sub:'在好友列表中点「共享设备」即可共享。'});
      view.querySelectorAll('[data-unshare]').forEach((b, i) => b.onclick = () => {
        const row = j.sharesOut[i];
        if (!row?.meshid || typeof row.meshid !== 'string') return;
        return update('unshare:' + row.grantee + ':' + row.meshid, '/api/friends/unshare',
          { username: row.grantee, meshid: row.meshid }, () => current() && b.isConnected, b, '已撤销共享。');
      });
    } catch (_) { failRender(); }
  };
  const add = $('#fr-add', view), field = $('#fr-q', view), msg = $('#fr-msg', view);
  add.onclick = async () => {
    if (!canWrite() || add.disabled) return;
    const q = field.value.trim();
    if (!q) { msg.textContent = '请输入对方完整账号。'; return; }
    const unchanged = () => canWrite() && add.isConnected && field.value.trim() === q;
    add.disabled = true;
    msg.textContent = '正在核对账号…';
    try {
      const found = await api('/api/friends/search', { method: 'POST', json: { username: q } });
      if (!unchanged()) return;
      if (found.ok !== true || found.json?.ok !== true || typeof found.json.found !== 'boolean') {
        msg.textContent = (found.json?.ok === false && found.json.msg) || '暂时无法核对账号，请稍后重试。';
        return;
      }
      if (!found.json.found) { msg.textContent = '未找到该账号，请核对完整账号。'; return; }
      if (typeof found.json.name !== 'string' || found.json.name !== q.toLowerCase()) {
        msg.textContent = '查询结果与输入账号不一致，未发送申请。'; return;
      }
      const r = await api('/api/friends/request', { method: 'POST', json: { username: q } });
      if (!unchanged()) return;
      const ok = r.ok === true && r.json?.ok === true;
      msg.textContent = (ok || r.json?.ok === false) && r.json?.msg ||
        (ok ? '好友申请已发送。' : '发送未确认，请先核对后再试。');
      if (ok) paint();
    } finally {
      if (add.isConnected) add.disabled = false;
    }
  };
  field.addEventListener('input', () => { msg.textContent = ''; });
  paint();
};

/* ---------------- 聊天令牌（控制台单点登录换票） ----------------
   聊天服务 /chat/api/* 只认 x-qfchat-token：凭控制台会话（xid）经
   POST /chat/api/sso 换取，服务端每次现签新票（有效期 12 小时、旧票
   并存不作废）。令牌只存内存、随控制台会话生死；接口回 401 时强制
   重换一次再重试，首次 401 的服务端原因不丢弃（重试仍失败时优先显
   示）。换票失败（手动退出聊天／账号不可用聊天／未登录控制台）把
   服务端原因原样交回调用方显示，不许用笼统文案掩盖。并发换票合并
   为一路；换票失败只清本路开始时那张旧票，不误清并发刚换好的新票。 */
let chatTok = '', chatTokAt = 0, chatTokGen = 0, chatTokFlight = null, chatTokUser = ''; // DS-R07/S3 补修：chatTokUser＝当前聊天票的签发身份
/* 登出 / 会话失效被踢时的聊天令牌复位：自增代号使任何在飞的换票请求作废，
   其迟到的成功响应绝不会再把上一个账号的令牌写回 chatTok（C-16）。 */
function qfChatTokenReset() {
  chatTok = ''; chatTokAt = 0; chatTokGen++; chatTokFlight = null; chatTokUser = '';
}
function ensureChatToken(force) {
  /* DS-R07/S3 补修：聊天票绑定签发身份——跨标签切号后本页 S.user 已是新账号而旧票未过期，
     入口先复位，强制以当前控制台会话重新换票，绝不让旧账号的票在本页继续用。 */
  if (chatTok && chatTokUser && S.user && chatTokUser !== S.user) qfChatTokenReset();
  if (!force && chatTok && (Date.now() - chatTokAt) < 11 * 3600 * 1000 && (!chatTokUser || !S.user || chatTokUser === S.user)) return Promise.resolve({ ok: true });
  /* 在飞换票一律合并（含 force）：并发 401 只换一次票，避免多个强制换票
     共享同一 gen0 时，后完成者被 gen 校验误判为「登录状态已变更」（N-1）。
     登出复位由 qfChatTokenReset 置空 flight＋自增 gen，迟到成功仍被丢弃。 */
  if (chatTokFlight) return chatTokFlight;
  const gen0 = chatTokGen;
  const mintUser = S.user || ''; // DS-R07/S3：签发目标身份——换票开始时捕获（sso 回执不含 user 字段，成功时以此记 chatTokUser）
  const flight = (async () => {
    const r = await api('/chat/api/sso', { method: 'POST', json: {} });
    if (r.status === 200 && r.json && r.json.ok && r.json.token) {
      /* 换票期间发生过登出/换账号：此票属于上一个账号，直接丢弃，绝不复活。 */
      if (chatTokGen !== gen0) return { ok: false, msg: '登录状态已变更，请重新打开聊天。' };
      chatTok = r.json.token; chatTokAt = Date.now(); chatTokGen++; chatTokUser = mintUser;
      return { ok: true };
    }
    if (chatTokGen === gen0) { chatTok = ''; chatTokAt = 0; }
    if (r.networkError) return { ok: false, network: true, msg: '网络连接失败，请检查网络后重试。' };
    /* MOBILE-FIX 2026-11-14（C-03）：SSO 换票失败不再一律写“请重新登录后再试”
       ——重登录修不好 SSO 故障；给重试／联系管理员。403 仍走专属文案。 */
    return { ok: false, msg: (r.json && r.json.msg) || (r.status === 403 ? '该账号不能使用聊天功能。' : '聊天服务暂时不可用，请点「重新加载」重试；若一直失败，请联系管理员。') };
  })();
  chatTokFlight = flight;
  const done = () => { if (chatTokFlight === flight) chatTokFlight = null; };
  flight.then(done, done);
  return flight;
}

async function chatApi(path, opts) {
  opts = opts || {};
  const method = String(opts.method || 'GET').toUpperCase();
  const gen = CH.gen, user = S.user;
  const stale = () => gen !== CH.gen || user !== S.user;
  const staleReply = { status: 0, ok: false, json: null, ssoError: '账号已切换。' };
  let t = await ensureChatToken(false);
  if (stale()) return staleReply;
  if (!t.ok) return { status: 0, ok: false, json: null, text: '', ssoError: t.msg, networkError: !!t.network };
  const call = () => api(path, Object.assign({}, opts, { headers: Object.assign({}, opts.headers || {}, { 'x-qfchat-token': chatTok }) }));
  let r = await call();
  if (stale()) return staleReply;
  /* 401：服务端未执行业务，换票后重发安全（含非幂等 POST）；
     200 但响应体非 JSON 时请求可能已被服务端执行，只对幂等白名单重发，
     否则 POST /chat/api/send 等会被二次投递。 */
  if (r.status === 401 || (r.status === 200 && !r.json && apiRetrySafe(method, path))) {
    const firstMsg = (r.json && (r.json.msg || r.json.error)) || '';
    t = await ensureChatToken(true);
    if (stale()) return staleReply;
    if (!t.ok) return { status: 0, ok: false, json: null, text: '', ssoError: t.msg, networkError: !!t.network };
    r = await call();
    if (stale()) return staleReply;
    // CS2-1 修复（DS 门一成稿，候选丙）：首次 401/非 JSON 的原因只作为顶层诊断
    // 字段 firstMsg 保留，绝不改写重试响应的 json——旧回填会把失败伪装成成功
    // （200 非 JSON 被造出 {msg} 而走成功分支）、污染成功载荷、错置真因。
    // 消费方 paintList/cq/apiErrText 只读 json，不读 firstMsg。
    if (firstMsg) r = Object.assign({}, r, { firstMsg });
  }
  return r;
}

/* ================= 聊天对话区（C2 收编二期·变基重建） =================
   对话区改为控制台原生组件，不再内嵌独立聊天页。加密与解锁机制与
   独立页完全一致（同一套 /chat/api/* 接口、同一份 crypto-core 加密
   核心、同一静默解锁主序：托管副本→设备副本→无钥匙静默建钥匙），
   本组件移植独立页已验证的客户端逻辑，仅把页面级 DOM 换成组件内
   元素、把登录/单点登录换成控制台既有的聊天令牌通道（chatApi）。
   服务器只见密文的性质不变；独立 /chat 页在本组件验收后按设计退役。 */
let chatLibsP = null;
function ensureChatLibs() {
  if (window.QFChatCrypto && window.sodium) return Promise.resolve();
  if (chatLibsP) return chatLibsP;
  const load = (src) => new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src;
    s.onload = res; s.onerror = () => rej(new Error('lib-load-failed'));
    document.head.appendChild(s);
  });
  chatLibsP = (async () => {
    await load('/chat/libsodium-sumo.js');
    await load('/chat/libsodium-wrappers.js');
    await load('/chat/crypto-core.js');
    await window.QFChatCrypto.ready();
  })();
  chatLibsP.catch(() => { chatLibsP = null; });
  return chatLibsP;
}
const CH = {
  priv: '', vaultKey: '', pubCache: {}, convKeyCache: {},
  currentWith: '', lastEventSeq: 0, rendered: new Set(),
  removedIds: new Set(),   // 已撤回/已删消息 id：防其 msg 事件迟到重处理时复活（见 chHandleEvent）
  history: {}, traces: {}, pollTimer: null, pollBusy: false, sending: new Set(), unconfirmed: new Map(),
  delivery: new Map(), reading: new Set(), readWatch: null, metaRetryAt: 0,
  locked: true, pendingWith: '', shellDeviceKey: '', _unlockP: null, _recallBusy: new Set(), _deleteBusy: false,
  deviceMeta: [], hasSessionCopy: false, convMeta: {},
  /* C-04：全局轮询游标 lastEventSeq 只由 chPollOnce 实际消费事件后推进；
     已读一律按会话上报（服务端 /read 写 marks[我]=max(原值, uptoSeq)）。 */
  pendingEvents: [],  // 已取回但暂无法解密/写入的事件，下轮重放（上限 200）
  historyLoaded: false,
  gen: 0              // 账号态代号：登出/复位时自增，在飞异步据此丢弃迟到结果
};
let CHV = null; // { view, hooks } 当前挂载点
let chatBootSeq = 0; // 启动代次：挂载/卸载时自增，迟到的旧 boot 据此收手（N-4）
const chEl = (id) => CHV ? CHV.view.querySelector('#' + id) : null;
const CHC = () => window.QFChatCrypto;
async function cq(method, path, body) {
  const opts = { method };
  if (body !== undefined) opts.json = body;
  const r = await chatApi(path, opts);
  if (r.ssoError) throw new Error(r.ssoError);
  if (r.networkError) throw new Error('网络连接失败，请检查网络后重试。'); // CS2-2：接口自身网络失败走网络文案
  if (!r.json) throw new Error('聊天服务暂时不可用，请稍后再试。');
  if (!r.ok || r.json.ok === false) {
    const error = new Error(r.json.msg || ('HTTP ' + r.status));
    error.rejected = r.json.ok === false && r.status >= 400 && r.status < 500 && r.status !== 408;
    throw error;
  }
  return r.json;
}
function chFmt(at) { const d = new Date(at); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function chAvatarIdx(name) { let h = 0; const s = String(name || '?'); for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 2; }/* 六项②：头像圆盘二档（av0/av1），颜色由 CSS 按主题取自页面已计灰阶，不另增；深色下深灰盘近乎隐形，仅靠首字母区分 */

/* ---------- 设备密钥与设备包裹副本（移植独立页，语义不变） ---------- */
function chDeviceIdFor(kind) {
  const key = 'qfchat-device-id-' + kind;
  let id = null;
  try { id = localStorage.getItem(key); } catch (e) {}
  if (!id) {
    const bytes = new Uint8Array(16);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    id = kind + '-' + Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem(key, id); } catch (e) {}
  }
  return id;
}
function chIdbOpen() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('indexeddb-unavailable'));
    const rq = indexedDB.open('qfremote-chat', 1);
    rq.onupgradeneeded = () => { try { rq.result.createObjectStore('kv'); } catch (e) {} };
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
}
async function chIdbGet(key) {
  const db = await chIdbOpen();
  return new Promise((resolve, reject) => {
    const rq = db.transaction('kv', 'readonly').objectStore('kv').get(key);
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
}
async function chIdbSet(key, val) {
  const db = await chIdbOpen();
  return new Promise((resolve, reject) => {
    const rq = db.transaction('kv', 'readwrite').objectStore('kv').put(val, key);
    rq.onsuccess = () => resolve();
    rq.onerror = () => reject(rq.error);
  });
}
let _chWebKeyP = null; let _chWebKeyNull = false;
function chWebDeviceKey(create) {
  if (!(window.crypto && crypto.subtle && window.indexedDB)) return Promise.resolve(null);
  if (!_chWebKeyP) {
    // 高-2：null 决议不缓存——首次 create=false 取不到 key 时决议为 null，
    // 必须把 _chWebKeyP 复位，否则之后 create=true 也永远拿到缓存的 null，
    // 设备密钥永无生成之日。非 null 决议照常缓存；在飞期间并发调用仍共用
    // 同一份 promise（单飞不变），复位只发生在决议落定之后。
    _chWebKeyP = (async () => {
      let k = null;
      try { k = await chIdbGet('deviceKey'); } catch (e) {}
      if (!k && create) {
        k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        try { await chIdbSet('deviceKey', k); } catch (e) { return null; }
      }
      return k || null;
    })().then((k) => { if (!k) _chWebKeyP = null; return k; }, () => { _chWebKeyP = null; return null; });
  }
  return _chWebKeyP;
}
async function chWebWrap(secretB64, key) {
  const C = CHC();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, C.decBytes(secretB64));
  return { kind: 'webcrypto-aesgcm-v1', iv: C.encBytes(new Uint8Array(iv)), cipher: C.encBytes(new Uint8Array(ct)) };
}
async function chWebUnwrap(blob, key) {
  const C = CHC();
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: C.decBytes(blob.iv) }, key, C.decBytes(blob.cipher));
    return C.encBytes(new Uint8Array(pt));
  } catch (e) { return null; }
}
function chLocalDeviceKey(create) {
  const C = CHC();
  let k = null;
  try { k = localStorage.getItem('qfchat-device-key-v1'); } catch (e) {}
  if (!k && create) {
    k = C.newDeviceKey();
    try { localStorage.setItem('qfchat-device-key-v1', k); } catch (e) {}
  }
  return k;
}
async function chBuildDeviceCopyFor(kind, privB64, vaultB64) {
  const C = CHC();
  try {
    if (kind === 'shell') {
      if (!CH.shellDeviceKey) return null;
      return { deviceId: chDeviceIdFor('shell'), platform: 'shell', wrappedPriv: C.wrapWithKey(privB64, CH.shellDeviceKey), wrappedVault: C.wrapWithKey(vaultB64, CH.shellDeviceKey) };
    }
    if (kind === 'web') {
      const key = await chWebDeviceKey(true);
      if (!key) return null;
      const wp = await chWebWrap(privB64, key);
      const wv = await chWebWrap(vaultB64, key);
      return { deviceId: chDeviceIdFor('web'), platform: 'web', wrappedPriv: wp, wrappedVault: wv };
    }
    if (kind === 'local') {
      const k = chLocalDeviceKey(true);
      if (!k) return null;
      return { deviceId: chDeviceIdFor('local'), platform: 'web', wrappedPriv: C.wrapWithKey(privB64, k), wrappedVault: C.wrapWithKey(vaultB64, k) };
    }
  } catch (e) { /* 设备副本是静默增强，失败不影响主流程 */ }
  return null;
}
async function chBuildFirstDeviceCopy(privB64, vaultB64) {
  if (CH.shellDeviceKey) { const c = await chBuildDeviceCopyFor('shell', privB64, vaultB64); if (c) return c; }
  const w = await chBuildDeviceCopyFor('web', privB64, vaultB64);
  if (w) return w;
  return chBuildDeviceCopyFor('local', privB64, vaultB64);
}
async function chEnrollDeviceCopy() {
  if (!CH.priv || !CH.vaultKey) return false;
  let any = false;
  const put = async (kind) => {
    const copy = await chBuildDeviceCopyFor(kind, CH.priv, CH.vaultKey);
    if (!copy) return false;
    try { await cq('POST', '/chat/api/keys/device', copy); return true; } catch (e) { return false; }
  };
  if (CH.shellDeviceKey) any = (await put('shell')) || any;
  const webOk = await put('web');
  any = webOk || any;
  if (!webOk) any = (await put('local')) || any;
  return any;
}
async function chFetchDeviceCopy(deviceId) {
  try { return await cq('GET', '/chat/api/keys/device/' + encodeURIComponent(deviceId)); } catch (e) { return null; }
}
async function chTryDeviceUnlock() {
  const C = CHC();
  const gen0 = CH.gen; // 扫表 S3：设备副本在飞期间换账号，解出的旧钥匙不得落进新账号
  if (CH.priv && CH.vaultKey) return true;
  const adopt = (p, v) => { if (gen0 !== CH.gen) return false; if (!p || !v) return false; CH.priv = p; CH.vaultKey = v; CH.locked = false; return true; };
  try {
    if (CH.shellDeviceKey) {
      const c = await chFetchDeviceCopy(chDeviceIdFor('shell'));
      if (c && adopt(C.unwrapWithKey(c.wrappedPriv, CH.shellDeviceKey), C.unwrapWithKey(c.wrappedVault, CH.shellDeviceKey))) return true;
    }
  } catch (e) {}
  try {
    const key = await chWebDeviceKey(false);
    if (key) {
      const c = await chFetchDeviceCopy(chDeviceIdFor('web'));
      if (c) { const p = await chWebUnwrap(c.wrappedPriv, key); const v = await chWebUnwrap(c.wrappedVault, key); if (adopt(p, v)) return true; }
    }
  } catch (e) {}
  try {
    const k = chLocalDeviceKey(false);
    if (k) {
      const c = await chFetchDeviceCopy(chDeviceIdFor('local'));
      if (c && adopt(C.unwrapWithKey(c.wrappedPriv, k), C.unwrapWithKey(c.wrappedVault, k))) return true;
    }
  } catch (e) {}
  return false;
}

/* ---------- 登录状态托管副本与静默解锁（主序与独立页钉死一致） ---------- */
async function chFetchSessionCopy() {
  const gen0 = CH.gen; // 扫表 S1：与严-2 同款——取副本在飞期间换账号，旧账号私钥不得写进新账号
  try {
    const r = await cq('GET', '/chat/api/keys/session-copy');
    if (gen0 !== CH.gen) return false;
    if (r && r.priv && r.vault) { CH.priv = r.priv; CH.vaultKey = r.vault; CH.locked = false; CH.hasSessionCopy = true; return true; }
  } catch (e) { /* 无副本或网络问题：走下一顺位 */ }
  return false;
}
async function chUploadSessionCopy() {
  if (!CH.priv || !CH.vaultKey) return false;
  const gen0 = CH.gen; // 扫表 S2：上传在飞期间换账号，不得把旧账号的 hasSessionCopy 标到新账号头上
  try { await cq('POST', '/chat/api/keys/session-copy', { priv: CH.priv, vault: CH.vaultKey }); if (gen0 !== CH.gen) return false; CH.hasSessionCopy = true; return true; }
  catch (e) { return false; }
}
async function chCreateKeysSilently(password) {
  const gen0 = CH.gen; // 严-2：建钥期间登出/换账号，旧钥匙一律不得落进新账号（CH.gen 只在 chatResetAll 自增，变了即已复位）
  const C = CHC();
  const id = C.newIdentity();
  const vaultKey = C.newVaultKey();
  const device = await chBuildFirstDeviceCopy(id.privB64, vaultKey);
  if (gen0 !== CH.gen) return false; // 设备副本在飞期间已换账号：setup 请求根本不发，旧身份不上新账号的服务端
  const body = { pub: id.pubB64, sessionCopy: { priv: id.privB64, vault: vaultKey } };
  if (password) {
    body.wrappedPriv = C.wrapWithPassword(id.privB64, password);
    body.wrappedVault = C.wrapWithPassword(vaultKey, password);
  }
  if (device) body.device = device;
  await cq('POST', '/chat/api/keys/setup', body);
  if (gen0 !== CH.gen) return false; // setup 在飞期间已换账号：一个字节都不写进 CH
  CH.priv = id.privB64; CH.vaultKey = vaultKey; CH.hasSessionCopy = true; CH.locked = false;
  return true;
}
async function chFinishSilentUnlock() {
  const gen0 = CH.gen;
  CH.locked = false;
  chShowUnavail(false);
  try {
    const r = await cq('GET', '/chat/api/keys/me');
    if (gen0 !== CH.gen) return;         // 期间已登出/换账号：旧链就此终止（N-2）
    CH.deviceMeta = r.keys ? (r.keys.devices || []) : [];
    if (r.keys) CH.hasSessionCopy = !!r.keys.hasSessionCopy;
  } catch (e) { /* 设备清单元数据失败不影响本次解锁 */ }
  if (!CH.hasSessionCopy) chUploadSessionCopy().catch(() => {});
  /* 历史失败已在 chLoadHistory 内部可见化并给出重试入口，这里再兜一层，
     保证后续的轮询启动与会话恢复一定执行（C-05/C-07）。 */
  try { await chLoadHistory(); } catch (e) { /* 已在组件内提示 */ }
  if (gen0 !== CH.gen) return;           // 同上：旧账号链不得为新账号启轮询/开会话（N-2）
  chRefreshMeta().catch(() => {});
  chStartPolling();
  const w = CH.pendingWith || CH.currentWith;
  CH.pendingWith = '';
  if (w) chOpenConversation(w);
}
async function chAttemptSilentUnlock() {
  /* 第二批：单飞——并发调用共享同一在飞 Promise，防重复建身份密钥互相覆盖 */
  if (CH._unlockP) return CH._unlockP;
  const gen0 = CH.gen;
  CH._unlockP = chAttemptSilentUnlockInner().finally(() => { if (gen0 === CH.gen) CH._unlockP = null; });
  return CH._unlockP;
}
async function chAttemptSilentUnlockInner() {
  /* C-05：钥匙已在内存（离开再回聊天）时不得直接 return——必须走完 finish，
     重载历史、重启轮询、恢复会话；否则离开期间的新消息永不到达，
     首次历史加载失败后重进也永不重试。finish 可安全重入（chStartPolling
     有定时器在位守卫，监听注册不在此链上）。 */
  if (CH.priv && CH.vaultKey) { await chFinishSilentUnlock(); return true; }
  if (await chFetchSessionCopy()) { await chFinishSilentUnlock(); return true; }
  if (await chTryDeviceUnlock()) { await chFinishSilentUnlock(); return true; }
  try {
    const gen0 = CH.gen; // 扫表 S4：keys/me 在飞期间换账号，旧账号的设备清单不得写进新账号；建钥失败也不替新账号跑 finish
    const r = await cq('GET', '/chat/api/keys/me');
    if (gen0 !== CH.gen) return false;
    CH.deviceMeta = r.keys ? (r.keys.devices || []) : [];
    if (r.keys) CH.hasSessionCopy = !!r.keys.hasSessionCopy;
    if (!r.keys) { const created = await chCreateKeysSilently(''); if (!created || gen0 !== CH.gen) return false; await chFinishSilentUnlock(); return true; }
  } catch (e) { /* 建钥匙失败不冒充成功，落到不可用提示 */ }
  return false;
}

/* ---------- 历史（保险库） ---------- */
async function chPeerPub(user) {
  if (CH.pubCache[user]) return CH.pubCache[user];
  const gen0 = CH.gen;
  const r = await cq('GET', '/chat/api/keys/' + encodeURIComponent(user));
  /* 取钥期间发生登出/换账号时不得回写缓存：旧账号的公钥/派生钥一旦落进
     新账号缓存，该联系人后续全部消息都会用错钥封装（N-3）。 */
  if (gen0 === CH.gen) CH.pubCache[user] = r.pub;
  return r.pub;
}
async function chConvKey(withUser) {
  if (CH.convKeyCache[withUser]) return CH.convKeyCache[withUser];
  const gen0 = CH.gen;
  const pub = await chPeerPub(withUser);
  const k = CHC().conversationKey(CH.priv, pub);
  if (gen0 === CH.gen) CH.convKeyCache[withUser] = k;
  return k;
}
/* C-07：历史加载失败必须被捕获并对用户可见（错误条＋重试），且不得让
   finish/mount 链卡死。取数失败时不清空已有 history；成功时与本端已有
   条目按 id 合并（服务端版本优先）——chVaultAppend 存在「服务端未落账
   但本端已记」的条目，整体替换会把这类已投递消息弄丢且游标已过不再重投。
   错误条为 chMsgs 的同级元素：finish 后续的 chRenderMessages 只重绘
   chMsgs，放在消息区内的提示会被当场冲掉，同级错误条可存活。 */
function chShowHistoryError(msg, retryFn) {
  const box = chEl('chMsgs');
  if (!box || !box.parentElement) return;
  let bar = chEl('chHistErr');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'chHistErr';
    bar.className = 'note err';
    box.parentElement.insertBefore(bar, box);
  }
  bar.textContent = msg;
  if (retryFn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn sm';
    b.textContent = '重新加载聊天记录';
    b.onclick = () => { chHideHistoryError(); retryFn(); };
    bar.appendChild(document.createTextNode(' '));
    bar.appendChild(b);
  }
}
function chHideHistoryError() {
  const b = chEl('chHistErr');
  if (b) b.remove();
}
async function chLoadHistory() {
  const gen0 = CH.gen;
  let r;
  try {
    /* S-051：保险库分页拉取（每页 100 条，cursor 循环直至 hasMore=false）；
     * 不传 limit 的全量拉取在记录多时会超限，分页后 traces 取首页即可
     * （服务端每页都附同一份 traces）。 */
    const entries = [];
    let traces = null;
    let cursor = '';
    let guard = 0;
    while (guard++ < 50) {
      const pr = await cq('GET', '/chat/api/vault?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
      if (gen0 !== CH.gen) return false;
      (pr.entries || []).forEach(e => entries.push(e));
      if (traces === null) traces = pr.traces || {};
      if (!pr.hasMore || !pr.nextCursor) break;
      cursor = pr.nextCursor;
    }
    r = { entries, traces: traces || {} };
  } catch (e) {
    if (gen0 !== CH.gen) return false;   // 已登出/换账号：旧账号的失败不落新账号界面（N-2）
    CH.historyLoaded = false;
    chShowHistoryError('聊天记录加载失败：' + (e && e.message ? e.message : '请稍后再试。'), () => {
      chLoadHistory().then(ok => { if (ok) { chRenderMessages(); chMarkRead(); } }).catch(() => {});
    });
    return false;
  }
  if (gen0 !== CH.gen) return false;     // 迟到响应不得回写新账号的 traces/history/UI（N-2）
  const C = CHC();
  const next = {};
  /* traces 与 history 同口径合并（B-3）：服务端版本优先，本端刚产生、
     服务端尚未落账的撤回留证按 msgId 补入，不得被整体替换清掉。 */
  const mergedTraces = r.traces || {};
  Object.keys(CH.traces).forEach(cv => {
    const remote = mergedTraces[cv] || (mergedTraces[cv] = []);
    const seen = new Set(remote.map(t => t.msgId));
    (CH.traces[cv] || []).forEach(t => { if (!seen.has(t.msgId)) remote.push(t); });
  });
  CH.traces = mergedTraces;
  (r.entries || []).forEach(e => {
    if (CH.removedIds.has(e.msgId)) return;   // 本端已知已撤回/已删，不复活
    let text = null;
    try { text = C.openVault(CH.vaultKey, e.nonce, e.cipher); } catch (err) { text = null; }
    if (text !== null) next[e.msgId] = { id: e.msgId, with: e.with, dir: e.dir, at: e.at, text,
      seq: e.seq || CH.history[e.msgId]?.seq };
  });
  /* 合并而非整体替换：本端已写出但服务端 vault 尚未落账的条目不能在重载
     时丢掉（其事件序号可能已被轮询越过，不会再作为事件回来）。 */
  Object.keys(CH.history).forEach(id => { if (!next[id] && !CH.removedIds.has(id)) next[id] = CH.history[id]; });
  CH.history = next;
  CH.historyLoaded = true;
  chHideHistoryError();
  return true;
}
async function chVaultAppend(msgId, withUser, dir, at, text, seq) {
  if (CH.removedIds.has(msgId)) return;   // 纵深防御：已撤回/已删条目在任何入口都不写回保险库（CF-1 R-5）
  const gen0 = CH.gen;
  const sealed = CHC().sealVault(CH.vaultKey, text);
  let saved = false;
  try { saved = (await cq('POST', '/chat/api/vault', { msgId, with: withUser, dir, at, nonce: sealed.nonce, cipher: sealed.cipher })).ok === true; }
  catch (e) { /* 仍保留本机显示，告知发送方记录尚未同步 */ }
  /* await 之后必须复核（B-1 TOCTOU）：在飞期间该条可能已被撤回/删除
     （removedIds 已登记），或发生登出/换账号（gen 已变）——两种情形都不得
     再写回本地 history（调用方随后还会据此把消息插回 DOM）。 */
  if (gen0 !== CH.gen || CH.removedIds.has(msgId)) return;
  CH.history[msgId] = { id: msgId, with: withUser, dir, at, text, seq };
  return saved;
}
let chMetaSeq = 0;
async function chRefreshMeta() {
  const mySeq = ++chMetaSeq;
  const gen0 = CH.gen, view = CHV;
  const stale = () => gen0 !== CH.gen || view !== CHV || mySeq !== chMetaSeq;
  let note = '';
  try {
    const c = await cq('GET', '/chat/api/conversations');
    if (stale()) return;
    if (!c || c.ok !== true || !Array.isArray(c.conversations)) throw Error('缺少会话信息');
    const meta = Object.create(null);
    c.conversations.forEach(cv => {
      if (!cv || !cv.with) return;
      const prior = CH.convMeta[cv.with];
      // /read 已确认的单调位置不能被较早启动的列表回包回滚。
      if (prior && Number.isSafeInteger(cv.myRead) && prior.myRead > cv.myRead) { meta[cv.with] = prior; return; }
      meta[cv.with] = { lastAt: cv.lastAt, lastIncomingSeq: cv.lastIncomingSeq,
        unreadCount: cv.unreadCount, myRead: cv.myRead, peerRead: Math.max(prior?.peerRead || 0,
          Number.isSafeInteger(cv.peerRead) && cv.peerRead > 0 ? cv.peerRead : 0) };
    });
    CH.convMeta = meta;
    CH.metaRetryAt = 0;
    if (Object.values(meta).some(m => !Number.isSafeInteger(m.unreadCount) || m.unreadCount < 0))
      note = '部分会话的未读数暂不可用。';
    chUpdateDelivery();
    chQueueRead();
  } catch (e) {
    if (stale()) return;
    CH.metaRetryAt = Date.now() + 15000;
    note = '未读状态暂未同步，稍后自动重试。';
  }
  if (stale()) return;
  const status = chEl('chMetaStatus');
  if (status && status.textContent !== note) status.textContent = note;
  if (CHV && CHV.hooks && CHV.hooks.refreshList) CHV.hooks.refreshList();
}

/* ---------- 会话界面 ---------- */
function chShowUnavail(show) {
  const u = chEl('chUnavail'), m = chEl('chMsgs'), c = chEl('chComp');
  if (u) u.hidden = !show;
  if (m) m.style.display = show ? 'none' : '';
  if (c) c.style.display = show ? 'none' : '';
}
function chConvKeyOf(withUser) { return JSON.stringify([S.user || '', withUser].sort()); }
function chTracesFor(withUser) { return CH.traces[chConvKeyOf(withUser)] || []; }
function chAddTrace(conv, t) {
  const list = CH.traces[conv] = CH.traces[conv] || [];
  if (!list.some(x => x.msgId === t.msgId)) list.push(t);
}
function chAppendTraceDom(t) {
  const key = 'trace:' + t.msgId;
  if (CH.rendered.has(key)) return;
  CH.rendered.add(key);
  const div = document.createElement('div');
  div.className = 'cht-sys';
  div.id = 'cht-trace-' + t.msgId;
  div.textContent = t.by === (S.user || '') ? '您撤回了一条消息' : '对方撤回了一条消息';
  chEl('chMsgs').appendChild(div);
}
// 发送回执只证明服务端接收；对方阅读必须有该会话的已读位。状态不落盘。
function chUpdateDelivery() {
  const w = CH.currentWith;
  const pending = CH.delivery.get(w);
  const read = CH.convMeta[w]?.peerRead;
  const seen = n => Number.isSafeInteger(n) && n > 0 && Number.isSafeInteger(read) && read >= n;
  const label = chEl('chRead'), button = chEl('chSend');
  if (label) {
    const states = { sending: '发送中…', failed: '未发出，可重试', uncertain: '未确认，请核对记录',
      sent: seen(pending?.seq) ? '对方已读' : '已发送', unsaved: '已发送，记录未同步' };
    const text = states[pending?.phase] || '';
    if (label.textContent !== text) label.textContent = text;
  }
  if (button) {
    const busy = CH.sending.has(w);
    button.setAttribute('aria-busy', String(busy));
    const text = pending?.phase === 'sending' ? '发送中' : '发送';
    if (button.textContent !== text) button.textContent = text;
  }
  const box = chEl('chMsgs');
  if (box) box.querySelectorAll('[data-chat-seq]').forEach(el => {
    const text = seen(Number(el.dataset.chatSeq)) ? '对方已读' : '已发送';
    if (el.textContent !== text) el.textContent = text;
  });
}
function chAppendMessageDom(m) {
  if (CH.rendered.has(m.id)) return;
  CH.rendered.add(m.id);
  const box = chEl('chMsgs'); if (!box) return;
  const div = document.createElement('div');
  div.className = 'cht-msg ' + (m.dir === 'out' ? 'me' : 'peer');
  div.id = 'cht-msg-' + m.id;
  const act = m.dir === 'out' ? '<span class="cht-recall" data-recall="' + esc(m.id) + '">撤回</span>' : '';
  const peerRead = CH.convMeta[m.with]?.peerRead;
  const receipt = m.dir === 'out' && Number.isSafeInteger(m.seq) && m.seq > 0
    ? '<span data-chat-seq="' + m.seq + '">' + (Number.isSafeInteger(peerRead) && peerRead >= m.seq ? '对方已读' : '已发送') + '</span>' : '';
  div.innerHTML = '<div class="cht-bub">' + esc(m.text) + '</div><div class="cht-meta"><span>' + chFmt(m.at) + '</span>' + receipt + act + '</div>';
  const actEl = div.querySelector('[data-recall]');
  if (actEl) actEl.onclick = () => chRecallMessage(m.id);
  /* S-050：追加前记是否贴底，仅贴底时滚底；上翻看历史不抢滚动。 */
  const atBottom = chIsAtBottom(box);
  box.appendChild(div);
  if (atBottom) box.scrollTop = box.scrollHeight;
}
/* S-050：贴底判定（24px 容差，抵渲染取整与字体差异）。 */
function chIsAtBottom(box) {
  if (!box) return true;
  return box.scrollHeight - box.scrollTop - box.clientHeight <= 24;
}
function chRenderMessages() {
  const box = chEl('chMsgs'); if (!box) return;
  /* S-050：重绘前记是否贴底，仅贴底时重绘后滚底（打开会话时框为空即贴底，照常见底）。 */
  const atBottom = chIsAtBottom(box);
  box.innerHTML = '';
  CH.rendered = new Set();
  const msgs = Object.values(CH.history).filter(m => m.with === CH.currentWith).map(m => ({ at: m.at, msg: m }));
  const trs = chTracesFor(CH.currentWith).map(t => ({ at: t.msgAt != null ? t.msgAt : t.at, trace: t }));
  msgs.concat(trs).sort((a, b) => a.at - b.at).forEach(item => {
    if (item.msg) chAppendMessageDom(item.msg); else chAppendTraceDom(item.trace);
  });
  if (atBottom) box.scrollTop = box.scrollHeight;
}
function chShowThreadPane() {
  if (CHV && CHV.hooks && CHV.hooks.showThread) CHV.hooks.showThread();
}
function chSaveDraft(peer, text, user) {
  user = user || S.user;
  if (!peer || peer === 'qf-support' || !user) return;
  const key = qfAccountStorageKey('chat:' + peer, user);
  try {
    const stamp = { user, text, updatedAt: Date.now(), tabId: QFLocal.tabId };
    const p = text ? QFLocal.save('drafts', key, stamp) : QFLocal.del('drafts', key);
    if (p && p.catch) p.catch(() => {});
    if (text) QFLocal.broadcast('draft:chat:' + peer, stamp);
  } catch (e) {}
}
// 读取只短暂锁定当前输入框。慢库超时后允许编辑，但保留票据：空框仍不能删掉旧草稿。
function chEndDraftRead(input, keepTicket = false) {
  const ticket = input?._qfDraftRead;
  if (!ticket) return;
  clearTimeout(ticket.timer);
  input.readOnly = false;
  input.removeAttribute('aria-busy');
  input.placeholder = ticket.placeholder;
  if (!keepTicket) input._qfDraftRead = null;
}
// 读取上一份草稿期间，尚未输入的空框不代表用户删掉了草稿。
function chFlushDraft(peer, input) {
  clearTimeout(input._qfDraftTimer);
  if (!input._qfDraftRead || input.value) chSaveDraft(peer, input.value);
  chEndDraftRead(input);
}
function chShowUnconfirmed() {
  const box = chEl('chUnconfirmed'), input = chEl('chInput');
  if (!box || !input) return;
  const raw = CH.unconfirmed.get(CH.currentWith);
  box.hidden = !raw || input.value === raw || input.readOnly;
  box.open = false;
  box.querySelector('textarea').value = box.hidden ? '' : raw;
}
function chOpenConversation(withUser) {
  if (!withUser) return;
  if (CH.locked) {
    CH.pendingWith = withUser;
    chShowThreadPane();  // C-12：锁定态先切对话面，解锁完成/失败提示都落在对话面
    chAttemptSilentUnlock().then(ok => {
      if (!ok && CH.locked && CH.pendingWith === withUser) chShowUnavail(true);
    }).catch(() => { if (CH.locked) chShowUnavail(true); });
    return;
  }
  const previous = CH.currentWith;
  const changed = previous !== withUser;
  CH.currentWith = withUser;
  chShowThreadPane();    // C-12：一切打开会话的路径（含程序化打开）都切对话面
  const isSupport = withUser === 'qf-support';
  const title = chEl('chWith'); if (title) title.textContent = isSupport ? '官方客服' : withUser;
  const cav = chEl('chAvatar');
  if (cav) {
    if (isSupport) { cav.className = 'cht-av sys'; cav.textContent = '客'; }
    else { cav.className = 'cht-av av' + chAvatarIdx(withUser); cav.textContent = withUser.slice(0, 1); }
  }
  const sub = chEl('chSub'); if (sub) sub.textContent = isSupport ? '已迁移至智能客服，本会话只读查看' : '内容经加密传输与保存';
  const banner = chEl('chBanner'); if (banner) banner.hidden = !isSupport;
  const input = chEl('chInput'), send = chEl('chSend');
  if (input) {
    if (changed) { chFlushDraft(previous, input); input.value = ''; }
    input.disabled = isSupport; input.placeholder = isSupport ? '本会话保留只读，请从智能客服咨询' : '输入消息…';
  }
  if (send) send.disabled = isSupport;
  // W-10：打开会话即恢复本地草稿（断网/刷新不丢）；已有输入内容时不覆盖。
  if (input && !isSupport && !input.value && !input._qfDraftRead) {
    const gen0 = CH.gen, owner = S.user, ticket = { placeholder: input.placeholder };
    const current = () => gen0 === CH.gen && S.user === owner && CH.currentWith === withUser &&
      input._qfDraftRead === ticket && input.isConnected && chEl('chInput') === input;
    input._qfDraftRead = ticket;
    input.readOnly = true;
    input.setAttribute('aria-busy', 'true');
    input.placeholder = '正在恢复草稿…';
    ticket.timer = setTimeout(() => {
      if (!current()) return;
      chEndDraftRead(input, true);
      chShowUnconfirmed();
    }, 300);
    const restore = d => {
      if (!current()) return;
      chEndDraftRead(input);
      if (d?.text && !input.value && d.text !== ticket.confirmed) {
        input.value = d.text;
        if (ticket.selectAll && document.activeElement === input) input.select();
      }
      chShowUnconfirmed();
    };
    try { QFLocal.load('drafts', qfAccountStorageKey('chat:' + withUser, owner)).then(restore, () => restore(null)); }
    catch (e) { restore(null); }
  }
  chShowUnconfirmed();
  chShowUnavail(false);
  chRenderMessages();
  chUpdateDelivery();
  chQueueRead();
  if (CHV && CHV.hooks && CHV.hooks.markActive) CHV.hooks.markActive(withUser);
}
/* C-16：账号态复位总入口——登出（含会话失效被踢 forceGate）时由 BASE 调用。
   清理边界：
   · 清（账号态，与登录身份绑定）：priv/vaultKey（私钥与保险库钥匙）、
     pubCache/convKeyCache（他人公钥与派生会话钥）、history/traces/rendered
     （已解历史与撤回记录）、convMeta/delivery/reading、currentWith/
     pendingWith/lastEventSeq、deviceMeta/hasSessionCopy（本账号的设备清单
     与副本标记）、shellDeviceKey（壳侧本次会话下发的设备钥匙材料）；
     chatTok 与在飞换票由 qfChatTokenReset 一并作废（BASE 补丁）。
   · 留（设备态）：本机设备 id（localStorage）与 IndexedDB 中的设备包裹
     副本、chDeviceIdFor 的钥匙材料——属「这台设备」的信任，不含账号身份
     信息；服务端按账号隔离存放，下一位登录者仍走自己的服务端数据，
     保留不构成跨账号泄漏，删之反而每次换账号都要重建设备副本。
   · CH.gen 自增：在飞的 poll/发送/换票迟到回调据此丢弃结果。 */
function chatResetAll() {
  chEndDraftRead(chEl('chInput'));
  CH.gen++;
  CH.delivery.clear(); CH.reading = new Set(); CH.metaRetryAt = 0;
  chStopReadWatch();
  chStopPolling();
  chHideHistoryError();
  CH.priv = ''; CH.vaultKey = '';
  CH.pubCache = {}; CH.convKeyCache = {};
  CH.currentWith = ''; CH.lastEventSeq = 0; CH.pollBusy = false; CH.unconfirmed.clear();   // 存疑-1：旧轮在飞标志不得带进新账号
  CH.rendered = new Set(); CH.removedIds = new Set();
  CH.history = {}; CH.traces = {};
  CH.locked = true; CH.pendingWith = '';
  CH.shellDeviceKey = '';
  CH.deviceMeta = []; CH.hasSessionCopy = false; CH.convMeta = {};
  CH.pendingEvents = [];
  CH.historyLoaded = false;
  CH.drafts = {}; CH.sending = new Set(); CH._unlockP = null; CH._recallBusy = new Set(); CH._deleteBusy = false;
  CHV = null;
  if (typeof S !== 'undefined' && S) S._chatStop = null;
  if (typeof qfChatTokenReset === 'function') qfChatTokenReset();
}
function chLeaveConversation() {
  const draftInput = chEl('chInput'); // WEB244 8222058：UX-46 离开会话即存草稿并清空，防串到下一会话
  if (CH.currentWith && draftInput) chFlushDraft(CH.currentWith, draftInput);
  CH.currentWith = '';
  chShowUnconfirmed();
  chUpdateDelivery();
  const title = chEl('chWith'); if (title) title.textContent = '选择左侧联系人开始聊天';
  const box = chEl('chMsgs');
  if (box) box.innerHTML = '<div class="statebox"><b>尚未选择会话</b><p>从左侧列表选择联系人即可查看对话。</p></div>';
  const input = chEl('chInput'); if (input) { input.value = ''; input.disabled = true; input.placeholder = '输入消息…'; }
  const send = chEl('chSend'); if (send) send.disabled = true;
  if (CHV && CHV.hooks && CHV.hooks.markActive) CHV.hooks.markActive('');
}
function chClearConfirmedDraft(target, raw, action) {
  const gen0 = CH.gen, owner = S.user;
  const valid = () => gen0 === CH.gen && owner === S.user;
  const activeInput = () => valid() && CH.currentWith === target ? chEl('chInput') : null;
  if (CH.unconfirmed.get(target) === raw) CH.unconfirmed.delete(target);
  // 只清本次原文；在飞期间的新稿（含首尾空格更改）和别的会话完全独立。
  const current = activeInput();
  if (current && current.value === raw) {
    clearTimeout(current._qfDraftTimer);
    chEndDraftRead(current);
    current.value = '';
    chSaveDraft(target, '', owner);
  } else if (!current || current._qfDraftRead) {
    if (current?._qfDraftRead) current._qfDraftRead.confirmed = raw;
    const draftKey = qfAccountStorageKey('chat:' + target, owner);
    // 另一会话的本机草稿读取可能较慢，不让它阻断已确认消息存入保险库。
    Promise.resolve().then(() => QFLocal.load('drafts', draftKey)).then(draft => {
      if (!valid() || CH.delivery.get(target) !== action) return;
      const now = activeInput();
      if (draft && draft.text === raw && (!now || now._qfDraftRead || now.value === raw)) {
        if (now) { chEndDraftRead(now); if (now.value === raw) now.value = ''; }
        chSaveDraft(target, '', owner);
      }
    }).catch(() => {});
  }
  chShowUnconfirmed();
}
// HTTP 回执丢失时，只用已解密的本人原消息对账。轮询先于 HTTP 失败时只记凭据，不再次投递。
function chAcceptEcho(m, seq, saved) {
  const action = CH.delivery.get(m.to);
  if (!action || !['sending', 'uncertain'].includes(action.phase) || m.from !== S.user ||
      !action.clientMessageId || m.clientMessageId !== action.clientMessageId || m.edited !== false ||
      typeof m.id !== 'string' || !m.id.trim() || !Number.isSafeInteger(m.at) || m.at <= 0 ||
      !Number.isSafeInteger(seq) || seq <= 0 || m.seq !== seq || typeof saved !== 'boolean') return;
  action.echo = { id: m.id, at: m.at, seq, saved };
  chFinishEcho(m.to, action);
}
function chFinishEcho(target, action) {
  if (!action.echo || action.phase !== 'uncertain' || CH.delivery.get(target) !== action) return false;
  const { id, at, seq, saved } = action.echo;
  const entry = CH.history[id], raw = CH.unconfirmed.get(target);
  if (!entry || entry.id !== id || entry.with !== target || entry.dir !== 'out' || entry.at !== at ||
      entry.seq !== seq || !raw || entry.text !== raw.trim()) return false;
  Object.assign(action, { id, seq, phase: saved ? 'sent' : 'unsaved' });
  chClearConfirmedDraft(target, raw, action);
  if (CH.currentWith === target) chUpdateDelivery();
  return true;
}
async function chSendMessage() {
  /* C-06：进入时刻锁定目标会话快照——会话钥、收件方、本地记录与保险库
     归属全程以快照为准，await 之后绝不重读 CH.currentWith（用户在发送
     在飞期间切换会话时，旧写法会把按 A 会话钥封装的密文发给 B）。 */
  const target = CH.currentWith;
  if (!target || target === 'qf-support') return;
  const input = chEl('chInput'); if (!input || input.readOnly) return;
  const raw = input.value, text = raw.trim();
  if (!text || CH.sending.has(target)) return;
  const gen0 = CH.gen, owner = S.user, pending = CH.sending;
  const valid = () => gen0 === CH.gen && owner === S.user;
  const activeInput = () => valid() && CH.currentWith === target ? chEl('chInput') : null;
  // 同一会话、同一条未确认原稿手动重试沿用服务端 S-086 去重键；编辑稿是新消息。
  const previous = CH.delivery.get(target);
  const action = { phase: 'sending', clientMessageId: previous?.phase === 'uncertain' &&
    CH.unconfirmed.get(target) === raw ? previous.clientMessageId : undefined };
  CH.delivery.set(target, action);
  pending.add(target);
  chUpdateDelivery();
  clearTimeout(input._qfDraftTimer);
  chEndDraftRead(input);
  // F-04：在任何 await 之前为原账号及会话保稿。迟到失败绝不拿当前共享输入框回写原会话。
  chSaveDraft(target, raw, owner);
  let submitted = false, confirmed = false;
  try {
    const key = await chConvKey(target);
    if (!valid()) return;   // 取钥期间已登出/换账号：不得用旧账号钥替新会话投递（N-3）
    const sealed = CHC().sealMessage(key, text);
    const clientMessageId = action.clientMessageId || qfNewClientMessageId();
    action.clientMessageId = clientMessageId;
    submitted = true;
    const r = await cq('POST', '/chat/api/send', { to: target, nonce: sealed.nonce, cipher: sealed.cipher, clientMessageId });
    if (!valid()) return;
    if (!r || r.ok !== true || typeof r.id !== 'string' || !r.id.trim() ||
        !Number.isSafeInteger(r.seq) || r.seq <= 0 || !Number.isSafeInteger(r.at) || r.at <= 0 ||
        (r.clientMessageId !== undefined && r.clientMessageId !== clientMessageId)) {
      throw new Error('未收到有效发送回执。');
    }
    confirmed = true;
    Object.assign(action, { phase: 'sent', id: r.id, seq: r.seq });
    chUpdateDelivery();
    const m = { id: r.id, with: target, dir: 'out', at: r.at, text, clientMessageId, seq: r.seq };
    chClearConfirmedDraft(target, raw, action);
    // 服务端已确认，原稿先结清；保险库或本地渲染失败不能让已发文本再次可投递。
    const saved = await chVaultAppend(r.id, target, 'out', r.at, text, r.seq);
    if (!valid()) return;
    if (CH.removedIds.has(r.id)) { CH.delivery.delete(target); return; }
    if (saved === false) action.phase = 'unsaved';
    // 发送回执不推进全局轮询游标，也不替本端确认入站已读。
    if (CH.currentWith === target) chAppendMessageDom(m);
    chRefreshMeta().catch(() => {});
  } catch (e) {
    if (!valid()) return;
    if (confirmed) { action.phase = 'unsaved'; toast('消息已发送，本地记录未能更新，请刷新会话。', 'warn'); return; }
    action.phase = (submitted && !e.rejected) || (previous?.phase === 'uncertain' &&
      previous.clientMessageId === action.clientMessageId) ? 'uncertain' : 'failed';
    const current = activeInput();
    // 用户继续编辑时，不覆盖新输入。原稿只在本页当前账号的对应会话内可查看。
    CH.unconfirmed.set(target, raw);
    if (chFinishEcho(target, action)) return;
    chShowUnconfirmed();
    if (current && current.value === raw) {
      toast((e.message || '发送失败') + (action.phase === 'uncertain'
        ? ' 原文已保留，请先核对会话记录再重发。'
        : ' 内容已保留在输入框，可直接重发。'), 'err');
      current.focus();
    } else {
      toast('消息发送未确认，请在原会话核对记录和草稿。', 'err');
    }
  } finally {
    pending.delete(target);
    if (valid() && CH.currentWith === target) chUpdateDelivery();
  }
}
async function chRecallMessage(msgId) {
  /* 高-5：照抄邻居 chDeleteConversation——gen0 必须在打开确认框之前捕获，
     确认框等待期间若发生登出/换账号，回调里再取到的已是新账号代次，守卫
     形同虚设；回调开头与请求返回后各验一次，不符直接 return。 */
  const gen0 = CH.gen;
  confirmModal('撤回消息', '撤回后，您和对方都将看不到这条消息，只会留下一条撤回提示。软件之外的副本（如截图）无法撤回。确定撤回吗？', '撤回', async () => {
    if (gen0 !== CH.gen) return;
    if (CH._recallBusy.has(msgId)) return;
    CH._recallBusy.add(msgId);
    try {
      const r = await cq('POST', '/chat/api/recall', { msgId });
      if (gen0 !== CH.gen) return; // 撤回在飞期间已换账号：不得改新账号的界面与撤回留证
      const m = CH.history[msgId];
      chRemoveMessageEverywhere(msgId);
      if (m) chAddTrace(chConvKeyOf(m.with), { msgId, by: S.user || '', at: r.at, msgAt: r.msgAt });
      if (CH.currentWith && (!m || m.with === CH.currentWith)) chRenderMessages();
      chRefreshMeta().catch(() => {});
    } catch (e) { toast(e.message, 'err'); }
    finally { CH._recallBusy.delete(msgId); }
  });
}
async function chDeleteConversation() {
  if (!CH.currentWith) return;
  const w = CH.currentWith;
  /* gen0 必须在打开确认框之前捕获（新-1）：确认框等待期间若发生登出/
     换账号，回调里再取到的已是新账号代次，守卫形同虚设——届时请求根本
     不许发，更不许删新账号的同名会话。 */
  const gen0 = CH.gen;
  confirmModal('删除整个对话', '确定删除与 ' + w + ' 的整个对话吗？删除后双方都将看不到。软件之外的副本（如截图）无法删除。', '删除', async () => {
    if (gen0 !== CH.gen) return;
    if (CH._deleteBusy) return;
    CH._deleteBusy = true;
    try {
      const r = await cq('POST', '/chat/api/delete-conversation', { with: w });
      if (gen0 !== CH.gen) return;   // 删除在飞期间已换账号：不得误删新账号同名会话数据（B-2）
      /* 逐个走 chRemoveMessageEverywhere：同时登记 removedIds，防该会话
         迟到的 msg 事件把已删条目写回保险库（CF-1 R-2）。 */
      Object.values(CH.history).filter(m => m.with === w).forEach(m => chRemoveMessageEverywhere(m.id));
      delete CH.traces[chConvKeyOf(w)];
      chRenderMessages();
      chRefreshMeta().catch(() => {});
      toast('已删除，共清除 ' + r.count + ' 条。', 'ok');
    } catch (e) { toast(e.message, 'err'); }
    finally { CH._deleteBusy = false; }
  });
}
function chRemoveMessageEverywhere(msgId) {
  CH.removedIds.add(msgId);
  const w = CH.history[msgId]?.with;
  if (w && CH.delivery.get(w)?.id === msgId) { CH.delivery.delete(w); chUpdateDelivery(); }
  delete CH.history[msgId];
  const elx = chEl('cht-msg-' + msgId); if (elx) elx.remove();
  CH.rendered.delete(msgId);
}
// 仅在当前已解锁、历史准备好、前台可见且贴底时确认。lastSeq 与全局游标都不是阅读证据。
function chStopReadWatch() {
  CH.readWatch?.abort();
  CH.readWatch = null;
}
function chQueueRead() {
  const view = CHV;
  if (!view || !CH.currentWith || view.readQueued) return;
  view.readQueued = true;
  requestAnimationFrame(() => {
    view.readQueued = false;
    if (CHV === view) chMarkRead().catch(() => {});
  });
}
async function chMarkRead() {
  const w = CH.currentWith, meta = CH.convMeta[w], box = chEl('chMsgs');
  if (CH.locked || !CH.historyLoaded) return;
  if (!w || S.auth !== 'in' || S.route.name !== 'chat' || !box?.isConnected || !box.clientHeight ||
      document.visibilityState !== 'visible' || !document.hasFocus() || !chIsAtBottom(box) ||
      CH.reading.has(w) || !Number.isSafeInteger(meta?.unreadCount) || meta.unreadCount <= 0 ||
      !Number.isSafeInteger(meta.myRead) || meta.myRead < 0 || !Number.isSafeInteger(meta.lastIncomingSeq)) return;
  // 缺页、解密失败、待重放事件或会话元数据滞后都不能越过未显示的消息。
  const messages = Object.values(CH.history).filter(m => m.with === w && m.dir === 'in' &&
    Number.isSafeInteger(m.seq) && m.seq > meta.myRead && CH.rendered.has(m.id));
  const anchor = messages.find(m => m.seq === meta.lastIncomingSeq);
  if (!anchor || messages.length !== meta.unreadCount) return;
  const bubble = document.getElementById('cht-msg-' + anchor.id)?.firstElementChild;
  if (!bubble || !box.contains(bubble)) return;
  const r = bubble.getBoundingClientRect(), pane = box.getBoundingClientRect();
  const top = Math.max(0, r.top, pane.top), bottom = Math.min(innerHeight, r.bottom, pane.bottom);
  if (bottom <= top || !bubble.contains(document.elementFromPoint((r.left + r.right) / 2, (top + bottom) / 2))) return;
  const gen = CH.gen, busy = CH.reading;
  busy.add(w);
  try {
    const ack = await cq('POST', '/chat/api/read', { with: w, seq: anchor.seq, msgId: anchor.id });
    if (gen !== CH.gen || ack.ok !== true || ack.with !== w ||
        !Number.isSafeInteger(ack.readSeq) || ack.readSeq < anchor.seq) return;
    if (CH.convMeta[w] === meta) {
      meta.myRead = ack.readSeq; meta.unreadCount = 0;
      CHV?.hooks?.refreshList?.();
    } else chRefreshMeta().catch(() => {});
  } catch (e) { /* 不清未读，下一次可见或轮询重新确认 */ }
  finally { busy.delete(w); }
}

/* ---------- 同步轮询（新消息＋墓碑＋已读） ---------- */
function chStartPolling() {
  if (CH.pollTimer) return;
  CH.pollTimer = setInterval(chPollOnce, 3000);
  chPollOnce();
}
function chStopPolling() {
  if (CH.pollTimer) { clearInterval(CH.pollTimer); CH.pollTimer = null; }
}
async function chPollOnce() {
  /* 在飞互斥（Q-4/B-1 竞态面）：setInterval 不等上一轮结束，慢请求下两轮
     重叠会同批事件双处理、并使「撤回处理与在飞写库交错」成为可能。
     忙时跳过本轮（3 秒后下一轮补上），事件序号不推进、无丢失。 */
  if (CH.pollBusy) return;
  const gen0 = CH.gen;
  CH.pollBusy = true;
  try { await chPollRound(); } catch (e) { /* 单轮异常吞掉，不外溢为未处理拒绝（存疑-2） */ }
  /* 复位必须认代次（新-4）：旧账号一轮的 finally 若无条件清位，会击穿
     新账号正在使用的互斥（chatResetAll 已先行清位让新账号首轮能启动，
     此处旧轮不得再碰）。 */
  finally { if (gen0 === CH.gen) CH.pollBusy = false; }
}
/* S-048/S-053：gap 补齐——按 seq 从 /chat/api/catchup 拉回错过的消息密文，
 * 解密后写入保险库与历史（与 chHandleEvent 同路：已撤回/已删的不复活），
 * 已删 id 直接清历史；最多 10 页，失败时保留游标，下轮从已完成的页继续。 */
async function chCatchUp() {
  let since = CH.lastEventSeq;
  let guard = 0;
  const gen0 = CH.gen;
  while (guard++ < 10) {
    let r;
    try { r = await cq('GET', '/chat/api/catchup?since=' + since + '&limit=100'); } catch (e) { return false; }
    if (gen0 !== CH.gen || !r || !r.ok || !Array.isArray(r.messages)) return false;
    (r.deletedIds || []).forEach(id => chRemoveMessageEverywhere(id));
    for (const m of (r.messages || [])) {
      if (!m || !m.id || CH.removedIds.has(m.id)) continue;
      if (CH.history[m.id]) { CH.history[m.id].seq = m.seq; continue; }
      const other = m.from === (S.user || '') ? m.to : m.from;
      try {
        const key = await chConvKey(other);
        if (gen0 !== CH.gen) return false;
        const text = CHC().openMessage(key, m.nonce, m.cipher);
        if (text === null) return false;
        const dir = m.from === (S.user || '') ? 'out' : 'in';
        const saved = await chVaultAppend(m.id, other, dir, m.at, text, m.seq);
        if (dir === 'out') chAcceptEcho(m, m.seq, saved);
        if (gen0 !== CH.gen) return false;
        if (CH.removedIds.has(m.id) || !CH.history[m.id]) continue;
        if (CH.currentWith === other) chAppendMessageDom(CH.history[m.id]);
      } catch (e) { return false; }
    }
    if (!r.hasMore) return true;
    if (!Number.isSafeInteger(r.nextSince) || r.nextSince <= since) return false;
    since = r.nextSince;
    CH.lastEventSeq = Math.max(CH.lastEventSeq, since);
  }
  return false;
}
async function chPollRound() {
  if (!CHV) return;
  const gen0 = CH.gen;
  let r;
  try { r = await cq('GET', '/chat/api/poll?since=' + CH.lastEventSeq); } catch (e) { return; }
  if (gen0 !== CH.gen || !CHV) return;            // 期间登出/换账号：整批丢弃
  let sawNew = false;
  /* S-048/S-053：gap=true 说明本轮事件不完整（长离线期间 inbox 已剪枝）——
     先走 catchup 按 seq 补回错过的消息密文，再把游标推到 maxSeq，
     不得静默跳号；补齐失败时本轮不推进游标，下轮再试。
     决策走 qf-runtime 的 qfChatSyncPlanPage（S-087 纯逻辑核）。 */
  const plan0 = qfChatSyncPlanPage(r, CH.lastEventSeq);
  if (plan0.needCatchup) {
    try { if (!await chCatchUp()) return; } catch (e) { return; }
    if (gen0 !== CH.gen || !CHV) return;
    if (plan0.catchupMaxSeq > CH.lastEventSeq) CH.lastEventSeq = plan0.catchupMaxSeq;
    sawNew = true;
  }
  /* S-048/S-053：hasMore 时翻页取完本轮事件（每页上限由服务端定），再统一处理。 */
  const fresh = plan0.events.slice();
  let pageGuard = 0;
  let plan = plan0;
  while (plan.hasMore && pageGuard++ < 10) {
    if (gen0 !== CH.gen || !CHV) return;
    const since = plan.nextSince;
    try { r = await cq('GET', '/chat/api/poll?since=' + since); } catch (e) { break; }
    if (gen0 !== CH.gen || !CHV) return;
    plan = qfChatSyncPlanPage(r, CH.lastEventSeq);
    if (plan.needCatchup) {
      try { if (!await chCatchUp()) return; } catch (e) { return; }
      if (gen0 !== CH.gen || !CHV) return;
      CH.lastEventSeq = Math.max(CH.lastEventSeq, plan.catchupMaxSeq);
      sawNew = true;
    }
    fresh.push(...plan.events);
    if (plan.nextSince <= since) break;
  }
  /* C-04：游标只在本轮「实际取到并即将处理」的位置推进一次。单条处理失败
     不再靠游标原地不动来重试（那会被一条坏事件卡死整条流），而是进
     pendingEvents 下轮重放——消息不会因钥匙未就绪被永久跳过。
     游标推进与 pending 合并走 qfChatSyncAdvanceCursor／qfChatSyncMergePending。 */
  CH.lastEventSeq = qfChatSyncAdvanceCursor(fresh, CH.lastEventSeq);
  const bucket = qfChatSyncMergePending(CH.pendingEvents, fresh).bucket;
  CH.pendingEvents = [];
  for (const ev of bucket) {
    if (gen0 !== CH.gen) return;         // 批处理期间登出/换账号：余下事件整批作废（N-3）
    try {
      if (await chHandleEvent(ev)) sawNew = true;
    } catch (e) {
      /* 失败重放同样认代次（新-5）：事件在飞期间已换账号时，旧账号事件
         不得进新账号的 pendingEvents 被按新身份重放。 */
      if (gen0 === CH.gen) {
        CH.pendingEvents = qfChatSyncRequeue(CH.pendingEvents, ev, 200);  // 上限防无限增长（S-087）
      }
    }
  }
  if (gen0 !== CH.gen || !CHV) return;
  // 其他设备已读、撤回和删除也会改变未读数；不可只等下一条入站新消息。
  for (const [peer, meta] of Object.entries(CH.convMeta)) {
    const marks = r.read?.[chConvKeyOf(peer)];
    if (!marks) continue;
    if (Number.isSafeInteger(marks[S.user]) && marks[S.user] > meta.myRead) sawNew = true;
    if (Number.isSafeInteger(marks[peer]) && marks[peer] > (meta.peerRead || 0)) meta.peerRead = marks[peer];
  }
  if (sawNew || (CH.metaRetryAt && Date.now() >= CH.metaRetryAt) ||
      fresh.some(e => e && ['msg', 'tomb', 'recall'].includes(e.type))) chRefreshMeta().catch(() => {});
  if (CH.currentWith) { chUpdateDelivery(); chQueueRead(); }
}
async function chHandleEvent(ev) {
  if (!ev) return false;
  if (ev.type === 'msg') {
    const m = ev.msg;
    if (!m || !m.id || !m.from || !m.to) return false;   // 异形事件按已消费跳过，不得抛错毒化 pending（新-3/存疑-D）
    const other = m.from === (S.user || '') ? m.to : m.from;
    /* 已撤回/已删的消息即使其 msg 事件迟到（游标未及）也不得再处理：
       本端 history 判重挡不住「已本地删除」的情形，此时重走解密＋入保险库
       会把服务端已清的保险库条目重新写回（服务端按 messages∪graveyard
       验 origin，墓地命中即放行），下次重载历史时消息复活（CF-1）。 */
    if (CH.removedIds.has(m.id)) return false;
    if (CH.history[m.id]) { CH.history[m.id].seq = ev.seq; return false; }
    const gen0 = CH.gen;
    const key = await chConvKey(other);              // 抛错 → 事件进 pending 下轮重试
    if (gen0 !== CH.gen) return false;               // 期间登出/换账号：不落新账号状态（N-3）
    const text = CHC().openMessage(key, m.nonce, m.cipher);
    if (text === null) return true; // 未能解密：刷新会话计数但绝不上报已读
    const dir = m.from === (S.user || '') ? 'out' : 'in';
    const saved = await chVaultAppend(m.id, other, dir, m.at, text, ev.seq);
    if (dir === 'out') chAcceptEcho(m, ev.seq, saved);
    /* 调用侧闭环（新-2）：chVaultAppend 可能因 await 期间被撤回/换账号而
       落空（未写 history）——此时不得再推进已读、不得拿 undefined 渲染，
       否则既污染已读位又会抛错把事件毒化进 pending。 */
    if (gen0 !== CH.gen || CH.removedIds.has(m.id) || !CH.history[m.id]) return false;
    if (CH.currentWith === other) { chAppendMessageDom(CH.history[m.id]); chQueueRead(); }
    return true;
  }
  if (ev.type === 'tomb') {
    /* msgIds 形态防御（B-4）：字段缺失/异形时不得抛错——抛错会使事件
       进 pending 每轮重放、永不消费。 */
    (Array.isArray(ev.msgIds) ? ev.msgIds : []).forEach(id => chRemoveMessageEverywhere(id));
    return false;
  }
  if (ev.type === 'recall') {
    (Array.isArray(ev.msgIds) ? ev.msgIds : []).forEach(id => chRemoveMessageEverywhere(id));
    if (ev.trace) chAddTrace(ev.conv, ev.trace);
    const peer = Array.isArray(ev.parties) ? ev.parties.find(x => x !== (S.user || '')) : undefined;
    if (CH.currentWith && CH.currentWith === peer) chRenderMessages();
    return false;
  }
  return false;
}

/* ---------- 组件挂载 ---------- */
function mountChatThread(view, hooks) {
  chStopPolling();
  CHV = { view, hooks: hooks || {} };
  chStopReadWatch();
  CH.readWatch = new AbortController();
  const watch = { signal: CH.readWatch.signal, passive: true };
  document.addEventListener('visibilitychange', chQueueRead, watch);
  window.addEventListener('focus', chQueueRead, watch);
  window.addEventListener('resize', chQueueRead, watch);
  window.addEventListener('scroll', chQueueRead, { ...watch, capture: true });
  S._chatStop = () => {
    chStopReadWatch();
    const di = chEl('chInput');
    if (CH.currentWith && di) chFlushDraft(CH.currentWith, di); // UX-47 切路由离开即存草稿
    CH.currentWith = ''; // 重挂后的空输入框不属于旧会话。
    chStopPolling(); CHV = null; chatBootSeq++;
  };
  const send = chEl('chSend'); if (send) send.onclick = chSendMessage;
  const input = chEl('chInput');
  if (input) input.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229) return; // S-052：组合输入（IME）中不发送
    if (input._qfDraftRead && (e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A'))
      input._qfDraftRead.selectAll = true;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); chSendMessage(); }
  };
  // W-10：聊天草稿本地优先——输入即写 IndexedDB（防抖 300ms），发送后清；
  // 多标签页经 QFLocal 广播同步（他页更新只在输入框为空时才接，不覆盖本页正在打的字）。
  if (input) input.oninput = () => {
    const target = CH.currentWith;
    if (!target || target === 'qf-support') return;
    clearTimeout(input._qfDraftTimer);
    chEndDraftRead(input);
    chShowUnconfirmed();
    const gen0 = CH.gen, user = S.user, v = input.value;
    input._qfDraftTimer = setTimeout(() => {
      if (gen0 !== CH.gen || user !== S.user) return;
      chSaveDraft(target, v, user);
    }, 300);
  };
  const discard = chEl('chDiscard');
  if (discard) discard.onclick = () => {
    CH.unconfirmed.delete(CH.currentWith);
    if (['failed', 'uncertain'].includes(CH.delivery.get(CH.currentWith)?.phase)) CH.delivery.delete(CH.currentWith);
    chShowUnconfirmed(); chUpdateDelivery();
  };
  const del = chEl('chDel'); if (del) del.onclick = chDeleteConversation;
  const ub = chEl('chUnavailBack');
  if (ub) ub.onclick = () => { chShowUnavail(false); if (CHV && CHV.hooks && CHV.hooks.backToList) CHV.hooks.backToList(); };
  /* C-07：启动链独立为 chBootChat 并全程兜底——任何一步失败都有可见
     提示与重试入口，不再出现未处理 rejection 后界面卡死的形态；
     重试只重跑 chBootChat，不重跑 mount（监听注册天然幂等亦不重复）。 */
  chatBootSeq++;
  chBootChat().catch(() => {
    const box = chEl('chMsgs');
    if (box) {
      box.innerHTML = stateBox('聊天暂时无法打开', '与服务器的连接出现问题，请检查网络后重新加载。', true);
      bindRetry(box, chBootChat);
    }
  });
}
async function chBootChat() {
  /* N-4：box 在 await 前捕获会过期——卸载重挂后 CHV 是新视图的对象，
     单靠 !CHV 拦不住旧 boot。各检查点以启动代次为准：代次变了（发生过
     卸载/重挂）即收手，失败提示与重试只写当前视图的节点。
     B-5：boot 自身入口即推进代次——重试连点时后起的 boot 自动作废先起
     的一个，同视图内也不会出现两个 boot 并发。 */
  const seq0 = ++chatBootSeq;
  const stale = () => (!CHV || seq0 !== chatBootSeq);
  const box = chEl('chMsgs');
  try { await ensureChatLibs(); }
  catch (e) {
    if (stale()) return;
    if (box) box.innerHTML = stateBox('聊天组件加载失败', '聊天加密组件未能加载，请检查网络后重新打开本页。', false);
    return;
  }
  let t;
  try { t = await ensureChatToken(false); }
  catch (e) { t = { ok: false, msg: '聊天登录失败，请稍后重试。' }; }
  if (stale()) return;
  if (!t || !t.ok) {
    if (t && t.network) { netFail(box, chBootChat); return; }
    if (box) {
      box.innerHTML = stateBox('聊天暂时不可用', (t && t.msg) || '聊天服务暂时不可用，请点「重新加载」重试。', true);
      bindRetry(box, chBootChat);
    }
    return;
  }
  CH.locked = !(CH.priv && CH.vaultKey);
  await chRefreshMeta();                       // 内部已吞错并刷新列表
  if (stale()) return;
  let ok = false;
  try { ok = await chAttemptSilentUnlock(); } catch (e) { ok = false; }
  if (stale()) return;
  if (!ok) {
    if (CH.locked) chShowUnavail(true);
    else chShowHistoryError('聊天记录加载失败，请检查网络后重试。', chBootChat);
  }
}

/* ---------- 软件壳静默解锁通道（与独立页同一组全局入口，语义不变） ---------- */
window.qfChatState = function () {
  let shellId = '', webId = '';
  try { shellId = chDeviceIdFor('shell'); webId = chDeviceIdFor('web'); } catch (e) {}
  const meta = CH.deviceMeta || [];
  return {
    hasToken: !!chatTok, user: S.user || '', locked: !!CH.locked, unlocked: !!(CH.priv && CH.vaultKey),
    shellDeviceId: shellId, webDeviceId: webId,
    hasShellDeviceCopy: meta.some(d => d.deviceId === shellId),
    hasWebDeviceCopy: meta.some(d => d.deviceId === webId),
    hasDeviceCopy: meta.length > 0,
    hasSessionCopy: !!CH.hasSessionCopy
  };
};
window.qfShellDeviceUnlock = async function (deviceKeyB64) {
  try {
    if (!chatTok || !deviceKeyB64) return false;
    const gen0 = CH.gen; // 扫表 S5：与高-6 同款——ensureChatLibs 在飞期间换账号，旧壳钥匙不得登记到新账号
    await ensureChatLibs();
    if (gen0 !== CH.gen) return false;
    CH.shellDeviceKey = String(deviceKeyB64);
    const ok = await chTryDeviceUnlock();
    if (!ok) return false;
    await chFinishSilentUnlock();
    return true;
  } catch (e) { return false; }
};
window.qfShellDeviceEnroll = async function (deviceKeyB64) {
  try {
    if (!deviceKeyB64 || !(CH.priv && CH.vaultKey)) return false;
    const gen0 = CH.gen; // 高-6：await 前捕代次与钥匙快照，await 后重验——代次变了或钥匙换了，旧壳 deviceKey 不得登记到新账号
    const priv0 = CH.priv, vault0 = CH.vaultKey;
    await ensureChatLibs();
    if (gen0 !== CH.gen || CH.priv !== priv0 || CH.vaultKey !== vault0 || !CH.priv || !CH.vaultKey) return false;
    CH.shellDeviceKey = String(deviceKeyB64);
    return await chEnrollDeviceCopy();
  } catch (e) { return false; }
};
window.qfShellUnlock = async function (password) {
  try {
    if (!chatTok || !password) return false;
    const gen0 = CH.gen; // 扫表 S6：与高-6 同款——两处 await 后都要重验代次，旧账号解出的钥匙不得写进新账号
    await ensureChatLibs();
    if (gen0 !== CH.gen) return false;
    const C = CHC();
    const r = await cq('GET', '/chat/api/keys/me');
    if (gen0 !== CH.gen) return false;
    CH.deviceMeta = r.keys ? (r.keys.devices || []) : [];
    if (r.keys) CH.hasSessionCopy = !!r.keys.hasSessionCopy;
    if (!r.keys) {
      await chCreateKeysSilently(password);
    } else {
      const hasWraps = !!(r.keys.wrappedPriv && r.keys.wrappedVault);
      const priv = hasWraps ? C.unwrapWithPassword(r.keys.wrappedPriv, password) : null;
      const vaultKey = hasWraps ? C.unwrapWithPassword(r.keys.wrappedVault, password) : null;
      if (priv === null || vaultKey === null) {
        if (!(await chFetchSessionCopy())) return false;
        // 第三批#10：密码未验证成功绝不 rewrap，防错密码覆盖正确包裹
      } else {
        CH.priv = priv; CH.vaultKey = vaultKey;
      }
    }
    if (gen0 !== CH.gen) return false; // rewrap/取副本在飞期间已换账号：不得把旧账号标为已解锁、不得为新账号登记设备副本
    CH.locked = false;
    chEnrollDeviceCopy().catch(() => {});
    if (!CH.hasSessionCopy) chUploadSessionCopy().catch(() => {});
    await chFinishSilentUnlock();
    return true;
  } catch (e) { return false; }
};

/* ================= 聊天（会话列表与对话区均为控制台原生组件） ================= */
Views.chat = async function (view, param, seq) {
  /* DS-R07/S3 补修：挂载前先同步当前控制台身份（他标签切号时本页 S.user 可能尚未更新），
     把「本页尚未检出切号」的旧票窗口压到近零；同步后若已被踢/锁定则不再挂载。 */
  const chatGen = S.sessGen;
  await checkSession(true).catch(() => {});
  // WEB244 e5d8f54 R01：迟到回包不得覆盖新路由/新身份
  if ((seq != null && seq !== renderSeq) || S.route.name !== 'chat' || chatGen !== S.sessGen) return;
  if (BanLock.active() || S.auth !== 'in' || QFHooks.isRestrictedEntry()) {
    /* F-03：提前返回前先给提示——render() 已清空视图，不写内容会留空白页。 */
    view.innerHTML = '<h1 class="pt">聊天</h1><div class="statebox"><b>聊天暂时无法打开</b><p>请先登录账号；如账号被锁定或会话已结束，请稍后再试。</p></div>';
    return;
  }
  view.innerHTML = `<h1 class="pt">聊天</h1><p class="psub">好友聊天内容全程加密，钥匙由您的登录状态保管，登录了账号的设备可直接查看记录。左侧选联系人，右侧即对话，不再跳页。</p>
    <div class="grid2 chatwrap chatwrap-cols"><div class="card chatlist chatpane-list"><h3 id="chListTitle" tabindex="-1">会话</h3><div class="cht-sub" id="chMetaStatus" role="status" aria-live="polite"></div><div id="chListNotice" class="note warn" hidden><p id="chListNoticeText" role="status"></p><button type="button" class="btn sm" id="ch-retry">重新加载</button></div><div id="chList"><div class="skel sk-h52"></div></div></div>
    <div class="card chatpane-thread"><button class="btn sm grey chatback" id="ch-back" type="button">${ic('chevR')} 返回会话列表</button><h3>对话</h3>
    <div id="chThread">
      <div class="cht-head"><span class="cht-av" id="chAvatar"></span><div class="cht-hmain"><b id="chWith">选择左侧联系人开始聊天</b><div class="cht-sub" id="chSub"></div></div><span class="cht-read" id="chRead" role="status" aria-live="polite" aria-atomic="true"></span></div>
      <div class="note warn" id="chBanner" hidden>官方客服已迁移至智能客服，本会话保留只读查看；如需咨询，请使用智能客服。</div>
      <div class="cht-unavail" id="chUnavail" hidden><div class="statebox"><b>聊天暂时无法打开</b><p>系统暂时无法凭您的登录状态打开聊天记录。聊天钥匙由您的登录状态保管，在已登录账号的设备上通常可直接查看记录。如多次尝试仍无法打开，请联系官方客服协助处理。</p><button class="btn sm grey" id="chUnavailBack" type="button">返回会话列表</button></div></div>
      <div class="cht-msgs" id="chMsgs"><div class="statebox"><b>尚未选择会话</b><p>从左侧列表选择联系人即可查看对话。</p></div></div>
      <details id="chUnconfirmed" hidden><summary>上一条消息发送未确认，查看原稿</summary><textarea aria-label="未确认消息原稿" rows="2" readonly></textarea><button type="button" class="btn sm grey" id="chDiscard">清除原稿</button></details>
      <div class="cht-comp" id="chComp"><textarea id="chInput" rows="2" placeholder="输入消息…" disabled></textarea><button class="btn" id="chSend" disabled>发送</button><button class="btn grey" id="chDel">删除对话</button></div>
    </div>
    <p class="cht-e2e">对话内容经加密传输与保存：聊天钥匙由您的登录状态保管，服务器侧另以加密形式保管一份钥匙副本（由服务器主密钥保护），仅在您本人登录有效时供您的设备取回；打开聊天时在本机静默解锁，不再有单独解锁页；修改或重置密码后，以前的聊天记录仍可正常打开。</p></div></div>`;
  const wrap = view.querySelector('.chatwrap');
  const box = $('#chList', view);
  const notice = $('#chListNotice', view), retry = $('#ch-retry', notice);
  let paintSeq = 0;
  const paintList = async () => {
    const mySeq = ++paintSeq;
    if (!box.isConnected) return;
    const r = await chatApi('/chat/api/friends').catch(() => ({ status: 0, networkError: true }));
    if (!view.isConnected || mySeq !== paintSeq || (seq != null && seq !== renderSeq) || S.route.name !== 'chat' || chatGen !== S.sessGen) return; // R01
    const body = r.json;
    const arr = body?.ok === true && (Object.hasOwn(body, 'peers') ? body.peers :
      Object.hasOwn(body, 'friends') ? body.friends : body.list);
    const seen = new Set();
    const nameOf = f => typeof f === 'string' ? f : (f?.name ?? f?.username);
    const valid = r.status === 200 && Array.isArray(arr) && arr.every(f => {
      const name = nameOf(f);
      if (typeof name !== 'string' || !name.trim() || name !== name.trim() || seen.has(name)) return false;
      seen.add(name);
      return true;
    });
    retry.removeAttribute('aria-disabled');
    if (valid) {
      const returnFocus = document.activeElement === retry;
      notice.hidden = true;
      const meta = CH.convMeta || {};
      box.innerHTML = arr.length ? arr.map(f => {
        const name = nameOf(f);
        const isSys = name === 'qf-support' || (typeof f === 'object' && f.type === 'system');
        const label = isSys ? '官方客服' : name;
        const m = Object.hasOwn(meta, name) ? (meta[name] || {}) : {};
        const unread = Number.isSafeInteger(m.unreadCount) && m.unreadCount > 0 ? m.unreadCount : null;
        return `<button class="row${CH.currentWith === name ? ' act' : ''}" data-peer="${esc(name)}"><span class="tile">${ic('user')}</span><span><b>${esc(label)}</b><small>${isSys ? '已迁移至智能客服，本会话只读查看' : (m.lastAt ? '最近消息 ' + fmtDate(m.lastAt) : '点此打开对话')}</small></span>${unread ? '<span class="cht-badge" aria-label="' + unread + ' 条未读消息" role="img">' + (unread > 99 ? '99+' : unread) + '</span>' : ''}<span class="chev">${ic('chevR')}</span></button>`;
      }).join('') : '<div class="statebox"><b>暂无会话</b><p>添加好友后即可开始聊天。</p></div>';
      box.querySelectorAll('[data-peer]').forEach(row => row.addEventListener('click', () => {
        const peer = row.getAttribute('data-peer');
        if (wrap) wrap.classList.add('showthread');
        chOpenConversation(peer);
      }));
      if (returnFocus) $('#chListTitle', view).focus({ preventScroll: true });
    } else {
      const why = r.networkError ? '网络暂时不可用。' : '未收到可确认的会话列表。';
      const hasPriorRows = !!box.querySelector('[data-peer]');
      $('#chListNoticeText', notice).textContent = why + (hasPriorRows ? '下方保留上次确认的会话。' : '请重新加载。');
      notice.hidden = false;
      if (!hasPriorRows) box.replaceChildren();
    }
  };
  retry.onclick = () => {
    if (retry.getAttribute('aria-disabled') === 'true') return;
    retry.setAttribute('aria-disabled', 'true');
    paintList();
  };
  /* P2-028 手机单栏分屏：点会话行进对话面、返回钮回列表（切换类仅 ≤820px CSS 生效）；
     C2 起行点击同时打开原生对话组件，返回时一并清当前会话 */
  const back = $('#ch-back', view);
  if (back) back.onclick = () => { if (wrap) wrap.classList.remove('showthread'); chLeaveConversation(); paintList(); };
  mountChatThread(view, {
    refreshList: () => { paintList(); },
    markActive: () => { paintList(); },
    backToList: () => { if (wrap) wrap.classList.remove('showthread'); chLeaveConversation(); paintList(); },
    showThread: () => { if (wrap) wrap.classList.add('showthread'); }
  });
  paintList();
};

/* ================= 论坛 ================= */
let forumBoard = null;
const forumScrollByBoard = {}; // UX-49 各板块列表滚动位置（切板块/进帖返回均恢复）
let forumPaintSeq = 0;
const forumWrites = new Set();
function forumDraftOwner() {
  return S.auth === 'in' && S.user && S.license?.username === S.user && !QFHooks.isRestrictedEntry() ? S.user : '';
}
function forumDraftKey(owner, thread) {
  // Legacy unscoped drafts have no proven owner and must not be shown to the next account.
  return owner ? 'qf-forum-draft-v2:' + encodeURIComponent(owner) + ':' + encodeURIComponent(thread) : '';
}
function forumDraftRead(key) {
  if (!key) return null;
  try { return JSON.parse(sessionStorage.getItem(key) || 'null'); } catch (_) { return null; }
}
function forumDraftWrite(key, value) {
  if (!key) return;
  try { if (value == null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
}
function forumWriteConfirmed(result, kind) {
  return result.ok === true && result.json?.ok === true &&
    typeof result.json.id === 'string' && (kind === 'post' ? /^p\d+$/ : /^r\d+$/).test(result.json.id);
}
function forumWriteMessage(result, fallback) {
  return result.json?.ok === false && result.json.msg || fallback;
}
Views.forum = async function (view, param, seq) {
  const owner = forumDraftOwner(), gen = S.sessGen, draftKey = forumDraftKey(owner, 'post');
  view.innerHTML = `<h1 class="pt">论坛</h1><p class="psub">使用求助、建议与反馈、官方公告。游客可浏览，登录后发帖；公告帖可评论。</p>
    <div class="tabs" id="foTabs"><div class="skel sk-h34 sk-w240"></div></div>
    <div id="foPosts"><div class="card"><div class="skel sk-h52"></div></div></div>
    <div class="card"><h3>发布新帖</h3>
      <div class="field"><label>标题</label><input id="fo-title" placeholder="请输入标题"></div>
      <div class="field"><label>内容</label><textarea id="fo-body" rows="3" placeholder="请描述您的问题或建议"></textarea></div>
      <button class="btn sm" id="fo-pub">发布</button> <span class="text-sub fs-13" id="fo-msg" role="status"></span></div>
    <div class="note warn">帖子与评论先审后发。被禁言时发帖区将直接显示禁言期限与原因。</div>`;
  const titleEl = $('#fo-title', view), bodyEl = $('#fo-body', view), pub = $('#fo-pub', view);
  const alive = () => gen === S.sessGen && (seq == null || seq === renderSeq) && S.route.name === 'forum' && titleEl.isConnected;
  const canWrite = () => alive() && !!owner && forumDraftOwner() === owner;
  const saved = canWrite() ? forumDraftRead(draftKey) : null;
  if (typeof saved?.title === 'string') titleEl.value = saved.title;
  if (typeof saved?.body === 'string') bodyEl.value = saved.body;
  let draftRevision = 0;
  const foSaveDraft = () => {
    draftRevision++;
    if (canWrite()) forumDraftWrite(draftKey, titleEl.value || bodyEl.value ? { title: titleEl.value, body: bodyEl.value } : null);
  };
  titleEl.addEventListener('input', foSaveDraft);
  bodyEl.addEventListener('input', foSaveDraft);
  const boardsR = await api('/api/forum/boards');
  if (!alive()) return;
  const tabs = $('#foTabs', view);
  const boards = boardsR.json?.boards ?? boardsR.json?.list;
  const boardId = (b) => b.id || b.key || b.name;
  if (boardsR.status !== 200 || boardsR.json?.ok !== true || !Array.isArray(boards) ||
      !boards.every(b => b && typeof boardId(b) === 'string' && !!boardId(b).trim())) { tabs.innerHTML = ''; $('#foPosts', view).innerHTML = stateBox('论坛暂时不可用', '板块加载失败，请稍后重新加载。', true); bindRetry(view, () => render()); return; }
  if (!boards.length) { forumBoard = null; tabs.innerHTML = ''; $('#foPosts', view).innerHTML = '<div class="card"><div class="statebox"><b>暂无可用板块</b><p>论坛板块暂时为空，请稍后再来。</p></div></div>'; return; }
  if (!boards.some(b => boardId(b) === forumBoard)) forumBoard = boardId(boards.find(b => /公告/.test(b.name || b.title || '')) && forumBoard === 'announcements' ? boards.find(b => /公告/.test(b.name || b.title || '')) : boards[0]); // WR08 旧选择失效自动选有效板块
  tabs.innerHTML = boards.map(b => `<button data-b="${esc(b.id || b.key || b.name)}" class="${(b.id || b.key || b.name) === forumBoard ? 'on' : ''}">${esc(b.name || b.title || b.id)}</button>`).join('');
  tabs.querySelectorAll('[data-b]').forEach(el => el.onclick = () => { if (forumBoard) forumScrollByBoard[forumBoard] = window.scrollY; forumBoard = el.getAttribute('data-b'); Views.forum(view); }); // UX-49 切板块前记位置
  const paintPosts = async () => {
    const mySeq = ++forumPaintSeq;
    const board = forumBoard;
    const box = $('#foPosts', view);
    if (!box) return;
    box.innerHTML = '<div class="card"><div class="skel sk-h52"></div></div>';
    const pr = await api('/api/forum/posts?board=' + encodeURIComponent(board || ''));
    // R03：旧板块/旧路由回包整段丢弃；接口失败与真实空列表分开
    if (mySeq !== forumPaintSeq || board !== forumBoard || !alive() || !box.isConnected) return;
    const posts = pr.json?.posts ?? pr.json?.list;
    if (pr.status !== 200 || pr.json?.ok !== true || !Array.isArray(posts) ||
        !posts.every(p => p && typeof p.id === 'string' && /^p\d+$/.test(p.id))) {
      box.innerHTML = `<div class="card"><div class="statebox"><b>帖子加载失败</b><p>${esc((pr.json && pr.json.msg) || '服务器暂时无法返回帖子列表，请稍后重试。')}</p><button class="btn sm" id="fo-retry">重新加载</button></div></div>`;
      const rb = $('#fo-retry', box); if (rb) rb.onclick = () => paintPosts();
      return;
    }
    /* MOBILE-FIX 2026-11-14（C-01/C-02）：卡标题用版块 name 不用 raw id；
       meta 各段条件拼接、过滤空值，缺 replyCount 时不留悬空“·”，0 回复照常显示。 */
    const boardHit = boards.find(b => (b.id || b.key || b.name) === board) || {};
    const boardName = boardHit.name || boardHit.title || board || '帖子';
    box.innerHTML = `<div class="card"><h3>${esc(boardName)}</h3>${posts.length ? posts.map(p => { const metaParts = [(p.authorName || p.author || p.nickname || ''), (p.createdAt ? fmtDate(p.createdAt) : (p.time || ''))].filter(Boolean); if (p.replyCount != null) metaParts.push(p.replyCount + ' 条回复'); return `<a class="row row-link" href="#post/${esc(encodeURIComponent(p.id || ''))}" data-pid="${esc(p.id || '')}"><span class="tile">${ic('forum')}</span><span><b>${esc(p.title || '')}</b><small>${esc(metaParts.join(' · '))}</small></span>${p.board === 'announcements' ? '<span class="tag">公告</span>' : ''}</a>`; }).join('') : QFComponents.render('empty-state',{title:'暂无帖子', sub:'来发布第一篇帖子吧。'})}</div>`;
    box.querySelectorAll('a[data-pid]').forEach(link => link.onclick = (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      const id = link.dataset.pid;
      forumListMemo = { board, id, scrollY: window.scrollY, gen: S.sessGen };
      forumScrollByBoard[board] = window.scrollY;
      forumMemoArmed = true;
      navigate('post', id);
    });
    if (forumMemoArmed && forumListMemo && forumListMemo.board === forumBoard) {
      const memo = forumListMemo; forumListMemo = null; forumMemoArmed = false;
      requestAnimationFrame(() => {
        if (!alive() || board !== forumBoard || mySeq !== forumPaintSeq || memo.gen !== S.sessGen) return;
        window.scrollTo(0, memo.scrollY);
        if (document.activeElement !== document.body) return;
        const link = [...box.querySelectorAll('a[data-pid]')].find(el => el.dataset.pid === memo.id);
        (link || tabs.querySelector('button.on'))?.focus({ preventScroll: !!link });
      });
    } else if (forumScrollByBoard[forumBoard] > 0) {
      const y = forumScrollByBoard[forumBoard];
      requestAnimationFrame(() => { if (view.isConnected && S.route.name === 'forum') window.scrollTo(0, y); });
    }
  };
  tabs.querySelectorAll('[data-b]').forEach(el => el.onclick = () => {
    forumBoard = el.getAttribute('data-b');
    tabs.querySelectorAll('[data-b]').forEach(x => x.classList.toggle('on', x === el));
    paintPosts();
  });
  paintPosts();
  pub.onclick = async () => {
    const msg = $('#fo-msg', view);
    if (!canWrite()) return;
    const board = forumBoard;
    const title = titleEl.value.trim(), body = bodyEl.value.trim(), revision = draftRevision;
    if (!title || !body) {
      msg.textContent = '请填写标题和内容。'; (!title ? titleEl : bodyEl).focus(); return;
    }
    if (!boards.some(b => boardId(b) === board)) return;
    if (forumWrites.has(draftKey)) { msg.textContent = '上一条提交尚未确认，请先等结果。'; return; }
    forumWrites.add(draftKey); pub.disabled = true; msg.textContent = '正在提交…';
    try {
      const sameForm = () => canWrite() && forumBoard === board;
      const session = await forumEnsureSession(null, sameForm, owner);
      if (!sameForm()) return;
      if (session.state !== 'live') { msg.textContent = (session.msg || '暂时无法确认论坛会话。') + ' 草稿已保留。'; return; }
      const result = await forumFetch('/api/forum/posts', { method: 'POST', bounded: true, json: { board, title, body } });
      if (!canWrite()) return;
      if (!forumWriteConfirmed(result, 'post')) {
        msg.textContent = forumWriteMessage(result, '发布未确认，请先刷新核对后再试。') + ' 草稿已保留。';
        return;
      }
      if (draftRevision === revision) {
        titleEl.value = ''; bodyEl.value = ''; forumDraftWrite(draftKey, null);
      }
      msg.textContent = result.json.msg || '已提交，审核通过后显示。';
      if (forumBoard === board) paintPosts();
    } finally { forumWrites.delete(draftKey); if (pub.isConnected) pub.disabled = false; }
  };
};

/* ================= 论坛帖子详情（P2-037） ================= */
var forumListMemo = null;      // {board, id, scrollY, gen}：帖行激活时写入，返回列表恢复一次
var forumMemoArmed = false;    // 武装标记：仅刚从详情返回的列表渲染可消费 memo
let postReloadSeq = 0;         // 详情整帖重拉序号（防乱序覆盖）

/* 论坛写操作单次请求助手：与 api() 同形、同 init，唯不自动重试——
   发帖/回帖非幂等，网络异常自动重试会重复落库（服务端无幂等键）。 */
async function forumFetch(path, opts = {}) {
  const ctl = opts.bounded ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), API_TIMEOUT_MS) : null;
  const init = { credentials: opts.anonymous && (!opts.method || opts.method === 'GET') ? 'omit' : 'include',
    method: opts.method || 'GET', headers: {} };
  if (ctl) init.signal = ctl.signal;
  if (opts.json !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.json); }
  if (opts.headers) Object.assign(init.headers, opts.headers);
  try {
    const r = await fetch(path, init);
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, ok: r.ok, json, text };
  } catch (e) { return { status: 0, ok: false, json: null, text: '', networkError: e }; }
  finally { clearTimeout(timer); }
}

async function forumCookieReady(current = () => true) {
  if (!current()) return { ok: false };
  const so = await api('/api/forum/sso-token', { method: 'POST', json: {}, retry: false });
  if (!current()) return { ok: false };
  if (!so.ok || so.json?.ok !== true) return { ok: false, msg: so.json?.ok === false ? so.json.msg : null };
  const loginPath = so.json.loginPath;
  if (!loginPath) return { ok: true };
  let url;
  try { url = new URL(loginPath, location.origin); } catch (_) { return { ok: false }; }
  if (url.origin !== location.origin || url.pathname !== '/api/forum/sso-login' || !url.searchParams.get('token')) return { ok: false };
  const login = await api(url.pathname + url.search, { retry: false });
  return { ok: current() && login.ok === true };
}

/* A forum cookie may belong to the previous console user. Only a matching
 * forum identity may open or submit anything under the signed-in context. */
async function forumEnsureSession(onCookieReady, current = () => true, expectedOwner = forumDraftOwner()) {
  if (!current() || !expectedOwner) { if (onCookieReady) onCookieReady(); return { state: 'open' }; }
  const ready = await forumCookieReady(current);
  if (onCookieReady) onCookieReady();
  if (!current()) return { state: 'open' };
  if (!ready.ok) return ready.msg ? { state: 'notice', msg: ready.msg } : { state: 'open' };
  const me = await api('/api/forum/me');
  if (!current() || me.status === 0) return { state: 'open' };
  if (me.ok === true && me.json?.ok === true && typeof me.json.user === 'string' &&
      me.json.user.toLowerCase() === expectedOwner.toLowerCase()) return { state: 'live', me: me.json };
  return { state: 'notice', msg: '无法确认论坛登录身份，请稍后重试。' };
}

function pfStatusTags(x) {
  let s = '';
  if (x.status === 'pending') s += '<span class="tag pf-t-pend">待审核</span>';
  if (x.status === 'rejected') s += '<span class="tag pf-t-rej">已驳回' + (x.reviewCategory ? '：' + esc(x.reviewCategory) : '') + '</span>';
  if (x.banHidden) s += '<span class="tag pf-t-hid">暂不可见</span>';
  return s;
}
function pfAuthor(x) {
  return esc(x.authorName || x.author || '') + (x.authorOfficial ? ' <span class="tag pf-off">官方</span>' : '');
}

Views.post = async function (view, param, seq) {
  const id = String(param || ''), gen = S.sessGen, owner = forumDraftOwner();
  const draftKey = forumDraftKey(owner, 'reply:' + id);
  view.innerHTML = `<div class="pf-backrow"><button class="btn ghost sm" id="pf-back">← 返回</button></div>
    <div id="pfPost"><div class="card"><div class="skel sk-h52"></div></div></div>
    <div id="pfReplies"></div>
    <div id="pfComposer"><div class="card"><div class="skel sk-h40"></div></div></div>`;
  const backBtn = $('#pf-back', view);
  if (forumMemoArmed && forumListMemo?.id === id && forumListMemo.gen === S.sessGen &&
      document.activeElement === document.body) backBtn?.focus({ preventScroll: true });
  /* UX-50 详情阅读位置：按帖记滚动（sessionStorage），离开保存、重进恢复 */
  const pfScrollKey = 'qf-post-scroll:' + id;
  const pfSaveScroll = () => { try { sessionStorage.setItem(pfScrollKey, String(window.scrollY)); } catch (e) {} };
  let pfScrollTick = false;
  const pfOnScroll = () => { if (!view.isConnected) { window.removeEventListener('scroll', pfOnScroll); return; } if (pfScrollTick) return; pfScrollTick = true; requestAnimationFrame(() => { pfScrollTick = false; if (view.isConnected && S.route.name === 'post') pfSaveScroll(); }); };
  window.addEventListener('scroll', pfOnScroll, { passive: true });
  if (backBtn) backBtn.onclick = () => { pfSaveScroll(); if (forumListMemo) forumBoard = forumListMemo.board; navigate('forum'); };
  const alive = () => gen === S.sessGen && seq === renderSeq && S.route.name === 'post' && S.route.param === id && backBtn.isConnected;
  const canWrite = () => alive() && !!owner && forumDraftOwner() === owner;
  if (!/^p\d+$/.test(id)) {
    $('#pfPost', view).innerHTML = stateBox('帖子不存在或不可见。', '请返回帖子列表查看其他帖子。', false);
    $('#pfComposer', view).innerHTML = '';
    return;
  }
  let sessState = null;
  let boardNames = null;
  let replyTarget = null, replyRevision = 0;
  const paintMain = (post, replies) => {
    const boardName = (boardNames && boardNames[post.board]) || post.board || '';
    $('#pfPost', view).innerHTML = `<div class="card"><h2 class="pf-title">${esc(post.title || '')} ${pfStatusTags(post)}</h2>
      <div class="pf-meta">${pfAuthor(post)} · ${esc(boardName)} · ${fmtDate(post.createdAt)} · 浏览 ${Number(post.views) || 0} · 回复 ${post.replyCount != null ? (Number(post.replyCount) || 0) : (replies || []).length}</div>
      ${post.mine && post.status === 'pending' ? '<div class="note warn mt-10">本帖正在审核中，审核通过后其他用户可见。</div>' : ''}
      <div class="pf-body">${esc(post.body || '')}</div>
      <div class="flex-row mt-10">${post.canDelete ? '<button class="btn sm danger" data-del-post="1">删除帖子</button>' : ''}</div></div>`;
    const items = replies || [];
    // WR09 楼中楼：按 parentId 组树缩进，墓碑保留子回复
    const byParent = {}; items.forEach(r => { const k = r.parentId || ''; (byParent[k] = byParent[k] || []).push(r); });
    const seen = new Set();
    const renderTree = (parentKey, depth) => (byParent[parentKey] || []).map(r => {
      if (seen.has(r.id)) return ''; seen.add(r.id);
      const d = Math.min(depth, 3);
      return `<div class="pf-reply" style="margin-left:${d * 18}px"><div class="pf-meta">${pfAuthor(r)}${r.replyToName ? ' 回复 ' + esc(r.replyToName) : ''} · ${fmtDate(r.createdAt)} ${pfStatusTags(r)}</div><div class="pf-rbody">${esc(r.body || '')}</div>${r.deleted ? '' : `<div class="flex-row mt-6"><button class="btn sm ghost" data-reply-to="${esc(r.id)}" data-reply-name="${esc(r.authorName || r.author || '')}">回复</button>${r.canDelete ? `<button class="btn sm danger" data-del-reply="${esc(r.id)}">删除</button>` : ''}</div>`}</div>` + renderTree(r.id, depth + 1);
    }).join('');
    let treeHtml = renderTree('', 0);
    items.forEach(r => { if (!seen.has(r.id)) treeHtml += renderTree(r.parentId || '__orphan__', 0) || ''; });
    items.filter(r => !seen.has(r.id)).forEach(r => { seen.add(r.id); treeHtml += `<div class="pf-reply"><div class="pf-meta">${pfAuthor(r)} · ${fmtDate(r.createdAt)} ${pfStatusTags(r)}</div><div class="pf-rbody">${esc(r.body || '')}</div></div>`; });
    $('#pfReplies', view).innerHTML = `<div class="card"><h3>回复（${items.length}）</h3>${items.length ? treeHtml : '<div class="statebox"><b>暂无回复</b><p id="pf-empty-sub" hidden>来发表第一条回复吧。</p></div>'}</div>`;
    view.querySelectorAll('[data-reply-to]').forEach(b => b.onclick = () => { replyTarget = { id: b.getAttribute('data-reply-to'), name: b.getAttribute('data-reply-name') }; paintComposer(); const ta = $('#pf-text', view); if (ta) { ta.focus(); ta.scrollIntoView({ block: 'center' }); } });
    const delPost = view.querySelector('[data-del-post]');
    if (delPost) delPost.onclick = () => confirmModal('删除帖子', '确定删除这篇帖子吗？删除后其他用户将看不到。', '删除', async () => { const r = await forumFetch('/api/forum/posts/' + encodeURIComponent(id) + '/delete', { method: 'POST', json: {} }); if (r.json && r.json.ok) { toast('帖子已删除。', 'ok'); navigate('forum'); } else toast((r.json && r.json.msg) || '删除未成功，请稍后再试。', 'err'); });
    view.querySelectorAll('[data-del-reply]').forEach(b => b.onclick = () => confirmModal('删除评论', '确定删除这条评论吗？', '删除', async () => { const r = await forumFetch('/api/forum/replies/' + encodeURIComponent(b.getAttribute('data-del-reply')) + '/delete', { method: 'POST', json: {} }); if (r.json && r.json.ok) { toast('评论已删除。', 'ok'); reloadPost(); } else toast((r.json && r.json.msg) || '删除未成功，请稍后再试。', 'err'); }));
  };
  const reloadPost = async () => {
    const my = ++postReloadSeq;
    const det = await forumFetch('/api/forum/posts/' + encodeURIComponent(id), { anonymous: sessState?.state !== 'live', bounded: true });
    if (my !== postReloadSeq || !alive() || det.status !== 200 || !det.json || !det.json.ok) return;
    paintMain(det.json.post, det.json.replies || []);
    const items = view.querySelectorAll('.pf-reply');
    if (items.length) items[items.length - 1].scrollIntoView({ block: 'nearest' });
  };
  const paintComposer = () => {
    const box = $('#pfComposer', view);
    const hint = $('#pf-empty-sub', view);
    const setHint = (on) => { if (hint) hint.hidden = !on; };
    const renderEditor = () => {
      const prevTa = $('#pf-text', view); // UX-50 重绘前抢救已输入回复
      const saved = canWrite() ? forumDraftRead(draftKey) : null;
      const pfDraft = prevTa ? prevTa.value : typeof saved?.body === 'string' ? saved.body : '';
      box.innerHTML = `<div class="card"><h3>${replyTarget ? '回复 ' + esc(replyTarget.name || '该评论') : '发表回复'}</h3>${replyTarget ? '<p class="mb-10"><button class="btn sm grey" id="pf-cancel-target" type="button">取消回复对象</button></p>' : ''}
        <div class="field"><textarea id="pf-text" rows="3" placeholder="请输入回复内容"></textarea><div class="hint">回复内容为 1 至 2000 字，提交后先审后发。</div></div>
        <button class="btn sm" id="pf-send">发表回复</button> <span class="fs-13" id="pf-msg" role="status"></span></div>`;
      const btn = $('#pf-send', view), ta = $('#pf-text', view), msg = $('#pf-msg', view);
      if (pfDraft) ta.value = pfDraft;
      ta.addEventListener('input', () => { replyRevision++; if (canWrite()) forumDraftWrite(draftKey, ta.value ? { body: ta.value } : null); });
      btn.onclick = async () => {
        if (!canWrite() || !ta.isConnected) return;
        const body = ta.value.trim(), revision = replyRevision, parentId = replyTarget?.id;
        if (!body || body.length > 2000) { msg.textContent = '请填写回复内容，长度为 1 至 2000 字。'; ta.focus(); return; }
        if (forumWrites.has(draftKey)) { msg.textContent = '上一条回复尚未确认，请先等结果。'; return; }
        forumWrites.add(draftKey); btn.disabled = true; msg.textContent = '正在提交…';
        const currentEditor = () => canWrite() && ta.isConnected && replyTarget?.id === parentId;
        const endpoint = '/api/forum/posts/' + encodeURIComponent(id) + '/replies';
        const submitted = parentId ? { body, parentId } : { body };
        try {
          const ready = await forumEnsureSession(null, currentEditor, owner);
          if (!currentEditor()) return;
          if (ready.state !== 'live') { msg.textContent = (ready.msg || '无法确认论坛会话。') + ' 草稿已保留。'; return; }
          sessState = ready;
          const result = await forumFetch(endpoint, { method: 'POST', bounded: true, json: submitted });
          if (!currentEditor()) return;
          if (!forumWriteConfirmed(result, 'reply')) {
            msg.textContent = forumWriteMessage(result, '回复未确认，请先刷新核对后再试。') + ' 草稿已保留。';
            return;
          }
          if (replyRevision === revision) {
            ta.value = ''; forumDraftWrite(draftKey, null);
          }
          msg.textContent = result.json.msg || '已提交，审核通过后显示。';
          reloadPost();
        } finally { forumWrites.delete(draftKey); if (btn.isConnected) btn.disabled = false; }
      };
    };
    if (!sessState || sessState.state === 'open') { renderEditor(); setHint(true); return; }
    if (sessState.state === 'notice') { box.innerHTML = `<div class="card"><div class="note warn m-0">${esc(sessState.msg || '登录后可回复。')}</div></div>`; setHint(false); return; }
    const me = sessState.me || {};
    // 状态呈现顺序与服务端门 runGatesAndReview 一致：账号冻结/封禁先于禁言（DS 实现稿偏离#1 采纳）
    if (me.accountStatus && me.accountStatus !== 'ok') {
      box.innerHTML = `<div class="card"><div class="note err m-0">您的账号已被冻结或封禁，无法发帖。申诉请联系官方客服，或前往官网留言。</div></div>`;
      setHint(false); return;
    }
    if (me.muted) {
      const until = me.muted.permanent ? '永久禁言' : fmtDate(me.muted.until);
      box.innerHTML = `<div class="card"><div class="note warn m-0">您已被论坛禁言（至 ${esc(until)}），仅限制论坛发言，账号与设备不受影响。申诉请联系官方客服，或前往官网留言。</div></div>`;
      setHint(false); return;
    }
    renderEditor(); setHint(true);
  };
  // Until the forum session is confirmed, request the public view without cookies.
  const boardsP = api('/api/forum/boards');
  sessState = await forumEnsureSession(null, alive, owner);
  if (!alive()) return;
  const det = await forumFetch('/api/forum/posts/' + encodeURIComponent(id), { anonymous: sessState.state !== 'live', bounded: true });
  if (!alive()) return;
  if (det.status === 0) {
    $('#pfPost', view).innerHTML = stateBox('网络暂时不可用', '与服务器的连接出现问题，请检查网络后重新加载。', true);
    bindRetry(view, () => Views.post(view, param, seq));
    $('#pfComposer', view).innerHTML = '';
    return;
  }
  if (det.status !== 200 || !det.json || !det.json.ok) {
    const is404 = det.status === 404;
    $('#pfPost', view).innerHTML = stateBox((det.json && det.json.msg) || '帖子不存在或不可见。', is404 ? '请返回帖子列表查看其他帖子。' : '请稍后重新加载。', !is404);
    if (!is404) bindRetry(view, () => Views.post(view, param, seq));
    $('#pfComposer', view).innerHTML = '';
    return;
  }
  const bres = await boardsP;
  if (bres.json && (bres.json.boards || bres.json.list)) {
    boardNames = {};
    (bres.json.boards || bres.json.list).forEach(b => { boardNames[b.key || b.id] = b.name || b.title || b.key || b.id; });
  }
  if (!alive()) return;
  paintMain(det.json.post, det.json.replies || []);
  try { const py = Number(sessionStorage.getItem(pfScrollKey)) || 0; if (py > 0) requestAnimationFrame(() => { if (alive()) window.scrollTo(0, py); }); } catch (e) {} // UX-50 恢复阅读位置
  paintComposer();
};

/* ================= 智能客服（AI 通道 + 知识库兜底 + 转人工） ================= */
// A guest has no verified draft owner. Do not read the historical shared key;
// only persist drafts for the current signed-in account in this tab.
async function supportDraftKey(owner) {
  if (typeof owner !== 'string' || !owner.trim()) return '';
  try {
    const bytes = new TextEncoder().encode(owner);
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return 'qf-support-draft:v2:' + Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join('');
  } catch (_) { return ''; }
}
let feedbackEntryFocusPending = false;
Views.feedback = function (view) {
  const moveFocus = feedbackEntryFocusPending;
  feedbackEntryFocusPending = false;
  view.innerHTML = `<h1 class="pt" tabindex="-1">帮助与反馈</h1>
    <section class="card" id="qfFeedbackStatus" aria-labelledby="qfFeedbackStatusTitle">
      <h2 class="section-title" id="qfFeedbackStatusTitle">官网反馈表单暂未开放</h2>
      <p class="text-sub">本页不会提交问题、发送日志或进入受理队列。公开论坛不能代替私密反馈；不要发账号、订单凭证或完整密钥。也不要发未脱敏的远程截图。</p>
      <p class="text-sub" id="qfFeedbackPrep">先在本机只记版本、时间和复现步骤。截图非必需；确有需要时，先遮住账号、设备编号和远程画面。另存处理后的副本，重新打开确认只剩相关提示；不要发送原图。无法确认截图已脱敏时，改用文字描述，不附图。不要发送验证码或日志原件。</p>
      ${feedbackWebBuildField('qfFeedbackBuild')}
      ${WEB_CLIENT_ASSET_ID ? '<button class="btn sm ghost task-action--outline" type="button" id="qf-feedback-build-select" aria-controls="qfFeedbackBuild" aria-describedby="qfFeedbackBuildNote">选取当前网页构建标识</button>' : ''}
      <div class="actions">
        <a class="btn sm ghost task-action--outline" href="https://qfremote.top/help/#contact" target="_blank" rel="noopener noreferrer">查看官方反馈说明</a>
        <a class="btn sm ghost task-action--outline" href="${FEEDBACK_CHECKLIST_URL}" target="_blank" rel="noopener noreferrer" aria-describedby="qfFeedbackPrep">查看反馈资料与脱敏清单</a>
        <a class="btn sm ghost task-action--outline" href="https://qfremote.top/help/#stop-or-revoke" target="_blank" rel="noopener noreferrer">查看停止查看与撤销授权说明</a>
        <a class="btn sm ghost task-action--quiet" href="#profile">返回「我的」</a>
      </div>
    </section>`;
  wireFeedbackWebBuild(view, 'qfFeedbackBuild');
  view.querySelector('#qf-feedback-build-select')?.addEventListener('click', () => {
    const field = view.querySelector('#qfFeedbackBuild');
    if (!field) return;
    field.focus();
    field.select();
  });
  if (moveFocus && document.visibilityState === 'visible') view.querySelector('h1').focus({preventScroll:true});
};

Views.support = async function (view, _p, _s, opts) {
  opts = opts || {};
  view.innerHTML = `${opts.guest ? '' : '<h1 class="pt">智能客服</h1><p class="psub">先由智能客服自动回答；解决不了可转人工。未登录、账号被冻结或封禁时也可使用本页。</p>'}
    <div class="note blue">与智能客服的对话不使用与好友聊天相同的加密方式，内容仅用于客服处理；通用问题可能经第三方 AI 服务（智谱）生成回复，账号状态类问题不外发、只在本系统内查询。涉及账号状态时，客服只查询您本人的状态；办理类事项会先核验账号与密码，只核验、不登录。</div>
    <div class="card"><h3 tabindex="-1" data-support-heading>智能客服 <span class="tag">官方客服</span></h3>
    ${opts.guestClose ? '<button class="btn sm ghost mb-10" type="button" id="guest-support-close">关闭客服</button>' : ''}
    <div id="supMsgs"><div class="skel sk-h40"></div></div>
    <div class="flex-row mb-10" id="supPicks"></div>
    <div class="flex-row"><input class="sup-input" id="sup-in" aria-label="要咨询的问题" placeholder="请输入您的问题…"><button class="btn" id="sup-send">发送</button><button class="btn ghost" id="sup-human">转人工</button></div>
    <p class="text-sub fs-12x5 mt-10">每条答复会标明来源。若自动答复未能解决问题，可点「转人工」。</p></div>`;
  const msgs = $('#supMsgs', view);
  const supIn = $('#sup-in', view);
  let composing = false;
  supIn.addEventListener('compositionstart', () => { composing = true; });
  supIn.addEventListener('compositionend', () => { composing = false; });
  supIn.addEventListener('blur', () => { composing = false; });
  const draftOwner = !opts.guest && S.auth === 'in' ? S.user : '';
  const draftGeneration = S.sessGen;
  const draftCurrent = () => draftGeneration === S.sessGen && msgs.isConnected && view.contains(msgs) &&
    (!draftOwner || (S.auth === 'in' && S.user === draftOwner));
  let token = null;
  let lastPicks = null; // UX-52 选项发送失败时恢复选项按钮
  const generation = S.sessGen;
  const current = () => generation === S.sessGen && msgs.isConnected && view.contains(msgs);
  const source = (r) => {
    if (r.kind === 'ai' && r.channel === 'ai') return 'AI 生成';
    if (r.kind === 'handoff-done' || r.kind === 'ticket-note') return '工单通知';
    if (r.aiStatus === 'timeout') return '官方指引 · AI 响应超时';
    if (r.aiStatus === 'unavailable') return '官方指引 · AI 暂不可用';
    if (r.kind === 'answer' || r.kind === 'clarify' || r.kind === 'off-scope') return '官方指引';
    return '客服提示';
  };
  const addMsg = (who, text, mine, label = '客服提示') => {
    const d = document.createElement('div');
    d.className = 'msg' + (mine ? ' me' : '');
    d.innerHTML = mine ? `<div class="bub">${esc(text)}</div><span class="uava">${esc((S.displayName || '我').slice(0, 1))}</span>` : `<span class="uava">客</span><div class="bub">${esc(text)}<small>${esc(label)}</small></div>`;
    msgs.appendChild(d); d.scrollIntoView({ block: 'nearest' });
    return d;
  };
  const setPicks = (picks) => {
    lastPicks = picks || null;
    const box = $('#supPicks', view); if (!box || !view.isConnected) return; box.innerHTML = '';
    (picks || []).forEach(p => {
      const b = document.createElement('button'); b.className = 'btn sm ghost';
      b.textContent = (p && (p.label || p.text)) || String(p);
      b.onclick = () => send(null, (p && (p.id || p.value)) || b.textContent);
      box.appendChild(b);
    });
  };
  const renderReplies = (replies) => {
    (replies || []).forEach(rp => {
      if (typeof rp === 'string') addMsg('cs', rp, false);
      else { if (rp?.text) addMsg('cs', rp.text, false, source(rp)); if (rp.picks) setPicks(rp.picks); if (rp.options) setPicks(rp.options); if (rp.kind === 'verify-required' || (rp.follow && rp.follow.type === 'verify')) renderVerify(); }
    });
  };
  const renderVerify = () => {
    if ($('#sup-verify', view)) return;
    const d = document.createElement('div');
    d.id = 'sup-verify'; d.className = 'note warn';
    d.innerHTML = `查询账号状态前请核验身份（只核验、不登录）：<div class="flex-row mt-8"><input class="mini-input" id="sv-u" placeholder="账号"><input class="mini-input" id="sv-p" type="password" placeholder="密码"><button class="btn sm" id="sv-b">核验并查询</button></div>`;
    msgs.appendChild(d);
    $('#sv-b', d).onclick = async () => {
      const vb = $('#sv-b', d); if (vb.disabled) return; vb.disabled = true; vb.textContent = '核验中…';
      const svU = $('#sv-u', d).value.trim(), svP = $('#sv-p', d).value; $('#sv-p', d).value = '';
      const r = await api('/support/api/verify', { method: 'POST', json: { session: token, account: svU, password: svP } });
      const j = (r && r.json) || {};
      if (d.isConnected) { vb.disabled = false; vb.textContent = '核验并查询'; }
      if (!current()) return;
      if (r.status === 200 && j.ok === true) {
        // 核对通过：撤表单并回读引擎随核验返回的状态答复（follow），与独立
        // 客服页同一口径；此前这里不读 follow、且把成功也误报「核验未通过」。
        d.remove();
        addMsg('cs', '身份核对已通过，下面按您的账号状态答复。', false);
        if (j.follow) renderReplies(j.follow);
      } else if (j.text) {
        d.remove();
        addMsg('cs', j.text, false);
      } else if (j.reason === 'unavailable') {
        addMsg('cs', '身份核对暂时不可用，无法查询账号状态。您可以先按通用指引处理，或回复「转人工」由人工协助。', false);
      } else if (j.reason === 'locked') {
        addMsg('cs', '核对次数过多，已暂时锁定，请一小时后再试；着急处理可回复「转人工」。', false);
      } else {
        addMsg('cs', '核验未通过，请核对账号与密码后重试。', false);
      }
    };
  };
  let supBusy = false;
  /* UX-52 失败保留：已显示的我的气泡标「发送失败」并给重试钮（重试不重复加气泡）；
     选项类发送失败恢复选项；输入框回填沿用 P2-3。 */
  const send = async (text, pick, reuseEl) => {
    if (!current() || !token || supBusy) return false; supBusy = true;
    const sb = $('#sup-send', view), hb = $('#sup-human', view);
    if (sb) sb.disabled = true; if (hb) hb.disabled = true;
    const picksBefore = lastPicks;
    let myEl = reuseEl || null;
    const markFail = () => {
      if (myEl && text) {
        const f = document.createElement('div'); f.className = 'sup-fail';
        f.innerHTML = '<span>发送失败</span> <button type="button" class="btn sm grey">重新发送</button>';
        f.querySelector('button').onclick = () => send(text, null, myEl);
        myEl.appendChild(f);
      }
      if (pick && picksBefore) setPicks(picksBefore);
    };
    try {
      const picksBox = $('#supPicks', view); if (picksBox) picksBox.innerHTML = '';
      if (text && !myEl) myEl = addMsg('me', text, true);
      if (myEl) { const old = myEl.querySelector('.sup-fail'); if (old) old.remove(); }
      const r = await api('/support/api/message', { method: 'POST', json: { session: token, text: text || undefined, pick: pick || undefined } });
      if (!current()) return false;
      const replies = r.json?.replies;
      if (r.status === 200 && r.json?.ok === true && Array.isArray(replies) && replies.length &&
          replies.every(x => typeof x === 'string' ? x.trim() : x && typeof x.text === 'string' && x.text.trim())) {
        renderReplies(replies);
        return true;
      }
      addMsg('cs', (r.json?.ok === false && r.json.msg) || '未收到有效客服答复，请稍后重试或转人工。', false);
      markFail();
      return false;   // WEB244 7246e0d P2-3 调用方据此回填输入
    } catch (e) {
      addMsg('cs', '客服暂时不可用，请稍后再试；也可以留下问题转人工处理。', false);
      markFail();
      return false;
    } finally { supBusy = false; if (sb) sb.disabled = false; if (hb) hb.disabled = false; }
  };
  const sess = await api('/support/api/session', { method: 'POST', json: {} });
  if (!current()) return;
  msgs.innerHTML = '';
  if (sess.status === 200 && sess.json?.ok === true && typeof sess.json.session === 'string' && sess.json.session.trim()) {
    token = sess.json.session;
    const w = sess.json.welcome;
    addMsg('cs', typeof w === 'string' ? w : (w && w.text) || '您好，我是 QFRemote 智能客服。软件使用、密钥、积分、订单、换绑与申诉问题都可以问我；日常问题也可以聊。', false);
    if (w && w.picks) setPicks(w.picks);
  } else {
    msgs.setAttribute('data-session-unavailable', '');
    addMsg('cs', opts.guest && view.id === 'authTools' ? '客服暂未连接。请稍后再次点击“智能客服”重试，已输入的问题会保留。' : '客服会话建立失败，请稍后重新进入本页。', false);
    $('#sup-send', view).disabled = true;
    $('#sup-human', view).disabled = true;
  }
  const draftKey = draftOwner ? await supportDraftKey(draftOwner) : '';
  if (!draftCurrent()) return;
  const ownsDraft = () => !!draftKey && draftCurrent();
  let draftRevision = 0;
  function rememberDraft() {
    if (!ownsDraft()) return;
    try {
      if (supIn.value) sessionStorage.setItem(draftKey, supIn.value);
      else sessionStorage.removeItem(draftKey);
    } catch (_) { /* 屏蔽存储不影响当前输入 */ }
  }
  if (ownsDraft()) {
    if (supIn.value) rememberDraft();
    else {
      try { supIn.value = sessionStorage.getItem(draftKey) || ''; } catch (_) {}
    }
  }
  supIn.addEventListener('input', () => { ++draftRevision; rememberDraft(); });
  $('#sup-send', view).onclick = async () => {
    if (supBusy || !draftCurrent()) return;
    const raw = supIn.value, text = raw.trim(), revision = draftRevision;
    if (!text) return;
    supIn.value = '';
    const ok = await send(text);
    if (!draftCurrent() || draftRevision !== revision || supIn.value) return;
    if (ok && ownsDraft()) {
      try { if (sessionStorage.getItem(draftKey) === raw) sessionStorage.removeItem(draftKey); } catch (_) {}
    }
    if (!ok) { supIn.value = raw; rememberDraft(); supIn.focus(); }
  };
  supIn.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.repeat || composing || e.isComposing || e.keyCode === 229 || e.key !== 'Enter') return;
    e.preventDefault();
    $('#sup-send', view).click();
  });
  $('#sup-human', view).onclick = () => send('转人工');
};

/* ================= 购买与订单（N-1 截图审核付款，决策 #44 抽屉式 / #45 小字） ================= */
const PLANS = [
  { id: 'd1', name: '1 日套餐', price: 2, amt: '2', desc: '自激活起 24 小时有效' },
  { id: 'd7', name: '7 日套餐', price: 6, amt: '6', desc: '自激活起 168 小时有效' },
  { id: 'd30', name: '30 日套餐', price: 9.9, amt: '9.9', desc: '自激活起 720 小时有效' },
  { id: 'pro1', name: 'Pro 1 日', price: 2, amt: '2', desc: 'Pro 设备名额不限，自生效起 24 小时' },
  { id: 'pro7', name: 'Pro 7 日', price: 6, amt: '6', desc: 'Pro 设备名额不限，自生效起 168 小时' },
  { id: 'pro30', name: 'Pro 30 日', price: 18, amt: '18', desc: 'Pro 设备名额不限，自生效起 720 小时；不售永久 Pro' }
];
function fmtSecText(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
}
function payCardUrl(method, amt) { return '/license/pay-cards/pay-' + method + '-' + amt + '.png'; }
function localPayCard(method, amt) { const a = /^[0-9]+(\.[0-9]+)?$/.test(String(amt)) ? String(amt) : ''; return 'assets/pay-' + safePayMethod(method) + '-' + a + '.png'; }
function methodName(m) { return m === 'alipay' ? '支付宝' : (m === 'wechat' ? '微信支付' : '支付方式待确认'); }
function safePayMethod(m) { return m === 'alipay' ? 'alipay' : 'wechat'; }
function fmtAmt(v) { const n = Number(v); return isFinite(n) && v !== '' && v != null ? String(n) : '—'; }
/* 收款码放大层（2026-10-26 站长令）：复用站内弹窗层——点任意处、关闭钮、ESC 均可收起；
   纯展示，不触碰订单状态与支付倒计时。支付方式由展开区顶部页签（[data-method]）切换
   （#47 定版结构），下方只独立展示选中方式的一张收款卡，放大热区（.qrzoom）与页签互不干扰。 */
function openQrZoom(o) {
  const amt = String(o.amt == null ? '' : o.amt);
  const fb = /^[0-9.]+$/.test(amt) ? localPayCard(o.method, amt) : '';
  const inst = showModal(methodName(o.method), `
    <div class="qrzoom-box">
      <img class="qrzoom-img" src="${esc(o.url || fb)}" alt="${esc(methodName(o.method))}收款码"${fb ? ` onerror="this.onerror=null;this.src='${fb}'"` : ''}>
      <p class="qrzoom-meta">${esc(o.planName || '')} · ¥${esc(fmtAmt(amt))}</p>
      <p class="qrzoom-tip">金额已由收款码锁定，无需修改。点击任意处关闭。</p>
    </div>`, [{ label: '关闭', primary: true }]);
  if (inst && inst.mask) inst.mask.addEventListener('click', () => inst.close()); // WR02 只关二维码层
}
/* 订单视图模型统一：只用 N-1 回的字段（id/plan/planName/amount/method/status/
   statusText/payDeadline/remainingSec/canCancel/canContinue/canSubmit/canDelete/
   createdAt/submittedAt/orderNo/keyId），不编造字段。 */
/* UX-54 状态文案：服务端 statusText 优先；缺失时按状态码中文映射，
   未知状态显示「状态确认中」，绝不把英文状态码直接给用户看。 */
const ORDER_STATUS_TEXT = { pending_pay: '待支付', reviewing: '审核中', completed: '已完成', rejected: '审核未通过', cancelled: '已取消', expired: '已过期' };
function orderStatusText(o) {
  if (!o) return '状态确认中';
  if (o.statusText) return o.statusText;
  return ORDER_STATUS_TEXT[o.status] || '状态确认中';
}
function orderPill(o) {
  const cls = (o.status === 'completed' || o.canViewKey) ? 'ok' : (o.status === 'pending_pay' ? 'warn' : (o.status === 'reviewing' ? 'brand' : (o.status === 'rejected' || o.status === 'expired' ? 'err' : 'off')));
  return `<span class="pill ${cls}">${esc(orderStatusText(o))}</span>`;
}

// R-015 / W-037: submission and even provisional delivery at review stage 2
// are NOT completed purchases. Remember only orders submitted in this tab;
// a historical order list must not generate surprise dialogs. No polling or
// extra order API, no raw account, payment details or keys in web storage.
const manualPromptMemory = new Map();
async function receiptForManual(order, submitted, gen, anchor) {
  if (!order || !order.id || gen !== S.sessGen || !S.user || S.auth !== 'in' || BanLock.active()) return;
  const user = S.user;
  const ref = JSON.stringify([user, String(order.id)]);
  let key = '';
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ref));
    key = 'qf-manual:' + Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2,'0')).join('');
  } catch (e) {} // Storage-free in-memory fallback, never save an unhashed ref.
  if (gen !== S.sessGen || S.user !== user || S.auth !== 'in' || BanLock.active()) return;
  const id = key || ref;
  let state = manualPromptMemory.get(id);
  if (!state && key) { try { state = sessionStorage.getItem(key); } catch (e) {} }
  if (state === 'shown' || (!submitted && state !== 'waiting')) return;
  const save = value => {
    if (value) manualPromptMemory.set(id, value); else manualPromptMemory.delete(id);
    if (key) try { if (value) sessionStorage.setItem(key,value); else sessionStorage.removeItem(key); } catch (e) {}
  };
  if (['cancelled','rejected','expired'].includes(order.status)) { save(null); return; }
  if (submitted && !state) save('waiting');
  if (order.status !== 'completed' || !anchor.isConnected || QFHooks.isRestrictedEntry() ||
      document.querySelector('#modalRoot .mask') || $('#shellRoot').hidden) return;
  confirmModal('是否下载API说明书？', '您可以自行阅读，或交给可操作 AI 参考。', '下载', () => {
    if (gen === S.sessGen && S.user === user && !QFHooks.isRestrictedEntry()) downloadApiManual();
  });
  save('shown');
}

Views.purchase = async function (view, param, _s, opts) {
  opts = opts || {};
  const guest = !!opts.guest || S.auth !== 'in';
  const ownerGen = S.sessGen;
  const orderAction = opts.restricted ? '' : '<button class="btn sm ghost" data-act="orders">查看我的订单</button>';
  const hasPerm = !guest && S.license && /永久/.test(S.license.planName || '');
  // 叠加语境红字提示（站长 2026-10-26 亲令，文案终版逐字）：已激活时效套餐
  // （非试用、非永久、keyExpiresMs 已落点）才显示，位置＝「我的订单」按钮正下方。
  const stackNote = (!opts.restricted && !guest && !hasPerm && S.license && S.license.keyPlan !== 'permanent' && S.license.keyExpiresMs && !/试用/.test(S.license.planName || ''))
    ? '<p class="text-navy fs-13x5 mb-14">购买叠加的用户，购买后请到我的账户中兑换叠加套餐</p>' : '';
  let expanded = null;                 // 当前展开的套餐 id（单开）
  let selectionGen = 0;                // WEB244 e5d8f54 B02：用户选择代次，继续支付旧回包不得抢占新选择
  const byPlan = {};                   // planId -> { order, pay }
  const ensureOrderFlights = {};       // 批A-W3-F1：planId -> true（建单在飞守卫，防收起再展开重复建单）
  const guestMethod = {};              // 游客态各套餐选中的支付方式（页签切换仅换展示，无订单）
  let timer = null;
  const stopTimer = () => { if (timer) { clearInterval(timer); timer = null; } };

  view.innerHTML = `${opts.guest ? '' : '<h1 class="pt">购买密钥</h1><p class="psub">普通会员合同名额为 2 台电脑和合计 2 台移动设备（Android、iPhone、iPad）；Pro 会员设备绑定名额不限。Pro 到期后，普通会员仍在有效期内才可继续使用普通权益。超额设备暂停访问，不删除设备记录。权益恢复后也要重新核对设备。2000 积分可兑换 7 天 Pro。激活符合条件的付费密钥后方可使用网页版；Pro 身份本身不代表网页版资格。展开套餐后点击购买，付款后提交账单截图等待审核。</p>'}
    ${guest || opts.restricted ? '' : '<p class="mb-14"><button class="btn sm ghost" id="pur-orders">我的订单</button></p>'}
    ${stackNote}
    <p class="text-sub fs-13 mb-14">永久套餐已下架，不能新购。已有的永久套餐仍按原记录生效。</p>
    <div class="planlist" id="purList">${PLANS.map(p => {
      return `<div class="planitem" data-planitem="${p.id}">
        <button class="planhead" data-plan="${p.id}" aria-expanded="false">
          <span><b>${esc(p.name)}</b><small>${esc(p.desc)}</small></span>
          <span class="planprice">¥${esc(p.amt)}</span><span class="chev">${ic('chevR')}</span>
        </button>
        <div class="drawerpay" data-drawer="${p.id}" hidden></div>
      </div>`;
    }).join('')}</div>
    <div class="note blue mt-16">${opts.restricted ? '待支付订单保留 15 分钟。请保留本站订单号，请勿重复付款；提交后等待核对，可重新检查网页版资格或联系智能客服。' : guest ? '登录后才能创建订单和查看支付进度。仅查看套餐不会产生订单或付款。' : '待支付订单保留 15 分钟，超时自动取消；可在「我的订单」中继续支付或手动取消。付款信息提交成功后，系统将自动核对订单和支付凭证。能够确认到账的订单将自动通过并发放密钥；暂时无法确认的订单会进入人工核对，您可以在“我的订单”中查看最新进度，无需重复提交。确认到账并发放密钥后可在「我的订单」查看并复制密钥，粘贴激活后即可使用。'}</div>`;
  const list = $('#purList', view);
  const alive = () => ownerGen === S.sessGen && list.isConnected && !BanLock.active() &&
    (opts.restricted ? !$('#authRoot').hidden : guest || !$('#shellRoot').hidden);
  const ordersBtn = $('#pur-orders', view);
  if (ordersBtn) ordersBtn.onclick = () => navigate('orders');

  function drawerEl(planId) { return view.querySelector('[data-drawer="' + planId + '"]'); }
  function paintHeads() {
    view.querySelectorAll('[data-planitem]').forEach(it => {
      const pid = it.getAttribute('data-planitem');
      it.classList.toggle('open', pid === expanded);
      const head = it.querySelector('[data-plan]');
      if (head) head.setAttribute('aria-expanded', pid === expanded ? 'true' : 'false');
      const dr = it.querySelector('[data-drawer]');
      if (dr) dr.hidden = pid !== expanded;
    });
  }
  function closeGuestDrawer(planId) {
    if (!guest || !alive() || expanded !== planId) return;
    expanded = null;
    stopTimer();
    paintHeads();
    list.querySelector('[data-plan="' + planId + '"]')?.focus();
  }
  if (guest) list.addEventListener('keydown', event => {
    if (!isGuestPreviewEscape(event) || !expanded || !alive()) return;
    if (event.target.closest('[data-planitem]')?.getAttribute('data-planitem') !== expanded) return;
    event.preventDefault();
    event.stopPropagation();
    closeGuestDrawer(expanded);
  });
  function startTimer(planId, deadlineMs) {
    stopTimer();
    if (!Number.isFinite(deadlineMs)) return; // WEB244 e5d8f54 B03：无效期限不建计时器
    const tick = () => {
      const el = view.querySelector('[data-cd="' + planId + '"]');
      if (!el || !el.isConnected || expanded !== planId) { stopTimer(); return false; }
      const left = Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));
      el.textContent = fmtSecText(left);
      if (left <= 0) {
        stopTimer();
        const st = byPlan[planId];
        if (st && st.order && st.order.status === 'pending_pay') {
          st.order = Object.assign({}, st.order, { status: 'expired', statusText: '已过期', remainingSec: 0 });
          renderDrawer(planId);
          toast('订单已过期，请重新展开套餐创建新订单。', 'warn');
        }
        return false; // B03：已到期，不再调度
      }
      return true;
    };
    // B03：先首 tick 判定，仍需倒计时才建 interval——初始已到期/无节点时不留多余 interval。
    if (tick()) timer = setInterval(tick, 1000);
  }

  function renderDrawer(planId) {
    const dr = drawerEl(planId); if (!dr) return;
    const plan = PLANS.find(x => x.id === planId);
    if (guest) {
      dr.innerHTML = `<div class="note warn" style="margin:0">购买前请先登录，登录后订单会绑定到您的账号再付款。没有账号可以先注册（3 天免费试用以发放回执为准）。游客直接扫码付款无法绑定订单，请勿付款。</div>
        <div class="drawerops"><button class="btn" data-act="guest-login">去登录</button><button class="btn grey" data-act="leave">取消</button></div><div data-out></div>`;
      const gl = dr.querySelector('[data-act="guest-login"]'); if (gl) gl.onclick = () => {
        if (!alive()) return;
        if (typeof opts.onGuestLogin === 'function') opts.onGuestLogin();
        else { showAuth('login'); $('#li-user').focus(); }
      };
      bindDrawerOps(planId);
      return;
    }
    const st = byPlan[planId];
    if (!st) {
      // UX-52（移植自 2.4.4 260ce7b）：展开只看信息，明确点「购买」才创建订单
      if (ensureOrderFlights[planId]) { dr.innerHTML = '<div class="skel sk-h60"></div><p class="ordnote" style="color:var(--sub)">正在创建订单…</p>'; return; }
      dr.innerHTML = `<div class="note blue m-0-0-10"><b>${esc(plan.name)}</b> · ¥${esc(plan.amt)} · ${esc(plan.desc)}。点击购买后创建订单（保留 15 分钟），再扫码付款并提交账单截图审核。仅展开查看不会创建订单。</div>
        <div class="drawerops"><button class="btn" data-act="buy">购买${esc(plan.name)}</button><button class="btn grey" data-act="leave">收起</button></div>`;
      const buyBtn = dr.querySelector('[data-act="buy"]');
      if (buyBtn) buyBtn.onclick = () => { buyBtn.disabled = true; buyBtn.textContent = '正在创建订单…'; ensureOrder(planId); };
      bindDrawerOps(planId);
      return;
    }
    if (st.error) {
      dr.innerHTML = `<div class="note err m-0">${esc(st.error)}</div>
        <div class="drawerops"><button class="btn" data-act="buy-retry">重新购买</button><button class="btn grey" data-act="leave">取消</button></div>`;
      const rb = dr.querySelector('[data-act="buy-retry"]');
      if (rb) rb.onclick = () => { delete byPlan[planId]; ensureOrder(planId); };
      bindDrawerOps(planId);
      return;
    }
    const o = st.order, pay = st.pay || {};
    /* 第二批：重绘前保存订单号输入与提交区展开态，切换支付方式不清空表单 */
    const prevOno = dr.querySelector('[data-ono]');
    if (prevOno && prevOno.value) st._onoDraft = prevOno.value;
    const prevSub = dr.querySelector('[data-submit]');
    if (prevSub && !prevSub.hidden) st._submitOpen = true;
    // R-W19（2026-11-15）：amt/curMethod 为服务端值，进 HTML/JS 上下文前须校验——
    // amt 只许数字与小数点（与 openQrZoom 同口径），非法时回落静态套餐价；
    // curMethod 只许 wechat/alipay，其余一律回落 wechat（与 methodName 口径一致）。
    // 校验后两值只含 [a-z0-9.]，下方 data-zoom 与 onerror 内插即安全。
    const rawAmt = String(o.amount != null ? o.amount : plan.amt);
    const amt = /^[0-9.]+$/.test(rawAmt) ? rawAmt : String(plan.amt);
    const curMethod = (o.method || pay.method) === 'alipay' ? 'alipay' : 'wechat';
    const wxUrl = curMethod === 'wechat' ? (pay.cardUrl || payCardUrl('wechat', amt)) : (pay.otherCardUrl || payCardUrl('wechat', amt));
    const aliUrl = curMethod === 'alipay' ? (pay.cardUrl || payCardUrl('alipay', amt)) : (pay.otherCardUrl || payCardUrl('alipay', amt));
    const curUrl = curMethod === 'wechat' ? wxUrl : aliUrl;
    if (o.status === 'reviewing') {
      dr.innerHTML = `<div class="note blue m-0-0-10">${opts.restricted ? '已提交，正在核对。请保留本站订单号，勿重复付款。如有疑问请联系智能客服。' : '已提交，正在核对。确认到账并发放密钥后，可在「我的订单」查看并复制密钥，粘贴激活后即可使用。'}</div>
        <div class="tblwrap"><table><tr><th>本站订单</th><td>${esc(o.id)}</td></tr><tr><th>套餐</th><td>${esc(o.planName || plan.name)} · ¥${esc(amt)}</td></tr><tr><th>状态</th><td>${orderPill(o)}</td></tr></table></div>
        <div class="drawerops"><button class="btn grey" data-act="leave">收起</button>${orderAction}</div>`;
      bindDrawerOps(planId);
      return;
    }
    if (o.status !== 'pending_pay') {
      const stNote = { completed: opts.restricted ? '订单已完成，请重新检查网页版资格。如有疑问请联系智能客服。' : '订单已完成，密钥已发放，可在「我的订单」查看。', cancelled: '订单已取消，如需购买请重新下单。', rejected: '审核未通过，如有疑问请联系智能客服处理；请勿重复付款。', expired: '订单已过期，请勿再扫码付款；如需购买请重新下单。' }[o.status] || ('该订单当前状态：' + orderStatusText(o) + (opts.restricted ? '，如需帮助请联系智能客服。' : '，请在「我的订单」查看最新进度。'));
      dr.innerHTML = `<div class="note ${o.status === 'rejected' || o.status === 'expired' ? 'err' : 'blue'} m-0-0-10">${esc(stNote)}</div>
        <div class="drawerops"><button class="btn grey" data-act="leave">收起</button>${orderAction}</div>`;
      bindDrawerOps(planId);
      return;
    }
    const deadline = o.payDeadline || (Date.now() + (Number(o.remainingSec) || 0) * 1000);
    if (deadline <= Date.now()) {
      dr.innerHTML = `<div class="note err" style="margin:0 0 10px">该订单已过期，二维码与提交已停用。请收起后重新展开套餐创建新订单，不要再扫码付款。</div>
        <div class="drawerops"><button class="btn grey" data-act="leave">收起</button>${orderAction}</div>`;
      bindDrawerOps(planId);
      return;
    }
    dr.innerHTML = `
      <p class="text-sub fs-13x5 mb-4">本站订单：${esc(o.id)} · ${orderPill(o)} · 剩余支付时间：<b data-cd="${planId}">${fmtSecText(o.remainingSec)}</b></p>
      <p class="text-sub fs-13x5 mb-12">请扫码付款 <b class="text-navy">¥${esc(fmtAmt(amt))}</b>，金额已由收款码锁定，无需修改。在上方选择微信支付或支付宝，下方只显示对应的收款码；切换支付方式沿用原订单与剩余时间。点击二维码可放大查看。</p>
      <div class="paytabs"><button class="paytab ${curMethod === 'wechat' ? 'on' : ''}" data-method="wechat">微信支付</button><button class="paytab ${curMethod === 'alipay' ? 'on' : ''}" data-method="alipay">支付宝</button></div>
      <div class="paycard single"><div class="qrzoom" data-zoom="${curMethod}" data-zoomurl="${esc(curUrl)}"><img src="${esc(curUrl)}" alt="${esc(methodName(curMethod))}收款码" onerror="this.onerror=null;this.src='${localPayCard(curMethod, amt)}'"><p class="qrzoom-hint">点击二维码放大</p></div><p>¥${esc(fmtAmt(amt))} · 当前支付方式：${esc(methodName(curMethod))}</p></div>
      <div class="drawerops"><button class="btn" data-act="paid">支付成功</button><button class="btn grey" data-act="leave">取消</button></div>
      <div data-out></div>
      <div data-submit hidden>
        <h3 class="text-navy m-16-0-6">提交付款截图</h3>
        <p class="text-sub fs-13x5 mb-12">请上传付款账单详情截图。<b class="text-navy">截图必须露出完整订单号</b>，并填写截图中的订单号。一个订单号只能兑换一把密钥。</p>
        <img class="pay-example" src="${esc(pay.exampleUrl || '/license/assets/pay-example.jpg')}" alt="账单详情截图示例" onerror="this.style.display='none'">
        <div class="field"><label>订单号</label><input data-ono maxlength="64" placeholder="请填写截图中的完整订单号"></div>
        <div class="field"><label>账单详情截图（JPG / PNG，不超过 12 MB）</label><input type="file" data-shot accept="image/jpeg,image/png" class="filepick" id="payShot-${planId}"><label for="payShot-${planId}" class="btn sm ghost">选择截图</label></div>
        <div class="m-2-0-10" data-ocr hidden></div>
        <button class="btn block" data-act="submit">提交审核</button>
        <div class="mt-12" data-subout></div>
      </div>`;
    bindDrawerOps(planId);
    if (st._onoDraft) { const oe = dr.querySelector('[data-ono]'); if (oe) oe.value = st._onoDraft; }
    if (st._submitOpen) { const sb2 = dr.querySelector('[data-submit]'); if (sb2) sb2.hidden = false; }
    startTimer(planId, deadline);
  }

  function bindDrawerOps(planId) {
    const dr = drawerEl(planId); if (!dr) return;
    // 截图订单号自动识别（选图即触发，仅回填、不拦提交；失败静默回落手输。文案 WEB-0398~0403）
    const ocrFileEl = dr.querySelector('[data-shot]');
    const ocrOnoEl = dr.querySelector('[data-ono]');
    const ocrBox = dr.querySelector('[data-ocr]');
    let ocrInvalidate = null; // 门一 S9：提交动作经此作废在飞识别（下方提交分支调用）
    if (ocrFileEl && ocrOnoEl && ocrBox && !guest) {
      let ocrSeq = 0;
      let ocrTimer = null;
      const OCR_TIMEOUT_MS = 14000; // 门一 D5：客户端本地超时（13–15s 档），超时置未认出文案并作废在飞响应
      const normOno = (s) => String(s == null ? '' : s).normalize('NFKC').replace(/\s+/g, ''); // 门一 S8：与服务端 A12 同口径（NFKC＋去空白）后再比较
      const ocrHint = (t) => { ocrBox.hidden = false; ocrBox.innerHTML = `<p class="text-sub fs-13 m-0">${esc(t)}</p>`; };
      const ocrClearTimer = () => { if (ocrTimer) { clearTimeout(ocrTimer); ocrTimer = null; } };
      ocrInvalidate = () => { ocrSeq++; ocrClearTimer(); ocrBox.hidden = true; ocrBox.innerHTML = ''; };
      ocrFileEl.addEventListener('change', async () => {
        const my = ++ocrSeq;
        ocrClearTimer();
        const f = ocrFileEl.files ? ocrFileEl.files[0] : null;
        const st = byPlan[planId];
        if (!f || !st || !st.order) { ocrBox.hidden = true; ocrBox.innerHTML = ''; return; }
        ocrHint('正在识别订单号…');
        ocrTimer = setTimeout(() => {
          ocrTimer = null;
          if (my !== ocrSeq) return;
          ocrSeq++; // 本地超时作废在飞：迟到响应不得再回填
          ocrHint('未能识别订单号，请手动填写。');
        }, OCR_TIMEOUT_MS);
        let j = null;
        try {
          const b64 = await readFileBase64(f);
          if (!alive() || my !== ocrSeq) return;
          const r = await api('/license/api/pay/orders/' + encodeURIComponent(st.order.id) + '/recognize', { method: 'POST', json: { imageBase64: b64 } });
          j = r && r.json ? r.json : null;
        } catch (e) { j = null; }
        if (my !== ocrSeq) return; // 已重选图/已提交/已超时，旧响应作废
        ocrClearTimer();
        if (j && j.ok === false && j.code === 'PAYLOAD_TOO_LARGE') {
          // 门一 D3：超限单独同句提示（与提交侧同文案），不走静默回落；其余 ok:false 码维持静默
          ocrHint(j.msg || '截图文件过大，请上传不超过 12 MB 的 JPG 或 PNG 图片。');
        } else if (j && j.ok && j.found && j.orderNo) {
          const cur = ocrOnoEl.value;
          if (!normOno(cur)) { ocrOnoEl.value = j.orderNo; ocrHint('已自动识别订单号，请核对无误后提交。'); }
          else if (normOno(cur) === j.orderNo) { ocrHint('识别结果与您填写的订单号一致。'); }
          else {
            ocrBox.hidden = false;
            ocrBox.innerHTML = `<p class="text-sub fs-13 mb-8">您填写的订单号与识别结果不一致。</p><button type="button" class="btn sm ghost" data-ocruse>识别到订单号（尾号 ${esc(j.tail4 || String(j.orderNo).slice(-4))}），点击使用识别结果</button>`;
            const useBtn = ocrBox.querySelector('[data-ocruse]');
            if (useBtn) useBtn.onclick = () => { ocrOnoEl.value = j.orderNo; ocrHint('已自动识别订单号，请核对无误后提交。'); };
          }
        } else { ocrHint('未能识别订单号，请手动填写。'); }
      });
    }
    dr.querySelectorAll('[data-zoom]').forEach(z => {
      z.onclick = (e) => {
        e.stopPropagation(); // 放大热区与卡片切换热区分离：点码只放大，不触发支付方式切换
        const plan = PLANS.find(x => x.id === planId);
        const st = byPlan[planId];
        const amt = (!guest && st && st.order && st.order.amount != null) ? String(st.order.amount) : (plan ? plan.amt : '');
        openQrZoom({ method: z.getAttribute('data-zoom'), url: z.getAttribute('data-zoomurl'), planName: plan ? plan.name : '', amt });
      };
    });
    dr.querySelectorAll('[data-gmethod]').forEach(t => {
      t.onclick = () => { // 游客态页签：仅切换展示的收款卡，无订单、不走 continue
        const m = t.getAttribute('data-gmethod');
        if ((guestMethod[planId] || 'wechat') !== m) { guestMethod[planId] = m; renderDrawer(planId); }
      };
    });
    dr.querySelectorAll('[data-method]').forEach(tab => {
      tab.onclick = async () => {
        if (guest) return;
        const st = byPlan[planId]; if (!st || !st.order) return;
        if (st._submitting) { toast('正在提交审核，请稍候再切换支付方式。', 'warn'); return; }
        const m = tab.getAttribute('data-method');
        if (m === st.order.method) return;
        const mySeq = (st._methodSeq = (st._methodSeq || 0) + 1);
        dr.querySelectorAll('[data-method]').forEach(t => { t.disabled = true; });
        const r = await api('/license/api/pay/orders/' + encodeURIComponent(st.order.id) + '/continue', { method: 'POST', json: { method: m } });
        if (mySeq !== st._methodSeq) return; // 旧响应作废，不覆盖新选择
        if (r.json && r.json.ok && r.json.pay) { st.pay = r.json.pay; st.order = Object.assign({}, st.order, { method: r.json.pay.method, remainingSec: r.json.pay.remainingSec, payDeadline: Date.now() + (Number(r.json.pay.remainingSec) || 0) * 1000 }); renderDrawer(planId); }
        else { dr.querySelectorAll('[data-method]').forEach(t => { t.disabled = false; }); toast(apiErrText(r, '切换支付方式失败，请稍后再试。'), 'err'); }
      };
    });
    // buy / retry / sign-in already own their listeners. A blanket
    // [data-act] assignment here silently disabled all three.
    dr.querySelectorAll('[data-act="orders"],[data-act="leave"],[data-act="paid"],[data-act="submit"]').forEach(el => {
      el.onclick = async () => {
        const act = el.getAttribute('data-act');
        const out = dr.querySelector('[data-out]');
        if (!alive()) return;
        if (act === 'orders' && !opts.restricted) { navigate('orders'); return; }
        if (act === 'leave') {
          if (guest) { closeGuestDrawer(planId); return; }
          expanded = null; stopTimer(); paintHeads();
          const current = byPlan[planId];
          if (!guest && current && current.order && current.order.status === 'pending_pay') {
            toast(opts.restricted ? '待支付订单已保留，请在 15 分钟内展开原套餐继续。' : '订单已保留为待支付，请在 15 分钟内于「我的订单」继续支付或手动取消。', 'info');
          }
          return;
        }
        if (act === 'paid') {
          if (guest || S.auth !== 'in') { if (out) out.innerHTML = '<div class="note warn mt-12">下单前请先登录；没有账号可以先注册（3 天免费试用以发放回执为准）。</div>'; return; }
          const sub = dr.querySelector('[data-submit]');
          if (sub) { sub.hidden = false; sub.style.scrollMarginTop = '132px'; sub.scrollIntoView({ behavior: uxScrollBehavior(), block: 'start' }); }
          return;
        }
        if (act === 'submit') {
          const st0 = byPlan[planId];
          if (st0 && st0._submitting) return;
          if (st0 && st0.order && st0.order.payDeadline && st0.order.payDeadline <= Date.now()) { toast('订单已过期，不能再提交，请重新创建订单。', 'err'); renderDrawer(planId); return; }
          if (ocrInvalidate) ocrInvalidate(); // 门一 S9：提交后在飞识别一律作废，迟到响应不得回填
          const subout = dr.querySelector('[data-subout]');
          const onoEl = dr.querySelector('[data-ono]');
          const fileEl = dr.querySelector('[data-shot]');
          const ono = onoEl ? onoEl.value.trim() : '';
          const f = fileEl && fileEl.files ? fileEl.files[0] : null;
          const fail = m => { if (subout) subout.innerHTML = `<div class="note err m-0">${esc(m)}</div>`; };
          if (!ono) return fail('请填写订单号。');
          if (!f) return fail('请选择账单详情截图。');
          if (f.size > 12 * 1024 * 1024) return fail('截图文件过大，请上传不超过 12 MB 的 JPG 或 PNG 图片。');
          /* F-06：提交前先守卫订单对象——旧写法里 st/st.order 为 undefined 时抛 TypeError，
             会被 catch 误报成“截图读取失败”。与 :4461 另一分支的守卫同口径。 */
          const st = byPlan[planId]; if (!st || !st.order) return fail('订单信息缺失，请重新进入。');
          el.disabled = true; el.textContent = '提交中…';
          if (st) st._submitting = true;
          try {
            const b64 = await readFileBase64(f);
            if (!alive()) return;
            const r = await api('/license/api/pay/orders/' + encodeURIComponent(st.order.id) + '/submit', { method: 'POST', json: { orderNo: ono, imageBase64: b64 } });
            el.disabled = false; el.textContent = '提交审核'; if (st) st._submitting = false;
            if (!alive()) return;
            if (r.status === 200 && r.json && r.json.ok === true) {
              const reply = r.json.order;
              if (reply && String(reply.id) !== String(st.order.id)) {
                fail('返回的订单不一致，暂不能确认结果。请联系智能客服，不要重复付款。'); return;
              }
              st.order = reply || Object.assign({}, st.order, { status:'reviewing', statusText:'已提交，状态待确认' });
              stopTimer(); renderDrawer(planId);
              if (st.order.status === 'completed') toast('订单已完成。', 'ok');
              else if (st.order.status === 'reviewing') toast('已提交，正在审核。', 'info');
              receiptForManual(st.order, true, ownerGen, list).catch(() => {});
            }
            else fail(apiErrText(r, '提交失败，请稍后再试。'));
          } catch (e) { el.disabled = false; el.textContent = '提交审核'; const stc = byPlan[planId]; if (stc) stc._submitting = false; fail('截图读取失败，请重新选择文件后重试。'); }
        }
      };
    });
  }

  async function ensureOrder(planId) {
    if (!alive()) return;
    if (guest) { renderDrawer(planId); return; }
    if (byPlan[planId] && byPlan[planId].order) {
      const co = byPlan[planId].order;
      const expired = co.status === 'expired' || (co.status === 'pending_pay' && co.payDeadline && co.payDeadline <= Date.now());
      if (!expired) { renderDrawer(planId); return; }
      delete byPlan[planId]; // 缓存订单已过期：作废重建，不再展示旧二维码
    }
    if (ensureOrderFlights[planId]) { renderDrawer(planId); return; } // 批A-W3-F1：在飞期间重复进入只渲染加载态，不二次建单
    ensureOrderFlights[planId] = true;
    renderDrawer(planId); // 加载态（UX-52 flight 先置位，信息分支据此显创建中）
    try {
      const r = await api('/license/api/pay/orders', { method: 'POST', json: { plan: planId, method: 'wechat' } });
      if (!alive()) return;
      if (r.json && r.json.ok && r.json.order) byPlan[planId] = { order: r.json.order, pay: r.json.pay || null };
      else if (r.status === 401 || r.status === 403) byPlan[planId] = { error: '登录状态已失效，请重新登录后再购买。' };
      else byPlan[planId] = { error: apiErrText(r, '订单创建未成功，请稍后再试。') };
      if (expanded !== planId) return; // 用户已切换/收起，结果已缓存于 byPlan，重新展开直接用，不再重复建单
      renderDrawer(planId);
    } finally {
      delete ensureOrderFlights[planId];
    }
  }

  view.querySelectorAll('[data-plan]').forEach(el => {
    el.onclick = () => {
      const pid = el.getAttribute('data-plan');
      selectionGen++; // B02：每次展开/收起都推进代次
      if (expanded === pid) { expanded = null; stopTimer(); paintHeads(); return; }
      expanded = pid; stopTimer(); paintHeads(); // B03：切套餐先停旧计时器
      renderDrawer(pid); // UX-52：展开只看信息（访客收款码/已建订单/购买入口），不自动建单
    };
  });

  // 从「我的订单 · 继续支付」进入：param 为订单 id，先 continue 取支付数据再展开对应套餐
  if (param && !guest) {
    const myGen = selectionGen; // B02：记录发起时代次
    const r = await api('/license/api/pay/orders/' + encodeURIComponent(param) + '/continue', { method: 'POST', json: {} });
    if (!alive()) return;
    if (r.json && r.json.ok && r.json.pay) {
      const pay = r.json.pay;
      const planId = pay.plan;
      if (planId && PLANS.some(p => p.id === planId)) {
        byPlan[planId] = { order: { id: pay.orderId, plan: pay.plan, planName: pay.planName, amount: pay.amount, method: pay.method, status: pay.status || 'pending_pay', statusText: '待支付', remainingSec: pay.remainingSec, payDeadline: Date.now() + (Number(pay.remainingSec) || 0) * 1000, canCancel: true, canContinue: true, canSubmit: true, canDelete: false }, pay };
        if (myGen !== selectionGen || !view.isConnected) {
          // B02：等待期间用户已改选/收起或已离开本页——订单事实已缓存，
          // 不抢占当前选择、不重绘；用户展开该套餐或去「我的订单」仍可继续。
          if (view.isConnected) toast('继续支付的订单已就绪，可在「我的订单」中继续支付。', 'info');
        } else { expanded = planId; paintHeads(); renderDrawer(planId); }
      }
    } else if (r.json) toast(apiErrText(r, '该订单当前不能继续支付。'), 'warn');
    else toast('网络暂时不可用，请检查网络后重试。', 'err'); // 批A-W3-F3：网络失败（json 为空）不再静默
  }
};

Views.orders = async function (view, param, seq) {
  view.innerHTML = `<h1 class="pt">我的订单</h1><p class="psub">待支付订单可在 15 分钟内继续支付，超时自动取消；待审核订单不可取消或删除；已取消、已完成与审核未通过订单可以删除（仅删除您的显示，后台台账保留）。</p>
    <div id="ordList"><div class="card"><div class="skel sk-h52"></div></div></div>`;
  const ownerGen = S.sessGen;
  const box = $('#ordList', view);
  const r = await api('/license/api/pay/orders');
  if (ownerGen !== S.sessGen || !box.isConnected || QFHooks.isRestrictedEntry()) return;
  if (seq != null && seq !== renderSeq) return; // 扫表 S8：订单列表在飞期间已切页/重渲，旧账号订单不得画进新页面
  if (r.status === 401 || r.status === 403) {
    box.innerHTML = stateBox('登录状态已失效', '请重新登录后查看我的订单。', false);
    return;
  }
  if (r.networkError) { netFail(box, () => Views.orders(view), r); return; }
  const rows = r.json?.orders;
  const ids = new Set();
  const known = r.status === 200 && r.json?.ok === true && Array.isArray(rows) &&
    rows.every(o => {
      if (!o || typeof o.id !== 'string' || !o.id.trim() || o.id.trim() !== o.id || ids.has(o.id)) return false;
      ids.add(o.id);
      return true;
    });
  if (!known) {
    box.innerHTML = `<div class="card">${QFComponents.render('empty-state', {
      title:'订单暂时无法加载', sub:ERR_RECOVERY[errKind(r)] || '未收到可确认的订单列表，请稍后重新加载。',
      actions:[{label:'重新加载',attrs:{'data-retry':'1'}}]
    })}</div>`;
    bindRetry(box, () => Views.orders(view));
    return;
  }
  const orders = rows.map(o => {
    const supported = typeof o.status === 'string' && Object.hasOwn(ORDER_STATUS_TEXT, o.status);
    const pending = supported && o.status === 'pending_pay';
    const canViewKey = o.canViewKey === true && typeof o.keyStr === 'string' && !!o.keyStr.trim() &&
      (o.status === 'completed' || (o.status === 'reviewing' && o.stage === 2));
    const remainingSec = pending && Number.isSafeInteger(o.remainingSec) && o.remainingSec >= 0 ? o.remainingSec : null;
    const canDelete = supported && o.canDelete === true && ['completed','rejected','expired','cancelled'].includes(o.status);
    return { ...o, status: supported ? o.status : '', statusText: supported && typeof o.statusText === 'string' ? o.statusText : '',
      canViewKey, canCancel: pending && o.canCancel === true,
      canContinue: pending && o.canContinue === true && remainingSec > 0, canDelete, remainingSec };
  });
  if (r.status === 200) {
    for (const o of orders) {
      if (o && ['completed','rejected','expired','cancelled'].includes(o.status)) {
        receiptForManual(o, false, ownerGen, box).catch(() => {});
      }
    }
  }
  if (!orders.length) {
    box.innerHTML = `<div class="card">${QFComponents.render('empty-state', {
      title:'暂无订单', sub:'购买密钥后，订单将显示在这里。', actions:[{label:'去购买密钥',go:'purchase'}]
    })}</div>`;
    const g = $('[data-go]', box); if (g) g.onclick = () => navigate('purchase');
    return;
  }
  box.innerHTML = orders.map(o => `
    <div class="card" data-order="${esc(o.id)}">
      <div class="dev dev-flat">
        <span><b>${esc(o.planName || o.plan || '')}</b><small>本站订单：${esc(o.id)} · ${esc(methodName(o.method))} · 下单时间：${o.createdAt ? fmtDate(o.createdAt) : '—'}${o.orderNo ? ' · 账单订单号：' + esc(o.orderNo) : ''}</small></span>
        <span class="ops"><b class="text-navy">¥${esc(fmtAmt(o.amount))}</b> ${orderPill(o)}</span>
      </div>
      ${o.status === 'pending_pay' && o.remainingSec != null ? `<p class="ordnote" style="color:var(--sub)">剩余支付时间：<b data-ord-cd="${esc(o.id)}" data-left="${o.remainingSec}">${fmtSecText(o.remainingSec)}</b>（到期自动取消）</p>` :
        o.status === 'pending_pay' ? '<p class="ordnote">剩余支付时间未确认，请刷新后查看。若已付款，请勿重复付款。</p>' : ''}
      ${o.status === 'reviewing' && !o.canViewKey ? '<p class="ordnote" style="color:var(--sub)">正在核对，确认到账并发放密钥后可在此查看并复制密钥，粘贴激活后即可使用。待审核订单不可取消或删除。</p>' : ''}
      ${o.status === 'reviewing' && o.canViewKey && o.keyForm !== 'stacked' ? '<p class="ordnote">审核通过：密钥已发放到本账号。点下方「查看密钥」复制完整密钥，粘贴激活后开始使用；本站订单将在站长二审通过后转为已完成。</p>' : ''}
      ${o.status === 'reviewing' && o.canViewKey && o.keyForm === 'stacked' ? '<p class="ordnote">审核通过：本单为叠加购买，所购时长已并入你的密钥，无需再次激活；本站订单将在站长二审通过后转为已完成。</p>' : ''}
      ${o.status === 'completed' && o.keyForm !== 'stacked' ? '<p class="ordnote">已完成：密钥已发放到本账号，可在下方查看密钥，或在「我的」查看密钥状态。</p>' : ''}
      ${o.status === 'completed' && o.keyForm === 'stacked' ? '<p class="ordnote">已完成：本单为叠加购买，所购时长已并入你的密钥。可在下方查看既有密钥，或在「我的」查看密钥状态。</p>' : ''}
      ${o.canViewKey && o.keyForm === 'stacked' ? `<p class="ordnote" style="color:var(--sub)">本单为叠加购买，时长已并入你的密钥${o.keyMasked ? '（' + esc(o.keyMasked) + '）' : ''}${o.keyActivated && o.keyExpiresMs ? '，并入后到期时间：' + esc(fmtDate(o.keyExpiresMs)) : ''}${o.keyActivated === false ? '，该密钥尚未激活，激活时累计时长一并起算' : ''}。</p>` : ''}
      ${o.status === 'cancelled' ? '<p class="ordnote" style="color:var(--sub)">订单已取消，如需购买请重新下单。</p>' : ''}
      ${o.status === 'expired' ? '<p class="ordnote">订单已过期，请勿再扫码付款；如需购买请重新下单。</p>' : ''}
      ${o.status === 'rejected' ? '<p class="ordnote">审核未通过。如有疑问，请联系智能客服处理；请勿重复付款。</p>' : ''}
      <p class="flex-row mt-12">
        ${o.canContinue ? `<button class="btn sm" data-cont="${esc(o.id)}">继续支付</button>` : ''}
        ${o.canViewKey ? `<button class="btn sm" data-viewkey="${esc(o.id)}">查看密钥</button>` : ''}
        ${o.canCancel ? `<button class="btn sm grey" data-cancel="${esc(o.id)}">取消订单</button>` : ''}
        ${o.canDelete ? `<button class="btn sm danger" data-del="${esc(o.id)}">删除</button>` : ''}
      </p>
      ${o.canViewKey && o.keyStr && o.keyForm !== 'stacked' ? `<div id="ordkey-${esc(o.id)}" style="display:none"><div class="note ok m-0"><div class="text-sub fs-13 mb-6">本单密钥（完整串）</div><b class="keybox">${esc(o.keyStr)}</b><p class="mt-10"><button class="btn sm" data-copykey="${esc(o.id)}">复制密钥</button></p><p class="text-sub fs-12x5 mt-8">复制后到登录激活提示或「兑换 KEY」处粘贴即可激活，激活后开始计时。</p></div></div>` : ''}
      ${o.canViewKey && o.keyStr && o.keyForm === 'stacked' ? `<div id="ordkey-${esc(o.id)}" style="display:none"><div class="note ok m-0"><div class="text-sub fs-13 mb-6">既有密钥（完整串）</div><b class="keybox">${esc(o.keyStr)}</b><p class="mt-10"><button class="btn sm" data-copykey="${esc(o.id)}">复制密钥</button></p>${o.keyActivated ? '<p class="text-sub fs-12x5 mt-8">该密钥已激活，正在计时，无需再次粘贴激活。</p>' : '<p class="text-sub fs-12x5 mt-8">该密钥尚未激活。复制后到登录激活提示或「兑换 KEY」处粘贴激活，本单时长已并入，激活时一并起算。</p>'}</div></div>` : ''}
    </div>`).join('');
  box.querySelectorAll('[data-ord-cd]').forEach(el => {
    const expires = performance.now() + Number(el.dataset.left) * 1000;
    let timer;
    const tick = () => {
      if (!el.isConnected) { clearInterval(timer); return; }
      const left = Math.max(0, Math.ceil((expires - performance.now()) / 1000));
      el.textContent = fmtSecText(left);
      if (left) return;
      clearInterval(timer);
      const continueBtn = el.closest('[data-order]')?.querySelector('[data-cont]');
      if (continueBtn) continueBtn.disabled = true;
      const line = el.closest('p');
      if (line) line.textContent = '显示的支付时间已到，请刷新确认订单状态。若已付款，请勿重复付款。';
    };
    timer = setInterval(tick, 1000);
    tick();
  });
  box.querySelectorAll('[data-viewkey]').forEach(el => el.onclick = () => {
    const id = el.getAttribute('data-viewkey');
    const d = document.getElementById('ordkey-' + id);
    if (!d) return;
    const show = d.style.display === 'none';
    d.style.display = show ? 'block' : 'none';
    el.textContent = show ? '收起密钥' : '查看密钥';
  });
  box.querySelectorAll('[data-copykey]').forEach(el => el.onclick = async () => {
    const o = orders.find(x => String(x.id) === el.getAttribute('data-copykey'));
    if (!o || !o.keyStr) return;
    let okCopy = false;
    try { await navigator.clipboard.writeText(o.keyStr); okCopy = true; } catch (e) {}
    if (!okCopy) {
      const ta = document.createElement('textarea');
      ta.value = o.keyStr; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { okCopy = document.execCommand('copy'); } catch (e) {}
      ta.remove();
    }
    if (!okCopy) toast('复制失败，请展开密钥后长按手动复制。', 'warn');
    else if (o.keyForm === 'stacked' && o.keyActivated) toast('密钥已复制。该密钥已激活，无需再次粘贴激活。', 'ok');
    else toast('密钥已复制，去粘贴激活吧。', 'ok');
  });
  box.querySelectorAll('[data-cont]').forEach(el => el.onclick = () => navigate('purchase', el.getAttribute('data-cont')));
  box.querySelectorAll('[data-cancel]').forEach(el => el.onclick = () => {
    const id = el.getAttribute('data-cancel');
    const gen0 = S.sessGen; // 扫表 S8：确认框等待期间换账号，旧单取消请求不得发到新账号头上（modal 不随导航关闭，见 showModal）
    confirmModal('取消订单', '确定取消该订单？取消后不能恢复，需要购买时请重新下单。', '取消订单', async () => {
      if (gen0 !== S.sessGen) return;
      const rr = await api('/license/api/pay/orders/' + encodeURIComponent(id) + '/cancel', { method: 'POST', json: {} });
      if (gen0 !== S.sessGen) return;
      if (rr.json && rr.json.ok) { toast('订单已取消。', 'ok'); if (S.route.name==='orders') Views.orders(view); }
      else toast(apiErrText(rr, '取消失败，请稍后再试。'), 'err');
    });
  });
  box.querySelectorAll('[data-del]').forEach(el => el.onclick = () => {
    const id = el.getAttribute('data-del');
    const gen0 = S.sessGen; // 扫表 S8：同上，删除确认框亦然
    confirmModal('删除订单', '删除后该订单不再显示（后台台账保留）。确定删除？', '删除', async () => {
      if (gen0 !== S.sessGen) return;
      const rr = await api('/license/api/pay/orders/' + encodeURIComponent(id) + '/delete', { method: 'POST', json: {} });
      if (gen0 !== S.sessGen) return;
      if (rr.json && rr.json.ok) { toast('订单已删除。', 'ok'); if (S.route.name==='orders') Views.orders(view); }
      else toast(apiErrText(rr, '删除失败，请稍后再试。'), 'err');
    });
  });
};

/* ================= 积分与福利（N-2 签到 / 福利兑换 / 待兑换列表） =================
   字段口径以服务端实测为准（与 N-2 文档的差异已记入 PURCHASE-REPORT）：
   - /points/api/me：顶层 points/totalSeconds/displayText 来自 computeMe，
     earn 子对象含 balance/todayGranted/todayCap/checkinDone/usageSecToday/
     usageGrantedToday/deviceGrantedToday/nextPointInSec/ledger。
   - /points/api/checkin：成功回 {ok,balance,earn}（文档所列 todayGranted
     不在顶层、在 earn.todayGranted）；失败回 {ok:false,code,msg}。
   - /points/api/welfare：offers 项为 {plan,planName,cost}（文档写作 points，
     实测为 cost）；records 为扣分台账项 {at,kind,delta,balance,note}。 */
Views.points = async function (view) {
  const gen = S.sessGen; // WEB244 8222058
  view.innerHTML = `<h1 class="pt">QFRemote 积分商城</h1><p class="psub">积分由服务器计时，每日上限 10 分，账号与设备任一达到上限当日不再计分。</p>
    <div id="ptsBody"><div class="card"><div class="skel sk-h60"></div></div></div>`;
  const box = $('#ptsBody', view);
  const [r, wr, kr] = await Promise.all([api('/points/api/me'), api('/points/api/welfare'), api('/license/api/mykeys')]);
  if (gen !== S.sessGen || !box.isConnected) return;
  const ownRead = value => value.status === 200 && value.json?.ok === true;
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const objectRow = row => row && typeof row === 'object' && !Array.isArray(row);
  const j = r.json;
  if (r.status === 401 || r.status === 403) {
    S.points = null;
    box.innerHTML = stateBox('登录状态已失效', '请重新登录后查看积分与福利。', false); return;
  }
  if (!ownRead(r) || j.persisted === false || j.forceLogout === true || (j.user != null && j.user !== S.user)) {
    S.points = null;
    box.innerHTML = stateBox('积分服务暂时不可用', '请稍后重新加载。', true);
    bindRetry(box, () => Views.points(view)); return;
  }
  const earn = objectRow(j.earn) ? j.earn : {};
  // UX-56：字段缺失＝未知，保留真实的 0。
  // Neither string coercion nor a conflicting duplicate
  // balance can establish a readback. Only the current account owns this cache.
  const reportedBalances = [j.points, earn.balance].filter(value => value != null);
  const balance = reportedBalances.length && reportedBalances.every(value => count(value) && value === reportedBalances[0])
    ? reportedBalances[0] : null;
  S.points = balance == null ? null : {...j, balance, points:balance};
  const hours = count(j.totalSeconds) ? (j.totalSeconds / 3600).toFixed(1) : '—';
  const checkinDone = earn.checkinDone === true;
  const checkinKnown = typeof earn.checkinDone === 'boolean';
  const todayCap = count(earn.todayCap) ? earn.todayCap : null;
  const todayGranted = count(earn.todayGranted) && (todayCap == null || earn.todayGranted <= todayCap) ? earn.todayGranted : null;
  const nextPoint = count(earn.nextPointInSec) ? Math.ceil(earn.nextPointInSec / 60) : null;
  const isPending = key => key.canRedeem === true || key.activated === false || key.lifecycle === 'unactivated';
  const confirmKeyRow = key => {
    if (!objectRow(key) || typeof key.keyId !== 'string' || !key.keyId.trim() ||
        (key.canRedeem != null && typeof key.canRedeem !== 'boolean') ||
        (key.activated != null && typeof key.activated !== 'boolean') ||
        (key.lifecycle != null && (typeof key.lifecycle !== 'string' || !key.lifecycle.trim()))) return false;
    const receipts = [typeof key.canRedeem === 'boolean' ? key.canRedeem : null,
      typeof key.activated === 'boolean' ? !key.activated : null,
      typeof key.lifecycle === 'string' && key.lifecycle ? key.lifecycle === 'unactivated' : null].filter(value => value !== null);
    return receipts.length > 0 && receipts.every(value => value === receipts[0]);
  };
  // Keep the three read sections independent; an invalid list is not an empty one.
  const offersOk = ownRead(wr) && Array.isArray(wr.json.offers) &&
    wr.json.offers.every(o => objectRow(o) && typeof o.plan === 'string' && o.plan.trim()) &&
    new Set(wr.json.offers.map(o => o.plan)).size === wr.json.offers.length;
  const recordsOk = ownRead(wr) && Array.isArray(wr.json.records) &&
    wr.json.records.every(row => objectRow(row) && Number.isSafeInteger(row.delta) && row.delta < 0 &&
      count(row.at) && row.at > 0 && row.at <= 8640000000000000);
  const keysOk = ownRead(kr) && Array.isArray(kr.json.keys) && kr.json.keys.every(confirmKeyRow) &&
    new Set(kr.json.keys.map(key => key.keyId)).size === kr.json.keys.length;
  const offers = offersOk ? wr.json.offers : [];
  const records = recordsOk ? wr.json.records : [];
  const pendingKeys = keysOk ? kr.json.keys.filter(isPending) : [];
  const subFail = title => QFComponents.render('empty-state', {
    title:title+'加载失败', sub:'该部分暂时无法加载，您的积分不受影响。',
    actions:[{label:'重新加载',attrs:{'data-pts-retry':'1'}}]
  });
  const offerCost = o => {
    const costs = [o.cost, o.points].filter(value => value != null);
    return costs.length && costs.every(value => count(value) && value === costs[0]) ? costs[0] : null;
  };
  const offerName = o => typeof o.planName === 'string' && o.planName.trim() ? o.planName
    : ({d1:'1 日密钥',d7:'7 日密钥',pro7:'7 日 Pro',d30:'30 日密钥',permanent:'永久密钥'}[o.plan] || '密钥');
  const welfareStatus = row => row.welfareState === 'refunded' ? '积分已退回'
    : row.welfareState === 'pending' ? '兑换结果待核对' : '仅记录扣分';
  box.innerHTML = `
    <div class="grid2">${QFComponents.render('stat-card', {
      heading:'我的积分', note:typeof j.displayText === 'string' ? j.displayText : '',
      metrics:[
        {valueId:'pt-balance',value:balance,label:'当前积分'+(balance == null ? '（暂时无法确认）' : '')},
        {value:hours,label:'累计在线（小时）'},
        {value:(todayGranted ?? '—') + ' / ' + (todayCap ?? '—'), label:'今日已得 / 上限'}
      ]
    })}
    <div class="card"><h3>赚取积分</h3>
      ${rowActHtml('award', '每日签到', checkinKnown ? (checkinDone ? '今日已签到' : '每天签到得 1 分') : '签到状态暂不可确认', `<button class="btn sm" id="pt-sign" ${!checkinKnown || checkinDone ? 'disabled' : ''}>${!checkinKnown ? '状态待核对' : checkinDone ? '今日已签到' : '签到'}</button>`)}
      ${rowActHtml('refresh', '使用软件计时', '软件与服务器保持在线满 1 小时得 1 分', nextPoint != null ? `<span class="tag">距下一分约 ${nextPoint} 分钟</span>` : '')}
      <div class="mt-10" id="pt-out"></div>
    </div></div>
    <div class="card"><h3>福利中心 · 兑换密钥</h3>
      ${!offersOk ? subFail('福利列表') : (offers.length ? offers.map(o => rowActHtml('key', offerName(o), offerCost(o) == null ? '兑换所需积分暂时无法确认，请稍后重新加载' : offerCost(o) + ' 分兑换 · 兑换后进入下方待兑换列表', QFComponents.render('button', {
        size:'sm',label:'兑换'+offerName(o),
        attrs:{type:'button','data-redeem':o.plan,'data-cost':offerCost(o) ?? '',...(offerCost(o) == null ? {disabled:true} : {})}
      }))).join('') : QFComponents.render('empty-state',{title:'暂无可兑换福利', sub:'当前没有可兑换的密钥福利。'}))}
      ${rowActHtml('key', '腾讯月卡', '5000 分兑换 · 待开放，当前不可兑换、不扣积分', QFComponents.render('button',{size:'sm',label:'待开放',attrs:{type:'button',disabled:true,'aria-disabled':'true'}}))}
      <div class="note warn mt-12">积分兑换的密钥为免费来源，不开通网页版；兑换所得为未激活密钥，自兑换激活时刻起计时。</div>
      <div class="mt-10" id="wf-out"></div></div>
    <div class="card"><h3>待兑换列表</h3><div id="pt-pending">
      ${!keysOk ? subFail('待兑换列表') : (pendingKeys.length ? pendingKeys.map(k => `<div class="row"><span class="tile">${ic('key')}</span><span><b>${esc(k.planName || '密钥')}</b><small>${esc(k.masked || '')} · 来源：${esc(k.sourceLabel || '')} · ${esc(k.expiresText || '未激活，激活后起算')}</small></span><span class="ops"><button class="btn sm" data-keyredeem="${esc(k.keyId)}">兑换并激活</button></span></div>`).join('') : QFComponents.render('empty-state',{title:'暂无待兑换密钥', sub:'用积分兑换的密钥将显示在这里，兑换并激活后开始计时。'}))}
    </div></div>
    <div class="card"><h3>兑换记录</h3>
      ${!recordsOk ? subFail('兑换记录') : (records.length ? '<div class="tblwrap"><table><tr><th>项目</th><th>积分变化</th><th>时间</th></tr>' + records.map(x => `<tr><td>${esc(x.note || '福利兑换')}<br><small class="sub" data-welfare-state>${welfareStatus(x)}</small></td><td>${esc(String(x.delta != null ? x.delta : ''))}</td><td>${x.at ? fmtDate(x.at) : ''}</td></tr>`).join('') + '</table></div>' : QFComponents.render('empty-state',{title:'暂无兑换记录', sub:'在福利中心兑换密钥后，记录将显示在这里。'}))}
    </div>`;
  box.querySelectorAll('[data-pts-retry]').forEach(b => { b.onclick = () => { if (S.route.name === 'points') Views.points(view); }; }); // B04 子区重试
  const ptOut = $('#pt-out', box);
  const signBtn = $('#pt-sign', box);
  if (signBtn) signBtn.onclick = async () => {
    signBtn.disabled = true; signBtn.textContent = '签到中…';
    const rr = await api('/points/api/checkin', { method: 'POST', json: {} });
    if (rr.json && rr.json.ok) { toast('签到成功，+1 分。', 'ok'); if (S.route.name==='points') Views.points(view); }
    else {
      signBtn.disabled = false; signBtn.textContent = '签到';
      if (ptOut) ptOut.innerHTML = `<div class="note ${rr.json && rr.json.code === 'ALREADY_CHECKED_IN' ? 'blue' : 'err'} m-0">${esc(apiErrText(rr, '签到失败，请稍后再试。'))}</div>`;
      if (rr.json && rr.json.code === 'ALREADY_CHECKED_IN') if (S.route.name==='points') Views.points(view);
    }
  };
  box.querySelectorAll('[data-redeem]').forEach(b => {
    b.onclick = () => {
      const plan = b.getAttribute('data-redeem');
      const cost = b.getAttribute('data-cost');
      const gen0 = S.sessGen; // 扫表 S12：确认框等待期间换账号，旧账号的积分兑换不得扣到新账号头上
      confirmModal('兑换密钥', '确认使用 ' + cost + ' 分兑换' + (plan === 'd7' ? ' 7 日' : ' 1 日') + '密钥？兑换后密钥进入待兑换列表。', '确认兑换', () => onceFlight('points-redeem:' + plan, async () => {
        if (gen0 !== S.sessGen) return;
        b.disabled = true;
        const rr = await api('/points/api/welfare/redeem', { method: 'POST', json: { plan } });
        if (gen0 !== S.sessGen) return;
        const wfOut = $('#wf-out', box);
        if (rr.json && rr.json.ok) { toast(rr.json.msg || '兑换成功。', 'ok'); if (S.route.name==='points') Views.points(view); }
        else { b.disabled = false; if (wfOut) wfOut.innerHTML = `<div class="note err m-0">${esc(apiErrText(rr, '兑换失败，请稍后再试。'))}</div>`; }
      }));
    };
  });
  box.querySelectorAll('[data-keyredeem]').forEach(b => {
    b.onclick = async () => {
      const keyId = b.getAttribute('data-keyredeem');
      b.disabled = true; b.textContent = '兑换中…';
      const rr = await api('/license/api/redeem', { method: 'POST', json: { keyId } });
      if (rr.json && rr.json.ok) { toast(rr.json.msg || '兑换成功，密钥已激活。', 'ok'); await checkSession(true); if (S.route.name==='points') Views.points(view); }
      else { b.disabled = false; b.textContent = '兑换并激活'; toast(apiErrText(rr, '兑换失败，请稍后再试。'), 'err'); }
    };
  });
};

/* ================= API 密钥（LEA 三端入口，站长 13:34/13:45 定） ================= *
 * 侧边栏入口（MENU34）一点即进本页；页内两个操作（站长 13:45 定）：
 *   生成：登录账号后为自己已绑定设备生成 API 密钥（默认全开，无需再次输密码；明文只显示一次）；
 *   撤销：吊销单个或全部密钥，吊销后该密钥后续调用一律 401、立即失效。
 * 服务端接口：POST /api/lea/v1/keys、GET /api/lea/v1/keys、
 *   POST /api/lea/v1/keys/{key_id}/revoke、POST /api/lea/v1/keys/revoke-all。
 * 网页／Windows（Electron 载控制台）／安卓（WebView 槽载控制台）三端共用本页；
 * 安卓另在原生「我的」页加同名入口（见 android-app/lib/ui/me_page.dart）。 */

/* API 说明书下载（站长令 2026-11-18）：API 页+登录页入口，已提交的密钥订单确认完成后弹问。
   说明书供用户自己看或丢给可操作 AI 照着操作。 */
const apiWords = (zh, en) => /^en(?:-|$)/i.test(document.documentElement.lang || '') ? en : zh;
const API_MANUAL_TEXT = "# QFRemote 3.0 · API 说明书（默认开放）\n\n## 这份说明书给谁看\n可把这份 Markdown 交给可信的外部 AI 智能助手阅读。它说明如何识别已授权设备、核对权限范围和处理连接或撤销失败。它不是可执行脚本，不含密钥，单独打开不会连接设备。\n\n## 使用顺序\n1. 在要被控的电脑下载并安装 QFRemote，在本机登录并确认设备登记。等「我的设备」核对通过，再回来选择这台设备。\n2. 核对你允许的具体操作和期限，自行生成 API 密钥。密钥只放在可信工具的凭据设置；说明书单独交给 AI 阅读。不要把密钥粘贴到聊天、说明书、工单、截图或共享文档。\n3. 不再使用时在「API 密钥」撤销；看见服务端确认再记录失效。活动会话是否已终止，以服务端和设备回执为准。\n\n设备本人授权、会话权限、期限和撤回始终有效。权限开关在 API 密钥设置页，所有用户默认全开（含系统层级）；无需人工白名单、站长审批或重复输入密码。账号/设备归属、撤权/到期以及系统本人确认仍然保留。可用操作请查看生成密钥时的专属说明书。\n";
function genericApiManual() {
  if (apiWords(false,true)) return '# QFRemote 3.0 · Sample guide\n\nSign in on your computer and select it in API keys. Check your permissions and create a device key. Save the key in the credentials section of your trusted AI tool and give that AI the matching personal guide. Never include the key in chats or documents. Revoke it in API keys when finished.\n\nThis sample contains no account or device ID. Reading it does not connect to a device or activate the API.\n';
  return API_MANUAL_TEXT + '\n## 通用预览\n本文件不含账号标识和设备 ID，不是设备专属说明书。API 密钥及权限开关请在 API 密钥页由账号本人管理。若正式 API 桥接尚未开放，通用预览不能用于远控。\n';
}
function downloadApiManual(deviceId = null) {
  if (deviceId !== null && !qfProductId(deviceId)) return false;
  const preview = deviceId === null;
  const body = preview
    ? genericApiManual()
    : '# QFRemote 3.0 · 设备目录核对说明\n\n设备 ID：`' + deviceId + '`\n\n仅在正文显示设备编号，供你核对当前目录选中的设备。文件名不含设备编号；正文不含密钥，也不含设备名称或账号标识。不要公开转发含设备编号的文件。\n\n本文件不是正式 API 设备专属说明书，也不证明设备在线、权限有效或可以连接。打开文件不会连接设备。\n';
  const a = document.createElement('a');
  let href = null;
  try {
    href = URL.createObjectURL(new Blob([body], { type: 'text/markdown;charset=utf-8' }));
    a.href = href;
    // Keep the ID inside the document, not in download history or the filename.
    a.download = preview ? 'QFRemote-API预览说明书.md' : 'QFRemote-设备目录核对说明.md';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 4000);
    return true;
  } catch (_) {
    if (href !== null) URL.revokeObjectURL(href);
    return false;
  } finally {
    a.remove();
  }
}
function API_MANUAL_LINK(button = false) {
  const label = apiWords('下载 API 说明书（预览）','Download sample guide');
  return button ? `<button type="button" data-api-manual class="btn sm ghost">${label}</button>`
    : `<a href="#" data-api-manual style="color:var(--navy);font-size:12px">${label}</a>`;
}
const API_MANUAL_RESULT = () => `<p class="psub" data-api-manual-result role="status" aria-atomic="true"></p>
  <details class="qf-directory-manual-help" data-api-preview-local>
    <summary>${apiWords('在本页阅读 API 通用预览','Read the sample guide here')}</summary>
    <p class="hint" id="qfr-api-local-note">${apiWords('下面是可以手动选取的通用预览，不是设备专属说明书。阅读不连接设备，也不生成或撤销密钥。','This sample contains no device details. Reading it does not connect to a device, create a key or revoke a key.')}</p>
    <label for="qfr-api-local-manual">${apiWords('API 通用预览正文','Sample API guide')}</label>
    <textarea id="qfr-api-local-manual" aria-describedby="qfr-api-local-note" rows="7" readonly autocomplete="off" spellcheck="false"></textarea>
    <button type="button" class="btn sm ghost task-action--quiet" data-api-preview-close>${apiWords('收起 API 预览正文','Close the sample guide')}</button>
  </details>`;
function bindApiManualLinks(root) {
  const surface = root || document;
  const result = surface.querySelector('[data-api-manual-result]');
  const local = surface.querySelector('[data-api-preview-local]');
  if (local) {
    const manual = local.querySelector('textarea');
    manual.value = genericApiManual();
    manual.addEventListener('focus', () => manual.select());
    local.querySelector('[data-api-preview-close]').onclick = () => {
      if (!local.open) return;
      local.open = false;
      local.querySelector('summary').focus();
    };
  }
  surface.querySelectorAll('[data-api-manual]').forEach(a => {
    a.onclick = (e) => {
      e.preventDefault();
      if (!a.isConnected || a.hidden || a.disabled) return;
      const requested = downloadApiManual();
      if (result?.isConnected && !result.hidden) {
        result.textContent = requested
          ? apiWords('已发起下载。请到浏览器下载记录查看 API 预览说明书。','Download requested. Check your browser’s downloads.')
          : apiWords('暂未能发起下载。可在本页阅读 API 通用预览，或检查浏览器下载设置后重试。','Download unavailable. Read the sample guide on this page or check your download settings.');
      }
    };
  });
}

// The LEA list is a read receipt. A missing list or ownership mismatch
// does not establish an empty inventory or authorize displaying another account.
function ownedApiKeyList(response, owner) {
  const rows = response?.json?.keys;
  if (response?.status !== 200 || response.ok !== true || response.json?.ok !== true ||
      typeof owner !== 'string' || !owner || !Array.isArray(rows)) return null;
  const seen = new Set();
  for (const key of rows) {
    if (!key || typeof key.key_id !== 'string' || !key.key_id.trim() ||
        key.key_id !== key.key_id.trim() || seen.has(key.key_id) ||
        key.account_id !== owner || typeof key.self_bind !== 'boolean' ||
        (key.device_scope != null && typeof key.device_scope !== 'string')) return null;
    seen.add(key.key_id);
  }
  return rows;
}
function apiKeyTimestamp(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000
    ? fmtDate(value) : apiWords('时间未确认','Unknown date');
}
// API key management is account-scoped. A permission receipt describes what
// the account allows, not whether a remote host implements that function.
const apiKeyReceipt = r => r?.status === 200 && r.ok === true && r.json?.ok === true;
const apiKeyDevice = value => typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    !/[\s\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value);
const bareApiDevice = id => id.replace(/^node\/\//, '');

function bindApiPermissions(box, current, invalidateManual) {
  const w = apiWords;
  const list = $('#ak-perm-list', box), out = $('#ak-perm-out', box);
  const labels = [
    ['master', '全部权限总开关', 'Master switch'],
    ['screen', '画面访问', 'Screen access'], ['input', '键鼠与应用操作', 'Input and apps'],
    ['mouse', '鼠标', 'Mouse'], ['keyboard', '键盘', 'Keyboard'],
    ['touch', '触控', 'Touch'], ['clipboard', '剪贴板', 'Clipboard'],
    ['files', '文件读写', 'Files'], ['audio', '音频', 'Audio'],
    ['screenshot', '截图', 'Screenshots'], ['snapshot', '快照流', 'Snapshot stream'],
    ['video', '视频流', 'Video stream'], ['system', '系统操作', 'System operations'],
    ['command', '命令执行', 'Commands'],
    ['dangerousConfirmation', '危险操作额外确认', 'Extra confirmation for risky actions'],
  ];
  const enable = $('#ak-enable-all', box);
  let currentSettings = null, saving = false;
  function render(data) {
    const settings = data?.settings;
    if (!settings || typeof settings.master !== 'boolean' || !settings.items || typeof settings.items !== 'object' ||
        !['screen','input','clipboard','files','audio','system'].every(k => typeof settings.items[k] === 'boolean')) {
      return false;
    }
    currentSettings = settings;
    // An older server only exposes the original six toggles. Never suggest
    // that an unsupported setting is enabled, disabled, or saved.
    const supported = labels.filter(([key]) => key === 'master' || typeof settings.items[key] === 'boolean');
    list.innerHTML = supported.map(([key,zh,en]) => {
      const on = key === 'master' ? settings.master : settings.items[key];
      return `<label><span>${w(zh,en)}</span><input type="checkbox" data-perm="${key}"${on ? ' checked' : ''}></label>`;
    }).join('');
    $('#ak-policy', box).textContent = settings.master
      ? w('按分项设置生效。子项仍受画面、键鼠或系统总项限制。','Individual settings apply within their parent permissions.')
      : w('总开关已关闭，分项偏好保留。','All access is off. Individual preferences are saved.');
    enable.disabled = false;
    return true;
  }
  async function save(patch) {
    if (!current() || !currentSettings || saving) return;
    saving = true;
    const focus = list.contains(document.activeElement) ? document.activeElement.dataset.perm : '';
    list.disabled = enable.disabled = true;
    invalidateManual();
    out.textContent = w('正在保存…', 'Saving…');
    const response = await api('/api/lea/v1/permissions', {method:'POST', json:patch, retry:false});
    if (!current()) return;
    const ok = apiKeyReceipt(response) && render(response.json);
    if (!ok) {
      // A lost response can hide a successful write. Re-check, never re-post.
      currentSettings = null;
      const read = await api('/api/lea/v1/permissions', {retry:false});
      if (!current()) return;
      if (!apiKeyReceipt(read) || !render(read.json)) list.replaceChildren();
    }
    saving = false;
    list.disabled = enable.disabled = !currentSettings;
    if (focus && document.activeElement === document.body) list.querySelector(`[data-perm="${focus}"]`)?.focus({preventScroll:true});
    out.textContent = ok ? (response.json && response.json.stale === true
      ? w('权限已保存。说明书已过期，须重新下载。', 'Saved. The guide has expired and must be downloaded again.')
      : w('权限已保存。请下载更新后的说明书。', 'Saved. Download the updated guide.'))
      : currentSettings ? w('未收到保存确认，已重新读取当前设置。','Save unconfirmed. Current settings reloaded.')
      : w('暂时无法核对权限，请重新加载。','Settings unavailable. Reload this page.');
  }
  list.onchange = event => {
    const key = event.target.dataset.perm;
    if (!key) return;
    save(key === 'master' ? {master:event.target.checked} : {items:{[key]:event.target.checked}});
  };
  enable.onclick = () => {
    if (!currentSettings) return;
    const items = {};
    for (const [key] of labels) {
      if (key !== 'master' && key !== 'dangerousConfirmation' && typeof currentSettings.items[key] === 'boolean') items[key] = true;
    }
    save({master:true, items});
  };
  api('/api/lea/v1/permissions').then(response => {
    if (!current()) return;
    if (!apiKeyReceipt(response) || !render(response.json)) {
      list.textContent = w('暂时无法读取权限，请重新加载。', 'Settings unavailable. Reload this page.');
    }
  });
}

function clearApiKeyDelivery() {
  const delivery = document.getElementById('ak-new');
  const key = document.getElementById('ak-plain');
  if (key) key.value = '';
  delivery?.replaceChildren();
  document.getElementById('ak-manual')?.replaceChildren();
}
window.addEventListener('pagehide', clearApiKeyDelivery);

Views.apikeys = async function (view) {
  const owner = S.user, generation = S.sessGen, w = apiWords;
  const prior = $('#akBody', view);
  const returnFocus = prior?.contains(document.activeElement);
  clearApiKeyDelivery();
  view.innerHTML = `<h1 class="pt">${w('API 密钥', 'API keys')}</h1>
    <p class="psub">${w('给可操作AI：API 密钥代表你授予外部 AI 智能助手的权限。','An API key gives your AI assistant access to the operations you allow.')}</p>
    <div class="ak-intro"><b>密钥必须同说明书交付</b>
      <p>${w('把密钥填入可信 AI 的凭据设置，将说明书交给同一个 AI。不要把密钥写进聊天、文档或截图。','Store the key in your trusted AI’s credential settings. Give the guide to that same AI. Keep the key out of chats, documents and screenshots.')}</p>
    </div>
    <div id="akBody"><div class="card"><div class="skel sk-h60" role="status" aria-label="${w('正在读取 API 密钥','Loading API keys')}" tabindex="-1"></div></div></div>
    ${API_MANUAL_LINK(true)}${API_MANUAL_RESULT()}`;
  const box = $('#akBody', view);
  const loading = $('[role="status"]', box);
  if (returnFocus) loading.focus({preventScroll:true});
  const current = () => box.isConnected && S.auth === 'in' && S.sessGen === generation && S.user === owner;
  bindApiManualLinks(view);
  const mutationConfirmed = apiKeyReceipt;
  const r = await api('/api/lea/v1/keys');
  if (!current()) return;
  const restore = document.activeElement === loading;
  if (r.status === 401 || r.status === 403) {
    box.innerHTML = stateBox(w('登录状态已失效','Signed out'), w('请重新登录后查看 API 密钥。','Sign in again to manage keys.'), false); return;
  }
  const keys = ownedApiKeyList(r, owner);
  if (keys === null) {
    box.innerHTML = stateBox(w('API 密钥列表尚未确认','Key list unavailable'), w('未能确认完整的本账号密钥列表。','Could not verify all keys for this account.'), true);
    bindRetry(box, () => { if (current()) Views.apikeys(view); });
    if (restore) $('[data-retry]', box).focus({preventScroll:true});
    return;
  }
  const states = new Map([['active',w('使用中','Active')],['revoked',w('已吊销','Revoked')],
    ['revoked_by_rebind',w('换绑后吊销','Rebound')],['expired',w('已过期','Expired')],
    ['quota_exhausted',w('额度已用完','Quota exhausted')]]);
  const unknown = w('未确认','Unknown');
  const renderList = rows => {
    if (!rows.length) return QFComponents.render('empty-state',{title:w('暂无 API 密钥','No keys yet'), sub:w('请先选择已绑定的设备。','Choose a linked device to get started.')});
    return rows.map(k => {
      const canRotate = validDevices && devices.some(d=>bareApiDevice(d.device_id) === bareApiDevice(k.device_scope || '')) && !k.self_bind && apiKeyDevice(k.device_scope) && ['active','expired','quota_exhausted'].includes(k.status);
      const quota = k.quota_limit === null ? w('不限','Unlimited')
        : Number.isSafeInteger(k.quota_limit) && Number.isSafeInteger(k.quota_remaining)
          ? `${k.quota_remaining} / ${k.quota_limit}` : unknown;
      const plan = k.pro === true ? 'Pro' : k.pro === false ? w('普通','Standard') : unknown;
      const expires = k.expires_at === null ? w('长期','No expiry') : apiKeyTimestamp(k.expires_at);
      const name = k.device_name || k.prefix || k.key_id;
      return `<div class="row"><span class="tile">${ic('key')}</span><span>
        <b>${esc(name)} · ${esc(states.get(k.status) || w('状态未确认','Status unknown'))}</b>
        <small>${esc(k.key_id)} ${k.self_bind ? w(' · 自助链接',' · Linked assistant') : ''}</small>
        ${k.device_scope ? `<small>${w('设备','Device')} <bdi>${esc(k.device_scope)}</bdi></small>` : ''}
        <small>${plan} · ${w('剩余额度','Remaining')} ${quota} · ${w('到期','Expiry')} ${esc(expires)}</small>
        <small>${w('生成于','Created')} ${esc(apiKeyTimestamp(k.created_at))} · ${k.last_used_at === null ? w('未使用过','Never used') : w('最后使用：','Last used ') + esc(apiKeyTimestamp(k.last_used_at))}</small>
      </span><span class="ops">
        ${canRotate ? `<button type="button" class="btn sm ghost" data-guide="${esc(k.key_id)}">${w('专属说明书','Guide')}</button>` : ''}
        ${canRotate ? `<button type="button" class="btn sm ghost" data-replace="${esc(k.key_id)}">${w('换钥','Replace')}</button>` : ''}
        ${['active','quota_exhausted'].includes(k.status) ? `<button class="btn sm" data-revoke="${esc(k.key_id)}"${k.self_bind ? ' data-selfbind="1"' : ''}${k.device_scope ? ` data-scope="${esc(k.device_scope)}"` : ''}>${w('撤销','Revoke')}</button>` : ''}
      </span></div>`;
    }).join('');
  };
  const devices = r.json.devices;
  const validDevices = Array.isArray(devices) && devices.every(d => apiKeyDevice(d?.device_id)) &&
    new Set(devices.map(d => bareApiDevice(d.device_id))).size === devices.length;
  const choose = validDevices && devices.length > 1;
  box.innerHTML = `
    <div class="card">
      <h2 class="section-title">${w('为设备生成密钥','Create a device key')}</h2>
      <p class="text-sub fs-13">${w('当前账号','Account')} <bdi>${esc(owner)}</bdi> · ${w('无需人工白名单、站长审批或重复输入密码。','No admin approval or password re-entry required.')}</p>
      ${validDevices && devices.length ? `<div class="field mt-12"><label for="ak-device">${w('已绑定设备','Linked device')}</label>
        <select id="ak-device">${choose ? `<option value="">${w('请选择设备','Select a device')}</option>` : ''}
          ${devices.map(d => `<option value="${esc(d.device_id)}">${esc(d.device_name ? d.device_name+' · ' : '')}${esc(d.device_id)}</option>`).join('')}
        </select></div>` : ''}
      <div id="ak-plans"></div>
      <p id="ak-target" class="text-sub fs-13"></p>
      <button type="button" class="btn mt-10" id="ak-gen">${w('生成 API 密钥','Generate API key')}</button>
      <div id="ak-out" role="status"></div>
      <div id="ak-new" aria-live="off"></div>
      <div id="ak-manual"></div>
    </div>
    <div class="card"><h2 class="section-title" id="ak-list-heading" tabindex="-1">${w('我的密钥','My keys')}</h2>
      <div id="ak-list" aria-labelledby="ak-list-heading">${renderList(keys)}</div>
      <p class="text-sub fs-13">${w('到期或额度用完后，请购买新密钥并换钥。先停用 AI 的旧密钥，再填新密钥、更新说明书、重连原设备并验证。','After expiry or quota exhaustion, purchase a replacement. Disable the old key in your AI, enter the new key and guide, reconnect to the same device and verify.')}</p></div>
    <div class="card" id="ak-perms"><div class="ak-heading"><h2 class="section-title">${w('权限设置','Permissions')}</h2>
      <button type="button" class="btn sm ghost" id="ak-enable-all" disabled>${w('一键全开','Enable all')}</button></div>
      <p class="text-sub fs-13">${w('本账号设置适用于已有密钥和新密钥，所有用户默认全开。一键全开不改动危险操作额外确认。开启额外确认后，危险请求需传 confirmed=true。设备自身确认仍有效。可用功能以设备和专属说明书为准。','These settings apply to current and replacement keys. Enable all leaves the extra confirmation setting unchanged. When enabled, risky requests require confirmed=true. Device confirmation still applies. Available features depend on your device and guide.')}</p>
      <p id="ak-policy" class="fs-13 mt-8"></p>
      <fieldset id="ak-perm-list" aria-label="${w('权限开关','Permission switches')}">${w('正在读取权限设置…','Loading permissions…')}</fieldset>
      <div id="ak-perm-out" role="status" class="fs-13"></div>
    </div>
    <div class="card"><h2 class="section-title">${w('批量吊销','Revoke keys')}</h2>
      <button class="btn danger" id="ak-revoke-all">${w('吊销全部密钥','Revoke all')}</button>
      <button class="btn sm ghost" id="ak-revoke-all-selfbind">${w('只吊销自助链接的密钥','Revoke linked assistant keys only')}</button>
      <div class="mt-10" id="ak-all-out"></div>
    </div>`;
  if (restore) $('#ak-list-heading', box).focus({preventScroll:true});
  const outEl = $('#ak-out', box);
  const newEl = $('#ak-new', box);
  const genBtn = $('#ak-gen', box);
  const guide = $('#ak-manual', box);
  const selector = $('#ak-device', box);
  let records = keys, busy = false, manualTurn = 0, savedKey = false, savedManual = false;
  const selected = () => selector?.value || '';
  const planBox = $('#ak-plans', box);
  let orderRequired = false, orderRows = [];
  const selectedOrder = () => $('#ak-order', box)?.value || '';
  const planForSelection = () => orderRows.find(row => row.order_id === selectedOrder());
  const usableFor = (device, previous) => {
    if (!orderRequired) return true;
    const plan = planForSelection();
    return !!plan && (!plan.device_id || (apiKeyDevice(device) && plan.device_id === bareApiDevice(device) &&
      (plan.replace_key_id ?? null) === (previous ?? null)));
  };
  function renderPlans(plans) {
    orderRows = [];
    orderRequired = plans !== undefined && plans !== null;
    if (!orderRequired) { planBox.replaceChildren(); return; }
    const valid = plans.ready === true && Array.isArray(plans.available) && plans.available.every(plan =>
      typeof plan?.order_id === 'string' && plan.order_id.trim() && typeof plan.plan_name === 'string' &&
      (plan.quota_limit === null || Number.isSafeInteger(plan.quota_limit) && plan.quota_limit > 0) &&
      (plan.expires_at === null || Number.isSafeInteger(plan.expires_at)) &&
      (plan.device_id === undefined || apiKeyDevice(plan.device_id)) &&
      (plan.replace_key_id == null || (apiKeyDevice(plan.device_id) && apiKeyDevice(plan.replace_key_id))));
    const rows = orderRows = valid ? plans.available.filter(plan => !plan.device_id ||
      (validDevices && devices.some(d => bareApiDevice(d.device_id) === plan.device_id) &&
       (!plan.replace_key_id || records?.some(k => k.key_id === plan.replace_key_id &&
         !k.self_bind && ['active','expired','quota_exhausted'].includes(k.status) &&
         bareApiDevice(k.device_scope || '') === plan.device_id)))) : [];
    const hint = !valid ? w('暂时无法读取订单，原密钥仍保留。','Orders unavailable. Existing keys are unchanged.')
      : !rows.length ? w('暂无可用订单。请核对已完成并激活的套餐。','No unused orders. Check that your purchase is completed and active.')
      : w('每笔额度订单可用一次，换钥后旧密钥立即失效。','Each order may be used once. Replacing a key disables the old one immediately.');
    planBox.innerHTML = `
      ${rows.length ? `<div class="field mt-10"><label for="ak-order">${w('选择额度订单','Select quota order')}</label>
      <select id="ak-order">${rows.length > 1 ? `<option value="">${w('请选择订单','Select an order')}</option>` : ''}
      ${rows.map(plan => `<option value="${esc(plan.order_id)}">${esc(plan.plan_name)} · ${plan.quota_limit ?? w('不限','Unlimited')} · ${esc(plan.order_id)}${plan.device_id ? ' · '+esc(plan.device_id) : ''}${plan.replace_key_id ? ' · '+w('换钥','Replace')+' '+esc(plan.replace_key_id) : ''}</option>`).join('')}</select></div>` : ''}
      <p class="fs-13 text-sub" role="status">${hint}</p>
      <div class="flex-row"><a href="#purchase" class="btn sm ghost">${w('购买新套餐','Buy a plan')}</a>
      <a href="#orders" class="btn sm ghost">${w('查看订单','View orders')}</a>
      <button id="ak-refresh-plans" type="button" class="btn sm ghost">${w('刷新订单','Refresh orders')}</button></div>`;
    $('#ak-order',box)?.addEventListener('change', updateTarget);
    $('#ak-refresh-plans',box).onclick = () => { if (!busy && records) return refreshList(); };
  }
  renderPlans(r.json.plans);
  function updateTarget() {
    const blocked = devices !== undefined && (!validDevices || !devices.length);
    const plan = planForSelection();
    const wrongDevice = plan?.device_id && !usableFor(selected(),plan.replace_key_id);
    genBtn.disabled = busy || blocked || (orderRequired && !plan) || !!wrongDevice ||
      (choose && !selected()) || records === null;
    const order = $('#ak-order',box);
    if (order) order.disabled = busy || records === null;
    for (const button of box.querySelectorAll('[data-replace]')) {
      const record = records?.find(k => k.key_id === button.dataset.replace);
      button.disabled = busy || !record || !usableFor(record.device_scope,record.key_id);
    }
    $('#ak-target', box).textContent = blocked ? w('请先在电脑端登录同一账号，并刷新设备列表。','Sign in on the computer with the same account, then refresh.')
      : wrongDevice ? w('此订单对应设备 ','This order is for device ') + plan.device_id
      : selected() ? 'device_id · ' + selected() : '';
    if (selector) selector.disabled = busy;
  }
  updateTarget();
  selector?.addEventListener('change', () => {
    invalidateManual();
    clearApiKeyDelivery();
    outEl.textContent = '';
    updateTarget();
  });
  function invalidateManual() { manualTurn++; guide.replaceChildren(); }
  bindApiPermissions(box, current, invalidateManual);
  const bindRevoke = (scope) => {
    scope.querySelectorAll('[data-revoke]').forEach(b => {
      b.onclick = () => {
        const keyId = b.getAttribute('data-revoke');
        const isSelfBind = b.getAttribute('data-selfbind') === '1';
        const keyScope = b.getAttribute('data-scope') || '';
        const gen0 = S.sessGen; // 扫表 S13：确认框等待期间换账号，旧账号的密钥吊销不得发到新账号头上
        confirmModal(w('撤销密钥','Revoke key'), w('确定吊销该密钥吗？吊销后它立即失效，可操作 AI 再用它调用会被拒绝。','This key will immediately stop working.'), w('撤销','Revoke'), () => onceFlight('api-revoke:' + keyId, async () => {
          if (gen0 !== S.sessGen || !current() || busy) return;
          let rr;
          if (isSelfBind) {
            rr = await api('/api/lea/v1/self-bind/revoke/' + encodeURIComponent(keyId), { method: 'POST' });
          } else {
            rr = await api('/api/lea/v1/keys/' + encodeURIComponent(keyId) + '/revoke', { method: 'POST', json: {} });
          }
          if (gen0 !== S.sessGen || !current()) return;
          if (mutationConfirmed(rr)) {
            // C1：吊销的是本机自助 Key 时，清本机凭据（USH 内 DPAPI 文件），
            // 否则本机仍拿着一把已吊销的 Key（下次链接会先清掉，但立即清更干净）。
            if (isSelfBind && window.qfLea && keyScope) {
              try {
                const di = await window.qfLea.deviceInfo();
                const bare = (s) => String(s || '').replace(/^node\/\//, '');
                if (di && di.device_id && bare(di.device_id) === bare(keyScope)) {
                  await window.qfLea.clearCredential();
                }
              } catch (e) { /* best-effort：清凭据失败不影响吊销结果 */ }
            }
            if (!current()) return;
            toast(w('密钥已吊销，立即失效。','Key revoked.'), 'ok'); Views.apikeys(view);
          }
          else toast(apiErrText(rr, w('吊销失败，请稍后再试。','Revocation failed. Try again later.')), 'err');
        }));
      };
    });
  };
  const byKey = id => records?.find(row => row.key_id === id);
  function showGuide(record, body) {
    // Never use raw HTML from a download, the one-time key, or the browser
    // login cookie as content. The guide is bound to the exact key and device.
    if (typeof body !== 'string' || !body.includes(record.key_id) || !body.includes(bareApiDevice(record.device_scope)) ||
        /qfr_lea_[A-Za-z0-9_-]{32,}|qfr_ext=[A-Za-z0-9_-]{8,}/.test(body)) return false;
    guide.innerHTML = `<div class="ak-heading"><h3 tabindex="-1">${w('专属说明书','Personal guide')} · ${esc(record.key_id)}</h3>
      <button type="button" class="btn sm ghost" id="ak-copy-manual">${w('复制说明书','Copy guide')}</button>
      <button type="button" class="btn sm ghost" id="ak-download">${w('下载说明书','Download guide')}</button></div>
      <div class="field"><textarea readonly rows="7" spellcheck="false" autocomplete="off" aria-label="${w('专属说明书正文','Guide text')}"></textarea></div>
      <p role="status" class="fs-13"></p>`;
    $('textarea',guide).value = body;
    const named = window.QFManual && QFManual.manualFileName
      ? QFManual.manualFileName(record.account_id || '', bareApiDevice(record.device_scope || ''))
      : { ok: false };
    const downloadName = named.ok ? named.name : 'QFRemote-API说明书.md';
    $('#ak-copy-manual', guide).onclick = async () => {
      if (!current() || !guide.isConnected) return;
      const text = $('textarea', guide).value;
      try {
        await navigator.clipboard.writeText(text);
        if (current() && guide.isConnected) $('[role="status"]', guide).textContent = w('已复制说明书。','Guide copied.');
      } catch {
        if (!current() || !guide.isConnected) return;
        $('textarea', guide).select();
        $('[role="status"]', guide).textContent = w('请手动复制说明书。','Copy the guide manually.');
      }
    };
    $('#ak-download', guide).onclick = () => {
      if (!current() || !guide.isConnected) return;
      const a = document.createElement('a');
      let url;
      try {
        url = URL.createObjectURL(new Blob([body], {type:'text/markdown;charset=utf-8'}));
        a.href = url;
        a.download = downloadName;
        document.body.appendChild(a);
        a.click();
        $('[role="status"]', guide).textContent = w('已发起下载，请查看浏览器下载记录。','Download requested. Check your browser’s downloads.');
      } catch {
        $('[role="status"]', guide).textContent = w('下载不可用，请手动复制正文。','Download unavailable. Copy the guide above.');
        $('textarea',guide).select();
      } finally {
        a.remove();
        if (url) setTimeout(() => URL.revokeObjectURL(url),4000);
      }
    };
    return true;
  }
  async function readGuide(button, record) {
    if (!current() || busy || !record || button.disabled) return;
    button.disabled = true;
    invalidateManual();
    const turn = manualTurn;
    const response = await api('/api/lea/v1/keys/' + encodeURIComponent(record.key_id) + '/manual');
    if (!current() || !button.isConnected) return;
    button.disabled = false;
    if (turn !== manualTurn) return;
    const receipt = response?.json;
    if (apiKeyReceipt(response) && receipt.key_id === record.key_id && receipt.record?.key_id === record.key_id &&
        receipt.record.account_id === owner && receipt.record.device_scope === record.device_scope &&
        receipt.record.status === record.status && !Object.hasOwn(receipt, 'key') && showGuide(record, receipt.manual)) {
      $('h3', guide).focus();
    } else {
      toast(w('未能核对当前密钥的说明书，请刷新列表。','Guide unavailable. Refresh the key list.'), 'err');
    }
  }
  function bindKeyActions() {
    const list = $('#ak-list',box);
    bindRevoke(list);
    list.querySelectorAll('[data-guide]').forEach(button => {
      button.onclick = () => readGuide(button, byKey(button.dataset.guide));
    });
    list.querySelectorAll('[data-replace]').forEach(button => {
      button.onclick = () => confirmReplace(byKey(button.dataset.replace));
    });
  }
  async function refreshList() {
    const list = $('#ak-list', box);
    records = null;
    updateTarget();
    list.innerHTML = `<p role="status">${w('正在重新读取 API 密钥…','Reloading keys…')}</p>`;
    const response = await api('/api/lea/v1/keys');
    if (!current()) return;
    records = ownedApiKeyList(response, owner);
    if (!records) {
      list.innerHTML = stateBox(w('API 密钥列表尚未确认','Key list unavailable'), w('请先核对最新列表，不要重复提交。','Check your keys before submitting again.'), true);
      bindRetry(list, refreshList);
      return;
    }
    list.innerHTML = renderList(records);
    renderPlans(response.json.plans);
    updateTarget();
    bindKeyActions();
  }

  function confirmReplace(record) {
    if (!current() || !record || record.self_bind || !apiKeyDevice(record.device_scope) || busy) return;
    confirmModal(w('替换密钥','Replace key'),
      `${record.key_id} · ${record.device_scope}  ${w('确认后旧密钥失效，新密钥沿用当前账号权限。','The old key stops working. The new key inherits your account settings.')}`,
      w('确认换钥','Replace'), () => {
        if (current() && record === byKey(record.key_id)) return generate(record.device_scope, record.key_id);
      });
  }
  async function generate(device, replaceId) {
    if (!current() || busy || !records || !usableFor(device,replaceId)) return;
    busy = true;
    updateTarget();
    invalidateManual();
    clearApiKeyDelivery();
    savedKey = false;
    savedManual = false;
    outEl.textContent = w('正在生成…','Generating…');
    const payload = device ? { device_id: device } : {};
    if (replaceId) payload.replace_key_id = replaceId;
    if (selectedOrder()) payload.order_id = selectedOrder();
    const response = await api('/api/lea/v1/keys', {method:'POST', json:payload, retry:false});
    if (!current()) return;
    busy = false;
    const record = response?.json?.record;
    const secret = response?.json?.key;
    if (mutationConfirmed(response) && typeof secret === 'string' && secret &&
        record?.account_id === owner && record.status === 'active' && record.self_bind === false &&
        typeof record.key_id === 'string' && record.key_id && record.key_id !== replaceId &&
        apiKeyDevice(record.device_scope) && (!device || bareApiDevice(record.device_scope) === bareApiDevice(device))) {
      outEl.textContent = w('已生成密钥，请先保存到可信凭据设置。','Key created. Save it in your credential settings.');
      if (selector && device) selector.value = devices.find(d => bareApiDevice(d.device_id) === bareApiDevice(device))?.device_id || '';
      newEl.innerHTML = `<div class="note warn mt-12">密钥必须同说明书交付</div>
        <p>${esc(record.key_id)} · <bdi>${esc(record.device_scope)}</bdi></p>
        <div class="field mt-8"><input type="password" autocomplete="off" spellcheck="false" aria-label="${w('本次生成的密钥','One-time key')}" readonly id="ak-plain"></div>
        <div class="flex-row"><button type="button" class="btn sm" id="ak-copy">${w('复制密钥','Copy key')}</button>
          <button type="button" class="btn sm ghost" id="ak-reveal">${w('显示','Show')}</button>
          <button type="button" class="btn sm ghost" id="ak-hide">${w('已保存，清除密钥','Saved, clear key')}</button>
          <button type="button" class="btn sm ghost" id="ak-saved-key">我已保存密钥</button>
          <button type="button" class="btn sm ghost" id="ak-saved-manual">我已保存说明书</button>
          <button type="button" class="btn sm" id="ak-close-delivery">关闭</button></div>
        <p id="ak-delivery" role="status" class="fs-13"></p>`;
      const plain = $('#ak-plain', newEl);
      plain.value = secret;
      const reveal = $('#ak-reveal',newEl);
      reveal.onclick = () => {
        if (!current()) return;
        const visible = plain.type === 'text';
        plain.type = visible ? 'password' : 'text';
        reveal.textContent = visible ? w('显示','Show') : w('隐藏','Hide');
      };
      $('#ak-hide',newEl).onclick = () => {
        savedKey = true;
        const gate = window.QFManual && QFManual.confirmDelivery
          ? QFManual.confirmDelivery({ savedKey: true, savedManual: savedManual })
          : { ok: savedManual === true, missing: savedManual ? [] : ['说明书'] };
        plain.value = '';
        newEl.replaceChildren();
        outEl.textContent = gate.ok
          ? w('已清除本页密钥。','Key cleared from this page.')
          : ('MUST_DELIVER_TOGETHER 缺：' + (gate.missing || ['说明书']).join('、'));
        if (current()) genBtn.focus();
      };
      const copy = $('#ak-copy',newEl);
      copy.onclick = async () => {
        if (!current() || !plain.isConnected || !plain.value) return;
        try {
          await navigator.clipboard.writeText(plain.value);
          if (current() && plain.isConnected) toast(w('已复制。','Copied.'),'ok');
        } catch {
          if (!current() || !plain.isConnected) return;
          plain.type = 'text';
          reveal.textContent = w('隐藏','Hide');
          plain.select();
          toast(w('请手动复制选中的密钥。','Copy the selected key manually.'),'err');
        }
      };
      const paintDelivery = () => {
        const gate = window.QFManual && QFManual.confirmDelivery
          ? QFManual.confirmDelivery({ savedKey: savedKey, savedManual: savedManual })
          : (savedKey && savedManual
            ? { ok: true, code: 'BOTH_SAVED', missing: [] }
            : { ok: false, code: 'MUST_DELIVER_TOGETHER', missing: [].concat(savedKey ? [] : ['密钥'], savedManual ? [] : ['说明书']) });
        const slot = $('#ak-delivery', newEl);
        if (slot) slot.textContent = gate.ok ? '两件都已确认保存。' : ('MUST_DELIVER_TOGETHER 缺：' + gate.missing.join('、'));
        return gate;
      };
      $('#ak-saved-key', newEl).onclick = () => { if (!current()) return; savedKey = true; paintDelivery(); };
      $('#ak-saved-manual', newEl).onclick = () => { if (!current()) return; savedManual = true; paintDelivery(); };
      $('#ak-close-delivery', newEl).onclick = () => {
        if (!current()) return;
        const gate = paintDelivery();
        if (!gate.ok) return;
        plain.value = '';
        newEl.replaceChildren();
        guide.replaceChildren();
        outEl.textContent = '两件都已确认保存。';
        if (current()) genBtn.focus();
      };
      paintDelivery();
      invalidateManual();
      if (!showGuide(record, response.json.manual)) {
        guide.textContent = w('说明书未确认，请在密钥列表重试下载。','Guide unavailable. Try again from My keys.');
      }
      copy.focus();
    } else {
      outEl.textContent = response.json?.code === 'QFR_DEVICE_SCOPE_REQUIRED'
        ? w('请刷新页面并选择已绑定设备。','Refresh and choose a linked device.')
        : response.json?.code === 'QFR_KEY_PLAN_UNAVAILABLE' ? w('没有匹配的额度订单，请核对购买记录。原密钥未更换。','Check your purchase. Your key was not replaced.')
        : w('未确认生成结果，请先核对密钥列表，不要重复提交。','Creation unconfirmed. Check the list before trying again.');
      outEl.scrollIntoView({block:'nearest'});
    }
    await refreshList();
  }
  genBtn.onclick = () => {
    const device = selected();
    const plan = planForSelection();
    if (plan?.replace_key_id) return confirmReplace(byKey(plan.replace_key_id));
    const matches = records?.filter(row => !row.self_bind && ['active','quota_exhausted','expired'].includes(row.status) &&
      row.device_scope && bareApiDevice(row.device_scope) === bareApiDevice(device)) || [];
    if (plan?.device_id && !plan.replace_key_id && matches.length) {
      outEl.textContent = w('此订单用于首次生成，请选择对应原密钥的换钥订单。','Select a replacement order for your existing key.');
      return;
    }
    const active = matches.filter(row=>row.status==='active');
    const candidates = active.length ? active : matches;
    if (candidates.length > 1) {
      outEl.textContent = w('请到我的密钥中选择要更换的那一把。','Choose the key to replace under My keys.');
      $('#ak-list-heading',box).focus();
      return;
    }
    if (candidates.length) return confirmReplace(candidates[0]);
    return generate(device);
  };
  bindKeyActions();
  const allBtn = $('#ak-revoke-all', box);
  if (allBtn) allBtn.onclick = () => {
    const gen0 = S.sessGen; // 扫表 S13：同上，吊销全部是不可恢复操作，更不得错账号执行
    confirmModal(w('吊销全部密钥','Revoke all keys'), w('确定吊销该账号全部 API 密钥吗？全部密钥立即失效，可操作 AI 立即失权，不可恢复。','All keys on this account will immediately stop working. This cannot be undone.'), w('吊销全部','Revoke all'), () => onceFlight('api-revoke-all', async () => {
      if (gen0 !== S.sessGen || !current()) return;
      const rr = await api('/api/lea/v1/keys/revoke-all', { method: 'POST', json: {} });
      if (gen0 !== S.sessGen || !current()) return;
      const allOut = $('#ak-all-out', box);
      if (mutationConfirmed(rr)) { toast(w('全部密钥已吊销（' + (rr.json.revoked_count || 0) + ' 个）。','All keys revoked.'), 'ok'); Views.apikeys(view); }
      else if (allOut) allOut.innerHTML = `<div class="note err m-0">${esc(apiErrText(rr, w('吊销失败，请稍后再试。','Revocation failed. Try again later.')))}</div>`;
    }));
  };
  // C1：只吊销自助链接的密钥（控制台会话即够，无需密码）。桌面端吊销
  // 本机那把后，顺带清本机凭据（device_scope 与本机一致时）。
  const allSbBtn = $('#ak-revoke-all-selfbind', box);
  if (allSbBtn) allSbBtn.onclick = () => {
    const gen0 = S.sessGen;
    confirmModal(w('吊销自助链接密钥','Revoke linked assistant keys'), w('确定吊销该账号全部自助链接的 API 密钥吗？控制台手动生成的密钥不受影响。此操作不可恢复。','All linked assistant keys will stop working. Manually generated keys are unaffected. This cannot be undone.'), w('吊销','Revoke'), async () => {
      if (gen0 !== S.sessGen || !current()) return;
      const rr = await api('/api/lea/v1/self-bind/revoke-all', { method: 'POST' });
      if (gen0 !== S.sessGen || !current()) return;
      const allOut = $('#ak-all-out', box);
      if (mutationConfirmed(rr)) {
        if (window.qfLea) { try { await window.qfLea.clearCredential(); } catch (e) { /* best-effort */ } }
        if (!current()) return;
        toast(w('自助链接密钥已吊销（' + (rr.json.revoked_count || 0) + ' 个）。','Linked assistant keys revoked.'), 'ok'); Views.apikeys(view);
      }
      else if (allOut) allOut.innerHTML = `<div class="note err m-0">${esc(apiErrText(rr, w('吊销失败，请稍后再试。','Revocation failed. Try again later.')))}</div>`;
    });
  };
};

/* 名额上限显示：服务端显式 null=Pro 不限；字段缺失才回退普通 2（终审改判 2026-12-13） */
function slotMaxText(slots, key) {
  if (slots && Object.prototype.hasOwnProperty.call(slots, key)) {
    if (slots[key] === null) return '不限';
    if (typeof slots[key] === 'number' && Number.isFinite(slots[key])) return Math.trunc(slots[key]);
  }
  return 2;
}
/* X2R7 名额即时一致：profile 名额单元格带 data-slot-* 标记，checkSession
   刷新 S.license 后就地改文字（不整页重渲染，不冲掉页内输入）；页面未打开
   时无标记节点、空转，下次渲染直接读新 S.license。 */
function accountDeviceQuota(license) {
  const slots = license?.slots;
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (!slots || !count(slots.pc) || !count(slots.mobile) ||
      !['pcMax','mobileMax'].every(k => Object.hasOwn(slots, k) && (slots[k] === null || count(slots[k])))) {
    return {byPool: '设备名额尚未核对', total: '—'};
  }
  const pcMax = slotMaxText(license.slots,'pcMax'), mobileMax = slotMaxText(license.slots,'mobileMax');
  const totalUsed = slots.pc + slots.mobile;
  const totalMax = pcMax === '不限' || mobileMax === '不限' ? '不限' : pcMax + mobileMax;
  return {byPool: `电脑 ${slots.pc} / ${pcMax} · 移动设备 ${slots.mobile} / ${mobileMax}`,
    total: count(totalUsed) && (totalMax === '不限' || count(totalMax)) ? `${totalUsed} / ${totalMax}` : '—'};
}
function refreshSlotText() {
  const quota = accountDeviceQuota(S.license);
  document.querySelectorAll('[data-slot-text]').forEach(el => { el.textContent = quota.byPool; });
  document.querySelectorAll('[data-slot-seat]').forEach(el => { el.textContent = quota.total; });
}
// W-061 / 063 / 064 / 072. This is a public status read in the signed-in
// profile, not a personal invite lookup. There is deliberately no route URL
// in the DOM or stored launch grant. A click requires a second fresh proof.
function mountProfileActivity(view) {
  const card = view.querySelector('#pf-activity');
  const shell = document.getElementById('shellRoot');
  const owner = S.user, generation = S.sessGen;
  const cutoff = Date.parse('2030-01-02T00:00:00+08:00');
  const eligible = () => card?.isConnected && shell && !shell.hidden && owner &&
    S.user === owner && S.sessGen === generation && S.auth === 'in' &&
    S.license?.username === owner && !S.license.forceLogout && !QFHooks.isRestrictedEntry() &&
    S.route.name === 'profile' && parseRoute().name === 'profile';
  if (!eligible()) return;
  card.innerHTML = rowActHtml('users', t('activity.title'), t('activity.checking'), '');
  const status = card.querySelector('small'), ops = card.querySelector('.ops');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-atomic', 'true');
  status.id = 'pf-activity-status';
  status.tabIndex = -1;
  card.hidden = false;
  let turn = 0, timer, request, suspended = false, closed = false;
  function cancel() {
    ++turn;
    clearTimeout(timer);
    request?.abort();
    request = null;
  }
  function stop() {
    cancel();
    observer.disconnect();
    document.removeEventListener('visibilitychange', visible);
    window.removeEventListener('pagehide', pause);
    window.removeEventListener('pageshow', restore);
    card.remove();
  }
  function paint(message, action) {
    const wasFocused = ops.contains(document.activeElement) || document.activeElement === status;
    status.textContent = message;
    ops.replaceChildren();
    ops.hidden = !action;
    if (!action) {
      if (wasFocused && !suspended) status.focus({preventScroll:true});
      return;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn ghost';
    btn.id = 'pf-activity-' + action;
    btn.textContent = action === 'enter' ? t('activity.details') : t('activity.retry');
    btn.setAttribute('aria-describedby', status.id);
    btn.onclick = () => refresh(action === 'enter');
    ops.appendChild(btn);
    if (wasFocused) btn.focus({preventScroll:true});
  }
  function end() {
    cancel();
    closed = true;
    paint(t('activity.ended'));
  }
  function pause() {
    suspended = true;
    cancel();
    paint(closed ? t('activity.ended') : t('activity.checking'));
  }
  function visible() {
    if (document.hidden) { pause(); return; }
    if (suspended) { suspended = false; refresh(false); }
  }
  function restore(ev) { if (ev.persisted) visible(); }
  const observer = new MutationObserver(() => { if (!eligible()) stop(); });
  observer.observe(view, { childList:true });
  observer.observe(shell, { attributes:true, attributeFilter:['hidden'] });
  document.addEventListener('visibilitychange', visible);
  window.addEventListener('pagehide', pause);
  window.addEventListener('pageshow', restore);
  async function refresh(enter) {
    if (!eligible()) { stop(); return; }
    if (document.hidden || suspended) { pause(); return; }
    if (closed || Date.now() >= cutoff) { end(); return; }
    cancel();
    const token = turn;
    const valid = () => token === turn && !suspended && !document.hidden && eligible();
    const unavailable = () => {
      if (!valid()) return;
      if (Date.now() >= cutoff) { end(); return; }
      cancel();
      paint(t('activity.unavailable'), 'retry');
    };
    paint(t('activity.checking'));
    const start = performance.now();
    timer = setTimeout(unavailable, Math.min(8000, cutoff - Date.now()));
    try {
      request = new AbortController();
      const r = await fetch('/growth/api/activity', {
        method:'GET', mode:'same-origin', credentials:'omit', cache:'no-store',
        referrerPolicy:'no-referrer', redirect:'error', signal:request.signal
      });
      if (!valid()) return;
      if (r.status !== 200 || r.redirected || Number(r.headers.get('Age') || 0) !== 0) { unavailable(); return; }
      const data = await r.json();
      if (!valid()) return;
      if (data?.ok !== true || !['not_launched','open','ended'].includes(data.state) ||
          data.entranceVisible !== (data.state === 'open') || data.endInclusive !== '2030-01-01' ||
          data.automaticExtension !== false) { unavailable(); return; }
      const elapsed = performance.now() - start;
      const serverTime = Date.parse(r.headers.get('Date'));
      const now = Math.max(Date.now(), Number.isFinite(serverTime) ? serverTime + elapsed : 0);
      if (data.state === 'ended' || now >= cutoff) { end(); return; }
      if (elapsed >= 8000 || !Number.isFinite(now)) { unavailable(); return; }
      clearTimeout(timer);
      request = null;
      if (data.state === 'open' && enter) {
        // Stay on the same origin and never consume a server-supplied URL.
        const link = document.createElement('a');
        link.href = '/growth/activity';
        link.target = '_self';
        link.rel = 'noreferrer';
        link.click();
      }
      const open = data.state === 'open';
      paint(open ? t('activity.open') : t('activity.pending'), open ? 'enter' : null);
      const remaining = cutoff - now;
      // Long timers overflow on web engines. Renew the view only while visible.
      timer = setTimeout(() => {
        if (!valid()) return;
        if (remaining <= 60000 || Date.now() >= cutoff) end();
        else refresh(false);
      }, Math.min(60000, remaining));
    } catch (e) { unavailable(); }
  }
  refresh(false);
}

// 首页和账号页同读账号级时间；服务端没有设备来源或完整登录历史。
function recentAccountLoginText(stats, user) {
  const ms = user && stats?.ok === true && stats.user === user ? stats.lastLoginMs : null;
  return Number.isSafeInteger(ms) && ms > 0 && ms <= 8640000000000000
    ? fmtDate(ms) : '最近登录时间尚未确认';
}
// Full keys are page-local and opt-in. Explicit conceal, leaving the page,
// and moving to the background invalidate both the display and pending replies.
let profileKeyDisplay = null, profileKeyEpoch = 0;
const PROFILE_REVEAL_LABEL = '查看完整密钥（输密码核验）';
function concealProfileKey() {
  profileKeyEpoch++;
  const shown = profileKeyDisplay;
  if (!shown) return;
  profileKeyDisplay = null;
  clearTimeout(shown.timer);
  if (shown.value.isConnected) shown.value.textContent = shown.masked;
  if (shown.button.isConnected) shown.button.textContent = PROFILE_REVEAL_LABEL;
}
window.addEventListener('hashchange', concealProfileKey);
window.addEventListener('popstate', concealProfileKey);
document.addEventListener('visibilitychange', () => { if (document.hidden) concealProfileKey(); });

function wireProfileKey(view, lic, seq) {
  const button = $('#pf-reveal', view), value = $('#pf-masked', view);
  if (!button || !value) return;
  const gen = S.sessGen, account = S.user;
  button.onclick = () => {
    if (profileKeyDisplay?.value === value) { concealProfileKey(); return; }
    const epoch = profileKeyEpoch;
    const current = () => S.sessGen === gen && S.user === account && S.auth === 'in'
      && S.route.name === 'profile' && epoch === profileKeyEpoch && !document.hidden
      && (seq == null || seq === renderSeq) && value.isConnected;
    if (!current()) return;
    let layer;
    layer = showModal('查看完整密钥',
      '<div class="field"><label for="rv-pw">请输入账号密码核验</label><input id="rv-pw" type="password" autocomplete="current-password"></div><p id="rv-out" class="text-sub" role="status"></p>',
      [{ label: '取消' }, { label: '核验', primary: true, onClick: async () => {
        const field = $('#rv-pw', layer.mask), out = $('#rv-out', layer.mask);
        if (!current() || !layer.mask.isConnected) return;
        if (!field.value) { out.textContent = '请输入账号密码。'; return false; }
        const password = field.value;
        field.value = '';
        out.textContent = '正在核验…';
        const r = await api('/license/api/status/reveal', { method: 'POST', retry:false, json: { username: account, password } });
        if (!current() || !layer.mask.isConnected) return;
        const key = r.json?.key;
        if (r.status !== 200 || r.json?.ok !== true || typeof key !== 'string' || !key.trim()) {
          out.textContent = r.status === 200 && r.json?.ok === false && typeof r.json.msg === 'string' && r.json.msg.trim()
            ? r.json.msg : '暂时无法确认密钥核验结果，请稍后重试。';
          return false;
        }
        concealProfileKey();
        value.textContent = key;
        button.textContent = '隐藏完整密钥';
        const shown = { button, value, masked: lic.maskedKey || '—', timer: null };
        profileKeyDisplay = shown;
        shown.timer = setTimeout(() => { if (profileKeyDisplay === shown) concealProfileKey(); }, 60000);
        toast('已显示完整密钥，60 秒后自动隐藏。', 'ok');
      } }]);
  };
}

/* ================= 我的（我的账户） ================= */
let profileBuildCopyPending = false;
Views.profile = async function (view, param, seq) {
  const gen = S.sessGen; // WEB244 8222058
  const stale = () => gen !== S.sessGen || !view.isConnected;
  const lic = S.license || {};
  /* F-W4 返工（C §2.4，按安卓 license_section 同款）：状态 chip／有效期／席位合计；机器码／许可 ID／最后校验／硬件指纹／排障日志进折叠区，缺失字段显示 —，不编假数字 */
  const licExpiryMs = lic.keyExpiresMs || lic.trialExpiresMs || null;
  const licStatusCls = /过期|失效|封禁|冻结/.test(lic.displayStatus || '') ? 'err' : ((/试用/.test(lic.displayStatus || '') || /试用/.test(lic.planName || '')) ? 'warn' : (lic.hasKey ? 'ok' : 'off'));
  const licDotCls = licStatusCls === 'err' ? 'dot6 off' : (licStatusCls === 'warn' ? 'dot6 warn' : 'dot6');
  const quota = accountDeviceQuota(lic);
  const releaseGuideURL = 'https://qfremote.top/download/';
  const refreshGuideURL = releaseGuideURL + '#upgrade-web';
  const cleanupGuideURL = releaseGuideURL + '#before-uninstall-web';
  view.innerHTML = `<h1 class="pt">我的</h1><p class="psub">账号、密钥与安全设置集中在本页，每项功能只有一个入口。</p>
    <div class="card"><div class="dev dev-flat"><span data-my-avatar="52">${myAvatarHtml(52)}</span><span><b class="fs-17" data-my-nick>${esc(myEffectiveNickname())}</b><small class="text-sub d-block">${esc(lic.displayStatus || '账号状态正常')}</small></span><span class="ops"><button class="btn sm ghost task-action--outline" id="pf-edit" aria-controls="pfEditorPanel" aria-expanded="false">编辑资料</button></span></div></div>
    <div id="pfEditorPanel" hidden>${profileCardHtml(MyProfile || { username: S.user, effectiveNickname: S.displayName, defaultNickname: S.user })}</div>
    <div class="card"><a class="row row-link" href="${QF_WEBSITE_URL}" target="_blank" rel="noopener"><span class="tile">${ic('globe')}</span><span><b>官方网站</b><small>打开 QFRemote 官网（软件下载与版本公告）</small></span><span class="chev">${ic('chevR')}</span></a></div>
    <section class="card" id="profile-devices-entry" aria-labelledby="profile-devices-title">
      <h2 class="section-title" id="profile-devices-title">我的设备</h2>
      <p class="text-sub" id="profile-devices-note">查看当前账号已核对的设备。清单数量与名额是两回事；打开清单不会连接设备。</p>
      <a class="btn sm ghost task-action--outline" href="#devices" aria-describedby="profile-devices-note">打开我的设备</a>
    </section>
    <div class="card" id="pf-activity" hidden></div>
    ${S.isAdmin ? `<div class="card"><button class="row" id="pf-admin"><span class="tile">${ic('gear')}</span><span><b>站长管理</b><small>待办、审核与账号管理（仅站长账号可见）</small></span><span class="chev">${ic('chevR')}</span></button></div>` : ''}
    <div class="grid2">
    <div class="card"><h3>兑换 KEY</h3>
      <div class="field"><label for="pf-key">输入密钥</label><input id="pf-key" placeholder="粘贴完整密钥串" autocomplete="off" autocapitalize="off" spellcheck="false"><p class="hint">他人出售的一手未激活密钥、转赠密钥、积分兑换密钥都在这里兑换；兑换即完成归属转移并激活。</p></div>
      <button class="btn block" id="pf-claim">兑换并激活</button><div class="mt-10" id="pf-claim-out"></div>
      <h4 class="subh">待领取的转赠</h4><div id="pf-transfers"><p class="text-sub" role="status">正在确认待领取的转赠…</p><div class="skel sk-h40" aria-hidden="true"></div></div></div>
    <div class="card"><h3>我的密钥（查询密钥）</h3><div class="tblwrap fit"><table>
      <tr><th>套餐</th><td>${esc(lic.planName || '尚未激活')}</td></tr>
      <tr><th>密钥</th><td><span id="pf-masked" style="overflow-wrap:anywhere">${esc(lic.maskedKey || '—')}</span> <button type="button" class="btn sm ghost" id="pf-reveal" aria-controls="pf-masked">${esc(PROFILE_REVEAL_LABEL)}</button></td></tr>
      <tr><th>状态</th><td><span class="pill ${licStatusCls}"><span class="${licDotCls}"></span>${esc(lic.displayStatus || '—')}</span>${lic.remainText ? ' · ' + esc(lic.remainText) : ''}</td></tr>
      <tr><th>有效期</th><td>${licExpiryMs ? esc(fmtDate(licExpiryMs)) + '（CST）' : '—'}</td></tr>
      <tr><th>设备名额</th><td data-slot-text>${esc(quota.byPool)}</td></tr>
      <tr><th>名额（合计）</th><td data-slot-seat>${esc(quota.total)}</td></tr>
      <tr><th>网页版</th><td>${lic.webEnabled ? '已开通' : '购买付费密钥后开通'}</td></tr>
      ${lic.everBanned ? '<tr><th>标记</th><td>该密钥曾被封禁（申诉恢复后保留此标记，不影响使用）</td></tr>' : ''}
      </table></div>
      <details class="lic-diag"><summary>排障与硬件信息</summary>
      <div class="tblwrap fit"><table>
      <tr><th>机器码</th><td>—（网页端无机器码接口，不编造）</td></tr>
      <tr><th>许可 ID</th><td><span class="ev-code">${esc(lic.keyId || '—')}</span></td></tr>
      <tr><th>最后校验时间</th><td>—（无校验记录接口）</td></tr>
      <tr><th>硬件指纹</th><td>—（默认折叠，未提供）</td></tr>
      <tr><th>排障日志</th><td>校验时间 — · 接口结果 — · 错误码 —</td></tr>
      </table></div>
      <p class="ev-meta" id="pf-lic-diag-note">复制摘要仅含网页构建与网页开通记录，不含账号、许可 ID、密钥或硬件指纹。复制不会提交反馈。</p>
      <button class="btn sm ghost" id="pf-lic-diag" type="button" aria-describedby="pf-lic-diag-note">复制最小诊断摘要</button></details>
      ${rowActHtml('key', '转赠密钥', '付费密钥可转赠一次；对方在查询密钥处复制密钥串后，登录时粘贴领取', `<button class="btn sm ghost" id="pf-gift">发起转赠</button><button class="btn sm grey" id="pf-gift-cancel">撤销待领取转赠</button>`)}
      ${rowActHtml('refresh', '申诉换绑设备', '在新设备上提交，审核通过后替换同类旧设备', `<button class="btn sm ghost" id="pf-rebind">提交换绑申诉</button>`)}
    </div></div>
    <div class="card"><h3>账号与安全</h3><div id="pfSec">
      ${rowActHtml('moon', '深色模式', '选择浅色或深色。浏览器允许保存时，下次打开仍会使用此设置。', `<button class="qf-switch" id="pf-theme-toggle" type="button" role="switch" aria-checked="false" aria-label="深色模式"></button><span id="pf-theme-shell-note" hidden>由桌面端主题控制，请用工具栏切换。</span><span id="pf-theme-save-note" role="status" class="text-sub"></span>`)}
      ${rowHtml('lock', '更改密码', QF_VIEW_ON ? '此候选版暂未接入自助服务' : '查看更改密码方式', null, null, 'change-password')}
      ${rowInfoHtml('file', '最近一次登录', recentAccountLoginText(S.stats, S.user) + ' · 本页不提供完整登录历史')}
      ${rowHtml('headset', '我的申诉与进度', '封禁申诉、换绑申诉都在这里查进度', null, null, 'appeals')}
      ${rowHtml('forum', '帮助与反馈', '反馈表单暂未开放，可查看官方说明', null, null, 'feedback')}
      ${WEB_CLIENT_ASSET_ID
        ? rowActHtml('file', '当前网页构建', '标识：' + WEB_CLIENT_ASSET_ID + '。这不是电脑或手机的安装版本。',
          '<button class="btn sm ghost task-action--outline" type="button" id="pf-web-build-select" aria-controls="pf-web-build-picker" aria-expanded="false">选取网页构建标识</button>')
        : rowInfoHtml('file', '当前网页构建', '标识：未读取。这不是电脑或手机的安装版本。' + WEB_BUILD_RECHECK_NOTE)}
      ${WEB_CLIENT_ASSET_ID ? `<div id="pf-web-build-picker" class="field mt-10" hidden>
        <label for="pf-web-build-value">网页构建标识</label>
        <input id="pf-web-build-value" type="text" value="${esc(WEB_CLIENT_ASSET_ID)}" readonly autocomplete="off" aria-describedby="pf-web-build-note">
        <p id="pf-web-build-note" class="hint">只包含这次加载的网页构建标识，不含账号或设备编号。</p>
        <button class="btn sm ghost task-action--outline" type="button" id="pf-web-build-copy" aria-describedby="pf-web-build-note">复制网页构建标识</button>
        <p class="hint" id="pf-web-build-copy-status" role="status"></p>
        <button class="btn sm ghost task-action--quiet" type="button" id="pf-web-build-close" aria-keyshortcuts="Escape">关闭构建标识详情</button>
      </div>` : ''}
      ${rowActHtml('refresh', '软件发布版本', '查看 Windows 和 Android 的发布清单，不判断本机是否需要更新',
        '<button class="btn sm ghost task-action--outline" type="button" id="pf-release-check" aria-controls="pf-release-status">查看版本</button>')}
      <p class="text-sub fs-13" id="pf-release-status" role="status"></p>
      <a id="pf-release-official" class="btn sm ghost task-action--outline" href="${releaseGuideURL}" target="_blank" rel="noopener noreferrer" aria-describedby="pf-release-status" hidden>查看官网下载说明</a>
      <a class="btn sm ghost task-action--outline" href="${refreshGuideURL}" target="_blank" rel="noopener noreferrer">网页没更新？查看刷新排查</a>
      <a class="btn sm ghost task-action--outline" href="${cleanupGuideURL}" target="_blank" rel="noopener noreferrer">查看清理网页数据前的须知</a>
      ${WEB_CLIENT_ASSET_ID ? '<button class="btn sm ghost task-action--outline" type="button" id="pf-release-build-select" aria-controls="pf-web-build-picker" aria-expanded="false">选取当前网页构建</button>' : ''}
      <details class="qf-directory-manual-help" id="pf-release-addresses">
        <summary>手动查看官网发布、网页刷新与清理地址</summary>
        <p class="text-sub" id="pf-release-address-note">如果新标签页没打开，可复制地址在浏览器中手动打开；查看说明不会清除网页数据。</p>
        <label for="pf-release-page-address">官网发布说明地址</label>
        <input id="pf-release-page-address" type="text" value="${releaseGuideURL}" readonly autocomplete="off" aria-describedby="pf-release-address-note">
        <label for="pf-release-refresh-address">网页刷新排查地址</label>
        <input id="pf-release-refresh-address" type="text" value="${refreshGuideURL}" readonly autocomplete="off" aria-describedby="pf-release-address-note">
        <label for="pf-release-cleanup-address">清理网页数据前的说明地址</label>
        <input id="pf-release-cleanup-address" type="text" value="${cleanupGuideURL}" readonly autocomplete="off" aria-describedby="pf-release-address-note">
      </details>
      ${rowHtml('user', '退出登录', '', null, null, 'logout')}
      ${rowHtml('user', QF_VIEW_ON ? '注销账户' : '删除账户', QF_VIEW_ON ? '此候选版不能发起或取消注销' : '删除后数据按规则清除，此操作不可恢复', null, null, 'delete-account')}
    </div></div>
    <div class="card" id="pf-qfcore-guide"><h3>远程连接与权限</h3><p class="text-sub">QFCore 候选按设备与会话核对授权。查看、操作与剪贴板权限分开。AI 桥接暂未开放。</p><a class="btn sm ghost task-action--outline" href="https://qfremote.top/help/#qfcore-guide" target="_blank" rel="noopener noreferrer">打开内核指南</a></div>
    <div class="card" id="pf-lea"><h3>本机助手（API 密钥）</h3><div id="pf-lea-body"><div class="skel sk-h40"></div></div></div>`;
  wireProfileKey(view, lic, seq);
  mountProfileActivity(view);
  const pfEditBtn = $('#pf-edit', view);
  const pfEditorPanel = $('#pfEditorPanel', view);
  function setProfileEditorOpen(open) {
    pfEditorPanel.hidden = !open;
    pfEditBtn.setAttribute('aria-expanded', String(open));
    pfEditBtn.textContent = open ? '收起资料' : '编辑资料';
    // Keep the current inputs in place. Closing never submits or clears a draft.
    (open ? $('#pfNick', pfEditorPanel) : pfEditBtn).focus();
  }
  pfEditBtn.onclick = () => setProfileEditorOpen(pfEditorPanel.hidden);
  $('#pf-edit-close', pfEditorPanel).onclick = () => setProfileEditorOpen(false);
  // Copy only the loaded build and the explicit Web entitlement marker. Never copy a licence ID or key.
  const pfDiagBtn = $('#pf-lic-diag', view);
  if (pfDiagBtn) pfDiagBtn.onclick = async () => {
    const webEnabled = (S.license || lic).webEnabled;
    const marker = webEnabled === true ? '已标记开通' : webEnabled === false ? '未标记开通' : '未读取';
    const txt = '网页构建：' + (WEB_CLIENT_ASSET_ID || '未读取') + '\n网页开通记录：' + marker;
    try {
      await navigator.clipboard.writeText(txt);
      if (!stale()) toast('已复制最小诊断摘要。', 'ok');
    } catch (_) {
      if (!stale()) toast('复制失败，请手动记录当前网页构建。', 'err');
    }
  };
  /* ---- 个人资料（2.3.2）：统一档案展示、昵称/头像提交、审核记录与申诉 ---- */
  const pfRender = (p) => {
    if (!p) return;
    /* MOBILE-FIX 2026-11-14（V-07c）：个人资料卡不再放重复大头像，
       头像只在页顶卡一处主展示（52px，paintIdentity 同步更新）。 */
    const en = $('#pfEffNick', view); if (en) en.textContent = p.effectiveNickname || '';
    const dn = $('#pfDefaultNick', view); if (dn) dn.textContent = '默认昵称：' + (p.defaultNickname || p.username || '');
    const ln = $('#pfLoginName', view); if (ln) ln.textContent = p.username || '';
    const ni = $('#pfNick', view); if (ni && document.activeElement !== ni && ni.dataset.dirty !== '1') { ni.value = p.nickname || ''; ni.defaultValue = ni.value; const cc = $('#pfNickCount', view); if (cc) cc.textContent = String([...ni.value].length); } // IX-10 未保存不被刷新覆盖，defaultValue 为已保存基线
  };
  // 审核记录已从个人资料页下线（站长令 2026-12-12）：个人资料页不显示、不拉取
  // 审核记录；后台留痕与审核流程保留。此处不再请求 /profile/mod/records。
  const loadPfRecords = async () => {};
  const submitProfileField = async (payload, out, kind) => {
    // 核对 D4 兜底：整体包 try/catch——api() 本身永不 reject，但提交瞬间视图
    // 拆除等非 api 异常也收口到定版繁忙文案，不留未处理 rejection。
    try { return await submitProfileFieldInner(payload, out, kind); }
    catch (e) { try { if (out) out.innerHTML = `<div class="note err">${esc(PROFILE_BUSY_TEXT)}</div>`; } catch (e2) {} return false; }
  };
  const submitProfileFieldInner = async (payload, out, kind) => {
    if (stale()) return;
    const r = await api('/profile/mod/submit', { method: 'POST', json: payload });
    if (stale()) return;
    if (r.status === 200 && r.json && r.json.ok) {
      if (r.json.applied) {
        out.innerHTML = `<div class="note ok">${kind === 'nickname' ? (payload.nickname ? '昵称已保存。' : '昵称已清除。') : (payload.avatar ? '头像已更新。' : '头像已删除。')}</div>`;
        if (r.json.profile) { MyProfile = r.json.profile; S.profile = r.json.profile; if (r.json.profile.effectiveNickname) S.displayName = r.json.profile.effectiveNickname; }
        await refreshMyProfile(); pfRender(MyProfile); paintIdentity();
      } else {
        const cat = (r.json && r.json.category) || '';
        out.innerHTML = `<div class="note err">${esc(kind === 'avatar' ? ('这个头像不能用：包含' + cat + '，请换一个') : ('这个昵称不能用：包含' + cat + '，请换一个'))}</div>`;
      }
      return !!r.json.applied;
    } else if (r.status === 400 && r.json && r.json.msg) {
      out.innerHTML = `<div class="note err">${esc(r.json.msg)}</div>`;
    } else {
      out.innerHTML = `<div class="note err">${esc(PROFILE_BUSY_TEXT)}</div>`;
    }
    return false;
  };
  const nickIn = $('#pfNick', view);
  if (nickIn) {
    nickIn.addEventListener('input', () => { const cc = $('#pfNickCount', view); if (cc) cc.textContent = String([...nickIn.value].length); if (nickIn.value.trim() !== (nickIn.defaultValue || '')) nickIn.dataset.dirty = '1'; else delete nickIn.dataset.dirty; }); // IX-10
    nickIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const b = $('#pf-nick-save', view); if (b) b.click(); } }); // UX-59 回车保存
  }
  /* UX-58 提交中禁用相关按钮防重复提交，完成后恢复 */
  const pfBusy = (btns, on, label) => btns.forEach(b => { if (!b) return; if (on) { b.dataset.label = b.textContent; b.disabled = true; if (label && b === btns[0]) b.textContent = label; } else { b.disabled = false; if (b.dataset.label) b.textContent = b.dataset.label; } });
  const nickSaveBtn = $('#pf-nick-save', view);
  const nickClearBtn = $('#pf-nick-clear', view);
  if (nickSaveBtn) nickSaveBtn.onclick = async () => {
    if (nickSaveBtn.disabled) return;
    const out = $('#pfNickOut', view); const val = $('#pfNick', view).value.trim();
    if ([...val].length > 20) { out.innerHTML = '<div class="note err">昵称最多 20 字</div>'; return; }
    if (!val) { out.innerHTML = '<div class="note warn">昵称为空。如需恢复默认昵称，请点「清除昵称」。</div>'; return; }
    if (MyProfile && val === (MyProfile.nickname || '')) { out.innerHTML = '<div class="note blue">昵称没有变化，无需保存。</div>'; return; }
    pfBusy([nickSaveBtn, nickClearBtn], true, '保存中…');
    try {
      const saved = await submitProfileField({ nickname: val }, out, 'nickname'); const ni2 = $('#pfNick', view); if (saved && ni2) { ni2.defaultValue = val; if (ni2.value.trim() === val) delete ni2.dataset.dirty; else ni2.dataset.dirty = '1'; } // IX-10 成功才更新基线，请求期间新输入仍未保存
    } finally { pfBusy([nickSaveBtn, nickClearBtn], false); }
  };
  if (nickClearBtn) nickClearBtn.onclick = () => {
    if (nickClearBtn.disabled) return;
    confirmModal('清除昵称', '清除后将显示默认昵称（即登录账号名）。确定清除吗？', '清除', async () => {
      pfBusy([nickClearBtn, nickSaveBtn], true, '清除中…');
      try { const prev = nickIn ? nickIn.value : ''; const saved = await submitProfileField({ nickname: '' }, $('#pfNickOut', view), 'nickname'); if (saved && nickIn) { if (nickIn.value === prev) nickIn.value = ''; nickIn.defaultValue = ''; if (!nickIn.value) delete nickIn.dataset.dirty; else nickIn.dataset.dirty = '1'; const cc = $('#pfNickCount', view); if (cc) cc.textContent = String([...nickIn.value].length); } } // IX-10 清除失败保留输入
      finally { pfBusy([nickClearBtn, nickSaveBtn], false); }
    });
  };
  const avatarUpBtn = $('#pf-avatar-upload', view);
  const avatarDelBtn0 = $('#pf-avatar-del', view);
  const avatarFileInput = $('#pfAvatarFile', view); // r13：选图即回显文件名（原原生控件的「No file chosen」回显随控件隐藏而消失）
  if (avatarFileInput) avatarFileInput.addEventListener('change', () => { const n = $('#pfAvatarName', view); if (n) n.textContent = avatarFileInput.files[0] ? ('已选择：' + avatarFileInput.files[0].name) : '尚未选择图片'; });
  if (avatarUpBtn) avatarUpBtn.onclick = async () => {
    if (avatarUpBtn.disabled) return;
    const out = $('#pfAvatarOut', view); const f = $('#pfAvatarFile', view).files[0];
    if (!f) { out.innerHTML = '<div class="note warn">请先选择图片文件。</div>'; return; }
    if (!avatarFormatOk(f.type)) { out.innerHTML = '<div class="note err">头像只支持 PNG、JPG、WebP 或 GIF 图片，请换一张。</div>'; return; } // UX-59 选错格式即时提示
    out.innerHTML = '<div class="note blue">正在处理…</div>';
    pfBusy([avatarUpBtn, avatarDelBtn0], true, '上传中…');
    try {
      const payload = await prepareAvatar(f);
      await submitProfileField({ avatar: payload }, out, 'avatar');
    } catch (e) {
      out.innerHTML = `<div class="note err">${esc(e && e.code === 'AVATAR_TOO_LARGE' ? AVATAR_TOO_LARGE_TEXT : PROFILE_BUSY_TEXT)}</div>`;
    } finally { pfBusy([avatarUpBtn, avatarDelBtn0], false); }
  };
  const avatarDelBtn = avatarDelBtn0;
  if (avatarDelBtn) avatarDelBtn.onclick = () => {
    if (avatarDelBtn.disabled) return;
    confirmModal('删除头像', '删除后将显示默认头像。确定删除吗？', '删除', async () => {
      pfBusy([avatarDelBtn, avatarUpBtn], true, '删除中…');
      try { await submitProfileField({ avatar: null }, $('#pfAvatarOut', view), 'avatar'); }
      finally { pfBusy([avatarDelBtn, avatarUpBtn], false); }
    });
  };
  refreshMyProfile().then(me => pfRender(me));
  if (S.isAdmin) { const pa = $('#pf-admin', view); if (pa) pa.onclick = () => navigate('admin'); }
  /* G8 深色切换绑定：开关点按即翻 theme，aria-checked 由 applyTheme 全局同步；
     P0-2 遗留双入口收敛：初绘按有效主题（壳手动优先）＋同步开关只读态。 */
  const pfThemeBtn = $('#pf-theme-toggle', view);
  if (pfThemeBtn) {
    const note = $('#pf-theme-save-note', view);
    const limited = '当前页面已切换；浏览器未保存，刷新后可能恢复。';
    if (!document.documentElement.hasAttribute('data-qf-theme')) applyEffectiveTheme();
    else applyTheme(document.documentElement.getAttribute('data-theme'));
    syncPfThemeControl();
    if (pageThemeChoice) note.textContent = limited;
    pfThemeBtn.onclick = () => {
      const {theme, saved} = toggleTheme();
      note.textContent = saved ? '' : limited;
      if (saved) toast(theme === 'dark' ? '已切换到深色模式。' : '已切换到浅色模式。', 'ok');
    };
  }
  $('#pf-claim', view).onclick = () => onceFlight('transfer-claim', async () => {
    const claimBtn = $('#pf-claim', view);
    const key = $('#pf-key', view).value.trim(); const out = $('#pf-claim-out', view);
    if (!key) { out.innerHTML = '<div class="note warn">请先粘贴密钥。</div>'; return; }
    claimBtn.disabled = true;
    const r = await api('/license/api/transfer/claim', { method: 'POST', json: { key } });
    claimBtn.disabled = false;
    if (r.json && r.json.ok) { out.innerHTML = '<div class="note ok">兑换成功，密钥已归属本账号并激活。</div>'; await checkSession(true); toast('兑换成功。', 'ok'); }
    else out.innerHTML = `<div class="note err">${esc((r.json && r.json.msg) || '兑换失败，请核对密钥后重试。')}</div>`;
  });
  for (const field of view.querySelectorAll('#pf-release-addresses input[readonly]')) {
    field.addEventListener('focus', () => field.select());
  }
  const buildSelect = $('#pf-web-build-select', view);
  const buildJump = $('#pf-release-build-select', view);
  const buildPicker = $('#pf-web-build-picker', view);
  const buildValue = $('#pf-web-build-value', view);
  const buildCopy = $('#pf-web-build-copy', view);
  const buildCopyStatus = $('#pf-web-build-copy-status', view);
  if (buildSelect && buildPicker && buildValue && buildCopy && buildCopyStatus) {
    let buildPickerRevision = 0, buildOpener = buildSelect;
    buildValue.addEventListener('focus', () => buildValue.select());
    const setBuildPicker = (opening, trigger) => {
      if (opening) buildOpener = trigger || buildSelect;
      buildPickerRevision++;
      buildCopyStatus.textContent = '';
      buildPicker.hidden = !opening;
      buildSelect.setAttribute('aria-expanded', String(opening));
      buildJump?.setAttribute('aria-expanded', String(opening));
      buildSelect.textContent = opening ? '收起网页构建标识' : '选取网页构建标识';
      if (opening) {
        buildValue.focus();
      } else (trigger || buildOpener).focus();
    };
    buildSelect.onclick = () => setBuildPicker(buildPicker.hidden, buildSelect);
    if (buildJump) buildJump.onclick = () => setBuildPicker(true, buildJump);
    const buildClose = $('#pf-web-build-close', view);
    if (buildClose) buildClose.onclick = () => { if (!buildPicker.hidden) setBuildPicker(false); };
    buildCopy.onclick = async () => {
      if (buildPicker.hidden || !buildCopy.isConnected) return;
      if (profileBuildCopyPending) {
        buildCopyStatus.textContent = '仍在等待浏览器确认，您可以手动复制上面的标识。';
        return;
      }
      const revision = buildPickerRevision;
      const current = () => !stale() && (seq == null || seq === renderSeq)
        && S.route.name === 'profile' && buildCopy.isConnected
        && !buildPicker.hidden && revision === buildPickerRevision;
      profileBuildCopyPending = true;
      buildCopy.setAttribute('aria-disabled', 'true');
      buildCopyStatus.textContent = '正在等待浏览器确认复制…';
      let stalled = false, copied = false;
      const timer = setTimeout(() => {
        stalled = true;
        if (current()) buildCopyStatus.textContent = '尚未收到复制确认，可手动复制上面的标识。';
      }, 5000);
      try {
        await navigator.clipboard.writeText(WEB_CLIENT_ASSET_ID);
        copied = true;
      } catch (_) { /* Manual selection stays available. */ }
      finally {
        clearTimeout(timer);
        profileBuildCopyPending = false;
        buildCopy.removeAttribute('aria-disabled');
      }
      if (!current()) return;
      buildCopyStatus.textContent = copied ? '已复制网页构建标识。' : '未能复制，可手动复制上面的标识。';
      // A settled copy replaces the waiting notice, but a late denial does not move focus.
      if (!copied && !stalled && document.activeElement === buildCopy && document.visibilityState === 'visible') {
        buildValue.focus();
      }
    };
    buildPicker.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing || event.repeat ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || buildPicker.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      setBuildPicker(false);
    });
  }
  const releaseButton = $('#pf-release-check', view);
  const releaseStatus = $('#pf-release-status', view);
  const releaseOfficial = $('#pf-release-official', view);
  releaseButton.onclick = async () => {
    const current = () => !stale() && (seq == null || seq === renderSeq)
      && S.route.name === 'profile' && releaseButton.isConnected && releaseStatus.isConnected;
    if (!current() || releaseButton.getAttribute('aria-disabled') === 'true') return;
    releaseButton.setAttribute('aria-disabled', 'true');
    releaseStatus.textContent = '正在读取发布清单…';
    const r = await api('/release.json', { retry: false, timeoutMs: 8000 });
    if (!current()) return;
    releaseButton.removeAttribute('aria-disabled');
    // Version text alone also exists in the unfilled preview template.
    // Check the published manifest shape; this does not download or verify an installer.
    const recordedVersion = (record, windows) => {
      const v = record?.version;
      if (typeof v !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v) ||
          (record._pending != null && record._pending !== false)) return null;
      const file = windows ? `QFRemote-Setup-v${v}.exe` : `QFRemote-v${v}.apk`;
      if (record.url !== 'https://app.qfremote.top/dl/' + file ||
          !Number.isSafeInteger(record.size) || record.size <= 0 ||
          typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(record.sha256) ||
          /^([a-f0-9])\1{63}$/i.test(record.sha256)) return null;
      return v;
    };
    const publishRecord = r.json;
    const data = r.status === 200 && publishRecord?.ok !== false &&
      (publishRecord?._pending == null || publishRecord._pending === false) ? publishRecord : null;
    const win = recordedVersion(data, true), android = recordedVersion(data?.android, false);
    releaseStatus.textContent = (win || android)
      ? 'Windows：' + (win || '未确认') + '；Android：' + (android || '未确认') + '。这是发布版本，不是本机安装版本。'
      : '暂时无法确认软件发布版本。可以重新查看。';
    releaseButton.textContent = '重新查看';
    const hideOfficial = Boolean(win && android);
    const moveFocus = hideOfficial && document.activeElement === releaseOfficial;
    releaseOfficial.hidden = hideOfficial;
    if (moveFocus && document.visibilityState === 'visible') releaseButton.focus();
  };
  // The list has its own lifecycle; an unavailable read must not block the rest of Profile.
  const transferBox = $('#pf-transfers', view);
  const transferOwner = S.user;
  const transferCurrent = () => transferOwner && S.user === transferOwner && S.auth === 'in'
    && !stale() && seq === renderSeq && parseRoute().name === 'profile' && transferBox.isConnected;
  async function loadIncomingTransfers() {
    if (!transferCurrent() || transferBox.getAttribute('aria-busy') === 'true') return;
    const retry = transferBox.querySelector('[data-transfer-retry]');
    transferBox.setAttribute('aria-busy', 'true');
    if (retry) retry.setAttribute('aria-disabled', 'true');
    const result = await api('/license/api/transfers', { retry: false });
    if (!transferCurrent()) return;
    transferBox.removeAttribute('aria-busy');
    const restoreFocus = retry && document.activeElement === retry;
    const rows = result.json?.incoming;
    const valid = result.status === 200 && result.json?.ok === true && Array.isArray(rows) &&
      rows.every(row => row && row.status === 'pending' && row.to === transferOwner
        && typeof row.id === 'string' && row.id.trim() && typeof row.from === 'string' && row.from.trim()
        && typeof row.planName === 'string') && new Set(rows.map(row => row.id)).size === rows.length;
    if (!valid) {
      transferBox.innerHTML = `<div class="statebox"><b role="status">转赠列表暂时不可用</b><p>未能确认待领取的转赠，请重试。</p><button type="button" class="btn sm" data-transfer-retry>重新加载转赠</button></div>`;
      const button = transferBox.querySelector('[data-transfer-retry]');
      button.onclick = loadIncomingTransfers;
      if (restoreFocus) button.focus({preventScroll:true});
      return;
    }
    const summary = rows.length ? '待领取的转赠已更新' : '暂无待领取的转赠';
    transferBox.innerHTML = `<p class="text-sub" role="status" tabindex="-1">${summary}</p>` + (rows.length ? rows.map(row =>
      `<div class="row"><span class="tile">${ic('key')}</span><span><b>${esc(row.planName || '转赠密钥')}</b><small>来自 ${esc(row.from)} · 在上方输入框粘贴对方提供的完整密钥串即可领取</small></span></div>`
    ).join('') : '<p class="text-sub">有待领取的转赠时会显示在这里。</p>');
    if (restoreFocus) transferBox.querySelector('[role="status"]').focus({preventScroll:true});
  }
  loadIncomingTransfers();
  $('#pf-gift', view).onclick = () => {
    showModal('发起转赠', `<div class="field"><label>对方账号</label><input id="gf-to" placeholder="请输入对方完整账号"></div><p class="text-sub fs-13">转赠发起后，密钥在对方领取前仍归您使用，您可随时撤销；对方领取的那一刻，您的全部会话将被退出登录。待领取有效期 3 天。</p>`,
      [{ label: '取消' }, { label: '发起转赠', primary: true, onClick: () => onceFlight('transfer-gift', async () => {
        const to = $('#gf-to').value.trim();
        const tr = await api('/license/api/transfers');
        const tk = ((tr.json && tr.json.keys) || []).find(x => x.transferable);
        if (!tk) { toast('当前没有可转赠的密钥（仅付费密钥可转赠，每把密钥限转赠一次）。', 'err'); return; }
        const r = await api('/license/api/transfer/initiate', { method: 'POST', json: { toUsername: to, keyId: tk.keyId } });
        if (r.json && r.json.ok) toast('转赠已发起。', 'ok'); else toast((r.json && r.json.msg) || '发起失败，请核对对方账号。', 'err');
      }) }]);
  };
  $('#pf-gift-cancel', view).onclick = () => onceFlight('transfer-gift-cancel', async () => {
    const tr = await api('/license/api/transfers');
    const pend = ((tr.json && tr.json.outgoing) || []).find(t => t.status === 'pending');
    if (!pend) { toast('当前没有可撤销的转赠。', 'info'); return; }
    const r = await api('/license/api/transfer/cancel', { method: 'POST', json: { transferId: pend.id } });
    toast(r.json && r.json.ok ? '已撤销待领取转赠（不占用转赠次数）。' : ((r.json && r.json.msg) || '当前没有可撤销的转赠。'), r.json && r.json.ok ? 'ok' : 'info');
  });
  $('#pf-rebind', view).onclick = () => {
    showModal('申诉换绑设备', `<div class="field"><label>本机设备码</label><input id="rb2-dc" placeholder="在本机软件端查看"></div>
      <div class="field"><label>设备类型</label><select id="rb2-pf"><option value="pc">电脑</option><option value="mobile">手机</option></select></div>
      <div class="field"><label>账号密码（核验身份）</label><input id="rb2-pw" type="password"></div>
      <div class="field"><label>情况说明</label><textarea id="rb2-desc" rows="2"></textarea></div>`,
      [{ label: '取消' }, { label: '提交', primary: true, onClick: async () => {
        const r = await api('/license/api/rebind/submit', { method: 'POST', json: { username: S.user, password: $('#rb2-pw').value, desc: $('#rb2-desc').value, deviceCode: $('#rb2-dc').value.trim(), platform: $('#rb2-pf').value, channel: 'web' } });
        toast(r.json && r.json.ok ? '换绑申诉已提交，进度可在本页查看。' : ((r.json && r.json.msg) || '提交失败，请核对信息。'), r.json && r.json.ok ? 'ok' : 'err');
      } }]);
  };
  /* MOBILE-FIX 2026-11-14（F-01 P0）：#pfSec 8 行按行身份绑定，不用下标。
     深色模式行是开关行（rowActHtml 的 div，无 data-action），完全排除在
     操作行集合之外；7 个 button 行各按 data-action 精确绑定，删除账户行
     有独立处理。旧写法 acts[7] 按下标绑到 8 行上，致 7 行全错位、删除账户死钮。 */
  const profileGuideDialog = ({ title, note, linkLabel, addressLabel, href }) => {
    const {mask} = showModal(title, `<p>${esc(note)}</p>
      <p><a class="btn sm ghost task-action--outline" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(linkLabel)}</a></p>
      <details id="profile-guide-address" class="qf-directory-manual-help">
        <summary>手动查看官网说明地址</summary>
        <p class="hint" id="profile-guide-address-note">可选中并手动复制地址，联网后再打开。这里不会打开网页、提交申请或修改账户。</p>
        <label for="profile-guide-url">${esc(addressLabel)}</label>
        <input id="profile-guide-url" type="text" value="${esc(href)}" autocomplete="off" readonly aria-describedby="profile-guide-address-note">
        <button class="btn sm ghost task-action--quiet qf-manual-address-close" id="profile-guide-close" type="button">收起官网说明地址</button>
      </details>`, [{ label: '知道了', primary: true }]);
    wireFeedbackWebBuild(mask, 'profile-guide-url');
    wireAuthDisclosureClose(mask, 'profile-guide-address', 'profile-guide-close');
  };
  const pfSecActions = {
    'change-password': () => QF_VIEW_ON
      ? profileGuideDialog({title:'更改密码', note:'自助更改密码尚未接入此候选版，不是等待管理员批准。不要在聊天或工单里发送密码。',
          linkLabel:'查看官方账号恢复说明', addressLabel:'官网账号恢复说明地址', href:AUTH_RECOVERY_GUIDE_URL})
      : showModal('更改密码', '<p>网页暂不支持自助改密。忘记密码请走官方账号找回流程，不要在聊天或工单里发送密码。</p>', [{ label: '知道了' }, { label: '联系客服', primary: true, onClick: () => navigate('support') }]),
    'login-history': () => toast('登录记录以本页与首页显示的最近登录为准。', 'info'),
    'appeals': () => navigate('appeal'),
    'feedback': () => { feedbackEntryFocusPending = true; navigate('feedback'); },
    'logout': () => doLogout(),
    'delete-account': () => QF_VIEW_ON
      ? profileGuideDialog({title:'注销账户', note:'自助注销账户尚未接入此候选版。说明不是受理回执；15 天冷静期只是计划，当前不生效。这里不会提交或撤回申请，不要在聊天或工单里发送密码。',
          linkLabel:'查看账户注销说明', addressLabel:'官网账户注销说明地址', href:'https://qfremote.top/help/#account-closure'})
      : showModal('删除账户', '<p>删除账户为不可恢复操作。如需办理，请通过智能客服转人工提交申请，核验身份后按规则清除数据。</p>', [{ label: '知道了' }, { label: '联系客服', primary: true, onClick: () => navigate('support') }])
  };
  $('#pfSec', view).querySelectorAll('.row[data-action]').forEach((row) => { const fn = pfSecActions[row.getAttribute('data-action')]; if (fn) row.onclick = fn; });
  /* C1：本机助手（API 密钥）卡。桌面端（window.qfLea 在）显示本机链接
   * 态＋一键链接／吊销；纯浏览器显示下载桌面助手＋本账号自助链接列表。
   * 链接流程：issue 票据 → 桥交 USH → USH 设备签名调 complete 换凭据
   * （明文只进 USH）；成功后轮询 status 确认。吊销后清本机凭据。
   * 5 秒状态轮询（D7）：本页打开且已链接时，每 5 秒查一次 status；
   * 别处吊销导致 revoked 时立即清本机凭据并刷新卡片；切出本页即停。 */
  const leaBox = $('#pf-lea-body', view);
  const leaIsDesktop = !!(window.qfLea && window.qfLea.deviceInfo);
  let leaPollTimer = null;
  const leaStopPoll = () => { if (leaPollTimer) { clearTimeout(leaPollTimer); leaPollTimer = null; } };
  const leaNonce = () => {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.from(b, (x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[x % 64]).join('');
  };
  const leaLink = async (btn) => {
    btn.disabled = true; btn.textContent = '链接中…';
    try {
      const info = await window.qfLea.deviceInfo();
      if (!info || !info.device_id) { toast('无法读取本机设备信息，请重启桌面软件后重试。', 'err'); return; }
      const ush = await window.qfLea.ushStatus();
      if (!ush || ush.ok !== true) { toast('本机助手未运行，请重启桌面软件后重试。', 'err'); return; }
      const nonce = leaNonce();
      const iss = await api('/api/lea/v1/self-bind/issue', { method: 'POST', json: { device_id: info.device_id, device_name: info.device_name || '', platform: 'windows', nonce } });
      if (!iss.json || !iss.json.ok || !iss.json.ticket) { toast(apiErrText(iss, '签发绑定票据失败，请稍后再试。'), 'err'); return; }
      const res = await window.qfLea.deliverTicket({ ticket: iss.json.ticket, challenge: iss.json.challenge, account_id: S.user, device_id: info.device_id, nonce, device_name: info.device_name || '', platform: 'windows', expires_at: iss.json.expires_at, server_base: window.location.origin });
      if (!res || res.ok !== true) { toast('链接失败：' + ((res && (res.code || res.detail)) || '本机助手无响应'), 'err'); return; }
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const st = await api('/api/lea/v1/self-bind/status?device_id=' + encodeURIComponent(info.device_id));
        if (st.json && st.json.ok && st.json.status === 'active') { toast('已链接：本机助手可以远程控制这台电脑了。', 'ok'); leaRender(); return; }
        if (st.json && st.json.ok && st.json.status === 'revoked') break;
      }
      toast('链接已提交，正在确认，请稍后刷新本页查看。', 'info'); leaRender();
    } catch (e) { toast('链接失败，请稍后再试。', 'err'); }
    finally { btn.disabled = false; btn.textContent = '链接这台电脑'; }
  };
  const leaRevoke = async (btn, keyId) => {
    btn.disabled = true;
    const rr = await api('/api/lea/v1/self-bind/revoke/' + encodeURIComponent(keyId), { method: 'POST' });
    if (rr.json && rr.json.ok) {
      try { await window.qfLea.clearCredential(); } catch (e) { /* best-effort */ }
      toast('本机链接已吊销。', 'ok'); leaRender();
    } else toast(apiErrText(rr, '吊销失败，请稍后再试。'), 'err');
    btn.disabled = false;
  };
  const leaRender = async () => {
    leaStopPoll();
    if (!leaBox || !leaBox.isConnected) return;
    if (!leaIsDesktop) {
      const kr = await api('/api/lea/v1/keys');
      const sb = (kr.json && Array.isArray(kr.json.keys)) ? kr.json.keys.filter((k) => k.self_bind) : [];
      leaBox.innerHTML = `<p class="text-sub fs-13 m-6-0-10">一键链接只在桌面软件里可用：先下载安装桌面助手，登录后在本页点“链接这台电脑”，1 分钟内完成，无需任何手动命令。</p>
        <a class="btn" href="${QF_WEBSITE_URL}" target="_blank" rel="noopener">前往官网下载桌面助手</a>
        <p class="hint lea-mob-note">手机无法安装桌面助手，请在电脑上打开官网下载。</p>
        <h4 class="subh">已链接的设备</h4>${sb.length ? sb.map((k) => `<div class="row"><span class="tile">${ic('key')}</span><span><b>${esc(k.device_name || k.key_id)}</b><small>${esc(k.platform || '')} · ${esc(({ active: '使用中', revoked: '已吊销', expired: '已过期' }[k.status] || k.status || ''))} · 到期 ${k.expires_at ? fmtDate(k.expires_at) : '—'}</small></span></div>`).join('') : QFComponents.render('empty-state',{title:'暂无已链接的设备', sub:'在桌面软件里链接后，设备会出现在这里。'})}`;
      return;
    }
    let info = null;
    try { info = await window.qfLea.deviceInfo(); } catch (e) { info = null; }
    if (!info || !info.device_id) {
      leaBox.innerHTML = QFComponents.render('empty-state',{title:'无法读取本机设备信息', sub:'请重启桌面软件后重新打开本页。'});
      return;
    }
    const st = await api('/api/lea/v1/self-bind/status?device_id=' + encodeURIComponent(info.device_id));
    if (!st.json || !st.json.ok) {
      leaBox.innerHTML = `<div class="statebox"><b>本机助手服务暂时不可用</b><p>请稍后重新加载本页。</p></div><button class="btn sm" id="pf-lea-retry">重新加载</button>`;
      const rb = $('#pf-lea-retry', leaBox);
      if (rb) rb.onclick = () => leaRender();
      return;
    }
    const s = st.json;
    if (s.status === 'active') {
      leaBox.innerHTML = `<div class="row"><span class="tile">${ic('key')}</span><span><b>已链接：${esc(s.device_name || info.device_name || '本机')}</b><small>本机助手可以远程控制这台电脑 · 到期 ${s.expires_at ? fmtDate(s.expires_at) : '—'} · 到期前 7 天内自动续期</small></span><span class="ops"><button class="btn sm" id="pf-lea-revoke">吊销本机链接</button></span></div>`;
      const rb = $('#pf-lea-revoke', leaBox);
      if (rb) rb.onclick = () => leaRevoke(rb, s.key_id);
      leaPollTimer = setTimeout(async () => {
        if (!leaBox.isConnected) return;
        try {
          const st2 = await api('/api/lea/v1/self-bind/status?device_id=' + encodeURIComponent(info.device_id));
          if (st2.json && st2.json.ok && st2.json.status === 'revoked') {
            try { await window.qfLea.clearCredential(); } catch (e) { /* best-effort */ }
            toast('本机链接已在别处吊销，已清除本机凭据。', 'info');
            leaRender();
          } else leaRender();
        } catch (e) { leaRender(); }
      }, 5000);
    } else if (s.status === 'revoked') {
      try { await window.qfLea.clearCredential(); } catch (e) { /* best-effort */ }
      leaBox.innerHTML = `<div class="row"><span class="tile">${ic('key')}</span><span><b>本机链接已吊销</b><small>凭据已清除。重新链接后，本机助手才能远程控制这台电脑。</small></span><span class="ops"><button class="btn sm" id="pf-lea-link">重新链接</button></span></div>`;
      const lb = $('#pf-lea-link', leaBox);
      if (lb) lb.onclick = () => leaLink(lb);
    } else {
      leaBox.innerHTML = `<div class="row"><span class="tile">${ic('key')}</span><span><b>本机尚未链接</b><small>点一下即可链接：本机助手自动申请 API 密钥并完成绑定，全程约 1 分钟，无需任何手动命令。</small></span><span class="ops"><button class="btn sm" id="pf-lea-link">链接这台电脑</button></span></div>`;
      const lb = $('#pf-lea-link', leaBox);
      if (lb) lb.onclick = () => leaLink(lb);
    }
  };
  leaRender();
};

/* ================= 申诉（C1 收编二期·变基重建） =================
   申诉改为控制台原生组件：提交与进度查询都在本组件内完成，不再打开
   独立页或弹窗内嵌页。服务端接口一字不动——仍按登录垫片的现行契约
   以表单方式提交（POST /appeal 提交、POST /appeal/status 查进度，
   均返回整页 HTML），组件解析返回页中的结果块（.ok/.err/.status）
   后在组件内原生呈现；核验口径不变：仅账号＋密码、失败不透露细节。
   独立 /appeal 页保留为无脚本环境与直达链接的兜底，不在本组件引用。 */
function extractAppealResult(pageHtml) {
  try {
    const doc = new DOMParser().parseFromString(String(pageHtml || ''), 'text/html');
    const ok = doc.querySelector('.ok');
    if (ok) return ok.outerHTML;
    const st = doc.querySelector('.status');
    if (st && st.parentElement) return st.parentElement.innerHTML;
    const err = doc.querySelector('.err');
    if (err) return err.outerHTML;
  } catch (e) { /* 解析失败按无结果处理，调用方给正式提示 */ }
  return '';
}
function appealSafeHref(href) {
  const raw = String(href == null ? '' : href).trim();
  if (!raw || raw.charAt(0) !== '/') return '';          // 只认站内绝对路径（同时挡掉 javascript:/data:）
  if (raw.charAt(1) === '/' || raw.charAt(1) === '\\') return '';   // 挡协议相对 //evil.example
  if (/[\s\\]/.test(raw)) return '';                     // 挡空白 / 反斜杠变形
  const p = raw.split('?')[0].split('#')[0];
  if (p !== '/appeal/status' && p !== '/appeal/reset') return '';   // 只放行两类必要的站内链接
  return raw;
}
function appealSafeClass(v) {
  const s = String(v == null ? '' : v).trim();
  return /^[A-Za-z0-9_\- ]{1,120}$/.test(s) ? s : '';
}
function appealCopySafe(node, parent) {
  if (!node) return;
  if (node.nodeType === 3) { parent.appendChild(document.createTextNode(String(node.nodeValue || ''))); return; }
  if (node.nodeType !== 1) return;                       // 注释 / 处理指令一律丢弃
  const tag = node.tagName;
  if (APPEAL_DROP_TAGS.has(tag)) return;                 // 整个子树丢弃
  if (!APPEAL_OK_TAGS.has(tag)) {                        // 未知标签：拆壳保留安全子内容
    Array.prototype.slice.call(node.childNodes).forEach(n => appealCopySafe(n, parent));
    return;
  }
  if (tag === 'A') {
    const href = appealSafeHref(node.getAttribute('href'));
    if (!href) {                                         // 非法链接降级为纯文本内容
      Array.prototype.slice.call(node.childNodes).forEach(n => appealCopySafe(n, parent));
      return;
    }
    const a = document.createElement('a');
    a.setAttribute('href', href);
    a.setAttribute('rel', 'noreferrer');
    const cls = appealSafeClass(node.getAttribute('class'));
    if (cls) a.setAttribute('class', cls);
    Array.prototype.slice.call(node.childNodes).forEach(n => appealCopySafe(n, a));
    parent.appendChild(a);
    return;
  }
  const el = document.createElement(tag);
  const cls = appealSafeClass(node.getAttribute('class'));
  if (cls) el.setAttribute('class', cls);
  if (tag === 'TD' || tag === 'TH') {
    ['colspan', 'rowspan'].forEach(name => {
      const v = node.getAttribute(name);
      if (v && /^\d{1,3}$/.test(v)) el.setAttribute(name, v);
    });
  }
  Array.prototype.slice.call(node.childNodes).forEach(n => appealCopySafe(n, el));
  parent.appendChild(el);
}
function sanitizeAppealHtml(html) {
  const out = document.createElement('div');
  try {
    const tpl = document.createElement('template');
    tpl.innerHTML = String(html || '');
    Array.prototype.slice.call(tpl.content.childNodes).forEach(n => appealCopySafe(n, out));
  } catch (e) { return ''; }
  return out.innerHTML;
}
function renderAppeal(box, opts) {
  opts = opts || {};
  box.innerHTML = `<div class="card mt-16"><h3>账号申诉</h3>
    <p class="text-sub fs-13x5 mb-12">账号被冻结或封禁时可在此提交申诉。身份核验仅使用账号与密码，核验不会登录账号；核验不通过时不会透露具体原因。申诉次数上限：永久封禁 2 次、其他情形 3 次（同一事项）。</p>
    <div class="tabs mb-14" role="tablist" aria-label="账号申诉操作"><button type="button" class="on" id="ap-tab-new" role="tab" aria-selected="true" aria-controls="ap-new">提交申诉</button><button type="button" id="ap-tab-q" role="tab" aria-selected="false" aria-controls="ap-q" tabindex="-1">申诉进度</button></div>
    <div id="ap-new" role="tabpanel" aria-labelledby="ap-tab-new">
      <div class="field"><label for="ap-user">账号</label><input id="ap-user" autocomplete="username" placeholder="请输入账号"></div>
      <div class="field"><label for="ap-pass">账号密码（仅用于核验身份）</label><input id="ap-pass" type="password" autocomplete="current-password" placeholder="请输入密码"></div>
      <div class="field"><label for="ap-email">联系邮箱</label><input id="ap-email" type="email" autocomplete="email" placeholder="用于接收处理结果通知"></div>
      <div class="field"><label for="ap-desc">情况说明</label><textarea id="ap-desc" rows="3" placeholder="请说明账号被冻结或封禁的情况"></textarea></div>
      <div class="field"><label for="ap-newev">新的证据或补充说明（再次申诉时必填，首次申诉可留空）</label><textarea id="ap-newev" rows="2"></textarea></div>
      <button class="btn block" id="ap-btn" type="button">提交申诉</button>
      <div class="mt-12" id="ap-out" role="status"></div>
    </div>
    <div id="ap-q" role="tabpanel" aria-labelledby="ap-tab-q" hidden>
      <div class="field"><label for="apq-user">账号</label><input id="apq-user" autocomplete="username" placeholder="请输入账号"></div>
      <button class="btn block" id="apq-btn" type="button">查询进度</button>
      <div class="mt-12" id="apq-out" role="status"></div>
    </div>
  </div>`;
  const tabNew = $('#ap-tab-new', box), tabQ = $('#ap-tab-q', box);
  const secNew = $('#ap-new', box), secQ = $('#ap-q', box);
  const showSec = (q) => {
    secNew.hidden = !!q; secQ.hidden = !q;
    [tabNew, tabQ].forEach((tab, n) => {
      const selected = n === Number(!!q);
      tab.classList.toggle('on', selected);
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    if (q) { const u = $('#ap-user', box).value.trim(); if (u && !$('#apq-user', box).value) $('#apq-user', box).value = u; }
  };
  tabNew.onclick = () => showSec(false);
  tabQ.onclick = () => showSec(true);
  [tabNew, tabQ].forEach(tab => tab.addEventListener('keydown', event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const k = event.key;
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(k)) return;
    event.preventDefault();
    const query = k === 'End' || ((k === 'ArrowLeft' || k === 'ArrowRight') && tab === tabNew);
    showSec(query);
    (query ? tabQ : tabNew).focus();
  }));
  if (opts.user) $('#ap-user', box).value = opts.user;
  const wireStatusLinks = (outBox) => {
    outBox.querySelectorAll('a[href^="/appeal/status"]').forEach(a => {
      a.addEventListener('click', (ev) => {
        ev.preventDefault();
        let u = '';
        try { u = new URL(a.getAttribute('href'), location.origin).searchParams.get('u') || ''; } catch (e) { /* 用已填账号兜底 */ }
        if (u) $('#apq-user', box).value = u;
        showSec(true);
        $('#apq-user', box).focus();
        $('#apq-btn', box).click();
      });
    });
  };
  $('#ap-btn', box).onclick = async () => {
    const out = $('#ap-out', box);
    const user = $('#ap-user', box).value.trim();
    const pass = $('#ap-pass', box).value;
    const email = $('#ap-email', box).value.trim();
    const desc = $('#ap-desc', box).value.trim();
    const newev = $('#ap-newev', box).value.trim();
    if (!user || !pass || !email || !desc) { out.innerHTML = '<div class="note err">账号、密码、联系邮箱、情况说明均须填写。</div>'; return; }
    const btn = $('#ap-btn', box); if (btn.disabled) return; btn.disabled = true; btn.textContent = '正在提交…';
    const r = await api('/appeal', { method: 'POST', form: { username: user, password: pass, email, desc, newev } });
    if (r.networkError) {
      /* POST /appeal 非幂等且不自动重发（见 api() 白名单），网络中断时提交可能
         已被受理；提示先查进度再决定是否重提，避免白白消耗申诉次数。 */
      out.innerHTML = '<div class="note err">提交结果未知：网络中断，本次提交可能已被服务器受理。请先到「申诉进度」查询，确认未受理后再重新提交，以免消耗申诉次数。</div>';
      btn.disabled = false; btn.textContent = '提交申诉';
      return;
    }
    const html = r.text ? extractAppealResult(r.text) : '';
    const safe = html ? sanitizeAppealHtml(html) : '';
    if (safe) {
      out.innerHTML = safe; wireStatusLinks(out);
      /* 第二批：提交成功后锁定按钮防重复消耗申诉次数，改动表单内容才解锁 */
      btn.disabled = true; btn.textContent = '已提交（修改内容后可再提交）';
      ['#ap-desc', '#ap-newev', '#ap-email'].forEach(sel => { const el = $(sel, box); if (el) el.addEventListener('input', () => { btn.disabled = false; btn.textContent = '提交申诉'; }, { once: true }); });
    }
    /* 未能取得明确结果块（5xx/页面形态变化等）：提交可能已受理并计次，
       一律按「结果未知」引导先查进度，不提示直接重提（N-6，C-02 同口径）。 */
    else { out.innerHTML = '<div class="note err">提交结果未知：未收到明确的提交结果，本次提交可能已被服务器受理。请先到「申诉进度」查询，确认未受理后再重新提交，以免消耗申诉次数。</div>'; btn.disabled = false; btn.textContent = '提交申诉'; }
  };
  $('#apq-btn', box).onclick = async () => {
    const out = $('#apq-out', box);
    const user = $('#apq-user', box).value.trim();
    if (!user) { out.innerHTML = '<div class="note err">请输入账号。</div>'; return; }
    const btn = $('#apq-btn', box); if (btn.disabled) return;
    btn.disabled = true; btn.textContent = '正在查询…';
    out.replaceChildren();
    out.setAttribute('aria-busy','true');
    const r = await api('/appeal/status', { method: 'POST', form: { username: user } });
    if (!out.isConnected) return;
    btn.disabled = false; btn.textContent = '查询进度';
    out.removeAttribute('aria-busy');
    if ($('#apq-user', box).value.trim() !== user) {
      out.textContent = '查询账号已更改，请重新查询。';
      return;
    }
    if (r.networkError) { out.innerHTML = '<div class="note err">查询未完成：网络中断，请检查网络后重试。</div>'; return; }
    const html = r.status === 200 && r.ok === true && r.text ? extractAppealResult(r.text) : '';
    const safe = html ? sanitizeAppealHtml(html) : '';
    out.innerHTML = safe || '<div class="note err">未能确认申诉进度，请稍后重新查询。</div>';
  };
  if (opts.openQuery) showSec(true);
}
Views.appeal = function (view) {
  view.innerHTML = `<h1 class="pt">申诉与进度</h1><p class="psub">账号被冻结或封禁时在此提交申诉，并可查询处理进度。身份核验仅使用账号与密码。</p><div id="apRoot"></div>`;
  renderAppeal($('#apRoot', view), { user: S.user || '' });
};

/* ================= 站长管理 ================= */
Views.admin = async function (view, param, seq) {
  if (S.isAdmin !== true) {
    view.innerHTML = `<h1 class="pt">站长管理</h1><div class="card"><div class="statebox"><b>无权访问</b><p>本页仅站长账号可见。当前账号没有站长权限，相关入口不会出现在导航中。</p></div></div>`;
    return;
  }
  view.innerHTML = `<h1 class="pt">站长管理</h1><p class="psub">仅站长账号可见。本页提供待办和近期记录摘要；各项明细从本页入口打开。</p><div id="admBody"><div class="card"><div class="skel sk-h60"></div></div></div>`;
  /* P2-022 修复：原接线按不存在的字段读数（overview.pendingOrders 等、appeals.appeals），
     且从未调用 /admin/api/assistant，导致统计恒显「—」、申诉恒空、API 卡误报未开通。
     现按服务端真实返回对齐：overview={keys,bans,orders,deviceReviews}、appeals={pending,recent}、
     assistant={token,counts,recentDone}、users={users}、orders={orders,enabled}。 */
  /* 2026-11-13 修：原 5 个接口串行 await，GET 各带 30 秒超时×2 次重试，
     最坏 5×60 秒骨架屏才渲染，与 /admin 页「正在加载…」卡死同族。现并行
     拉取、单次尝试（retry:false），最坏 30 秒出结果；api() 本身永不抛，
     下游已按 json 缺失兜底，Promise.all 安全。 */
  // WEB244 e5d8f54 R05：请求前保存本次容器与路由代次，迟到回包不找新容器
  const box = $('#admBody', view);
  const admGen = S.sessGen;
  const [ov, ap, as, us, od] = await Promise.all([
    api('/admin/api/license/overview', { retry: false }),
    api('/admin/api/appeals', { retry: false }),
    api('/admin/api/assistant', { retry: false }),
    api('/admin/api/users', { retry: false }),
    api('/admin/api/orders', { retry: false }),
  ]);
  if (!box || !box.isConnected || (seq != null && seq !== renderSeq) || S.route.name !== 'admin' || admGen !== S.sessGen) return;
  // 每个统计按实际结构独立核对。旧台账行不是注册账号，二审也不是待一审。
  const cntNames = { order: '付款订单', appeal: '申诉', rebind: '换绑申请', device_review: '设备异常', forum: '论坛待审', support: '客服工单', profile_mod: '资料申诉', growth: '邀请活动', owner_notice: '站长通知' };
  const rows = (items, valid) => Array.isArray(items) && items.every(item => item && typeof item === 'object' && !Array.isArray(item) && valid(item));
  const hasStatus = item => typeof item.status === 'string' && item.status.length > 0;
  const confirmed = (r, validate) => r.status === 200 && r.json && r.json.ok === true && validate(r.json);
  const valid = new Map([
    [ov, confirmed(ov, j => rows(j.deviceReviews, hasStatus))],
    [ap, confirmed(ap, j => rows(j.pending, a => a.status === 'pending' && typeof a.username === 'string' && a.username.trim()) && Array.isArray(j.recent))],
    [as, confirmed(as, j => j.token && ['active','revoked','none'].includes(j.token.status)
      && j.counts && Object.keys(cntNames).every(k => Number.isSafeInteger(j.counts[k]) && j.counts[k] >= 0)
      && rows(j.recentDone, item => typeof item.type === 'string'))],
    [us, confirmed(us, j => rows(j.users, u => typeof u.login === 'string' && u.login.trim() && typeof u.exists === 'boolean'))],
    [od, confirmed(od, j => rows(j.orders, o => hasStatus(o) && Number.isFinite(o.createdAt)
      && (o.status !== 'reviewing' || o.stage === 1 || o.stage === 2)))],
  ]);
  const okOf = r => valid.get(r) === true;
  const numOrUnknown = (ok, n) => ok ? String(n) : '—';
  const admErrs = [['概览',ov],['申诉',ap],['助手队列',as],['用户',us],['订单',od]].filter(x=>!okOf(x[1])).map(x=>x[0]);
  const admErrHtml = admErrs.length ? `<div class="note err" role="status" style="margin-bottom:12px">以下数据加载失败（${esc(admErrs.join('、'))}），请刷新重试，不要当作暂无待办。</div>` : '';
  const appeals = okOf(ap) ? ap.json.pending : [];
  const counts = okOf(as) ? as.json.counts : {};
  const tok = okOf(as) ? as.json.token : {};
  const recentDone = okOf(as) ? as.json.recentDone : [];
  const userCount = okOf(us) ? us.json.users.filter(u => u.exists).length : 0;
  const orderList = okOf(od) ? od.json.orders : [];
  const pendReview = orderList.filter(x => x.status === 'reviewing' && x.stage === 1).length;
  const dayStr = ts => new Date(ts).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
  const todayOrders = orderList.filter(x => x.createdAt && dayStr(x.createdAt) === dayStr(Date.now())).length;
  const pendAnomaly = okOf(ov) ? ov.json.deviceReviews.filter(x => x.status === 'pending').length : 0;
  const tokText = !okOf(as) ? '未知' : (tok.status === 'active' ? '已启用' : (tok.status === 'revoked' ? '已吊销' : '未生成'));
  const cntLine = Object.keys(cntNames).map(k => cntNames[k] + ' ' + numOrUnknown(okOf(as), counts[k])).join(' · ');
  const doneHtml = recentDone.slice(0, 5).map(e => `<div class="text-sub fs-13 mt-6">${esc(cntNames[e.type] || e.type || '')} · ${esc(e.refId || '')} · ${esc(e.handledBy || '')} · ${esc(e.result || '')}${e.handledAt ? ' · ' + fmtDate(e.handledAt) : ''}</div>`).join('');
  box.innerHTML = admErrHtml + `
    <div class="grid3">
      ${QFComponents.render('stat-card',{heading:'待处理摘要', note:'订单待一审仅统计最近 80 条返回记录；完整情况请打开订单台账。', metrics:[
        {value:numOrUnknown(okOf(od), pendReview), label:'新订单待一审'},
        {value:numOrUnknown(okOf(ap), appeals.length), label:'申诉待裁定'},
        {value:numOrUnknown(okOf(as), counts.support || 0), label:'客服求助'}
      ]})}
      ${QFComponents.render('stat-card',{heading:'账号与近期记录', note:'今日按北京时间统计，最多检查最近 80 条订单；异常登录仅统计最近 20 条返回记录。两项均非全量。', metrics:[
        {value:numOrUnknown(okOf(us), userCount), label:'列表中的账号'},
        {value:numOrUnknown(okOf(od) && validOrderTimes, todayOrders), label:'摘要中的今日订单'},
        {value:numOrUnknown(okOf(ov), pendAnomaly), label:'摘要中的异常登录待复核'}
      ]})}
      <div class="card"><h3>站长 API</h3><p class="text-sub fs-13x5">助手事件接口：新订单、新申诉、异常登录、客服求助、换绑与论坛待审统一入队，助手经接口先审，疑难上交站长。</p><div class="mt-10 fs-13x5">令牌状态：<b>${esc(tokText)}</b>${tok.createdAt ? ' · 生成于 ' + fmtDate(tok.createdAt) : ''}${tok.lastUsedAt ? ' · 最近调用 ' + fmtDate(tok.lastUsedAt) : (tok.lastUsedAt === null ? ' · 尚无调用' : '')}</div><div class="fs-13x5 mt-6">待处理：${esc(cntLine)}</div>${doneHtml}</div>
    </div>
    ${okOf(od) && !validOrderTimes ? '<div class="note warn" role="status">部分订单没有有效提交时间，摘要中的今日订单数无法确认；待一审统计仍按返回状态显示。</div>' : ''}
    <div class="card"><h3>待办队列（申诉）</h3>${!okOf(ap) ? QFComponents.render('empty-state',{title:'申诉队列加载失败', sub:'暂时无法确认待办申诉，请刷新重试，不要当作暂无待办。'}) : (appeals.length ? '<div class="tblwrap"><table><tr><th>类型</th><th>账号</th><th>内容</th><th>时间</th></tr>' + appeals.slice(0, 10).map(a => `<tr class="cursor-pointer" data-go="__admin" data-anchor="appeals"><td><span class="tag">${esc(a.type === 'rebind' ? '换绑设备' : (a.type || '申诉'))}</span></td><td>${esc(a.username || a.user || '')}</td><td>${esc(a.desc || a.reason || '')}</td><td>${a.createdAt ? fmtDate(a.createdAt) : ''}</td></tr>`).join('') + '</table></div>' : QFComponents.render('empty-state',{title:'暂无待办申诉', sub:'新的申诉、换绑与异常登录复核将汇总到这里，并同步进入站长 API 事件队列。'}))}</div>
    <div class="grid2"><div class="card"><h3>账号管理</h3>
      ${rowHtml('users', '用户列表与搜索', '改名、改密、冻结、封禁（危险操作均需二次确认并留痕）', '__admin', 'users')}
      ${rowHtml('users', '创建账号', '站长手动开户：填写账号与初始密码，3 天试用以发放回执为准', '__admin', 'create')}
      ${rowHtml('key', '发放密钥', '必须选择来源：付费 / 免费，无默认。网页版远控须真实付费并具备有效授权', '__admin', 'lic-user')}
      ${rowHtml('key', '生成密钥（不绑账号）', '生成不绑账号的密钥串，复制交付对方，首个兑换的账号即归属', '__admin', 'genkey')}
      ${rowHtml('shield', '封禁与冻结台账', '含设备封禁与异常登录复核', '__admin', 'lic-overview')}</div>
    <div class="card"><h3>内容与服务审核</h3>
      ${rowHtml('forum', '论坛审核', '待审帖子与评论（与论坛同一队列）；禁言解封见下方原生入口', 'forum')}
      ${rowHtml('headset', '客服收件箱', '人工工单回复与关闭', 'support')}
      ${rowHtml('cart', '订单台账', '订单号全局唯一登记，一号一钥', '__admin', 'payOrders')}
      ${rowHtml('shield', '登录申诉', '冻结/封禁申诉裁定', '__admin', 'appeals')}
      ${rowHtml('users', '换绑申诉', '换绑设备申诉裁定', '__admin', 'rebind')}
      ${rowHtml('shield', '设备异常', '异常登录待复核', '__admin', 'devices')}
      ${rowHtml('users', '资料申诉', '昵称/头像审核申诉裁定', '__admin', 'orders')}
      ${rowHtml('users', '邀请活动', '活动状态、邀请关系与官方邀请码（只读）', '__admin', 'growth')}
      ${rowHtml('key', '站长 API', '助手令牌与事件队列', '__admin', 'api')}</div></div>
    <div class="card"><h3>论坛禁言管理（原生入口）</h3><p class="text-sub fs-13x5">与论坛同一队列同一数据源；解除禁言只清禁言状态，30 天内驳回计数保留，再被驳回梯度会重新禁言。账号解封不自动清除论坛禁言。</p><div id="admForumMute"><div class="skel sk-h60"></div></div></div>
    <div class="note err">危险操作口径：封禁、回收密钥等操作执行前二次确认，执行后在台账留痕，界面可查。界面用词统一使用「封禁」。</div>`;
  box.querySelectorAll('[data-go]').forEach(el => el.addEventListener('click', () => { const g = el.getAttribute('data-go'); if (g === '__admin') { const an = el.getAttribute('data-anchor'); location.href = '/admin' + (an ? '#' + an : ''); } else { navigate(g); } }));
  /* 论坛解禁原生入口（2026-12-13 补改线5）：站长管理内直接看禁言名单并解封，
     不再只跳转论坛页。数据源＝论坛 /admin/queue 的 muted（同一队列），
     解封调同一 /admin/mute {mode:'clear'}；先经 SSO 建立论坛站长会话。 */
  const paintMute = async () => {
    const el = $('#admForumMute', box); if (!el) return;
    await forumEnsureSession();
    if (!el.isConnected || S.route.name !== 'admin') return;
    const q = await api('/api/forum/admin/queue', { retry: false });
    if (!el.isConnected || S.route.name !== 'admin') return;
    if (q.status !== 200 || !q.json || q.json.ok !== true || !rows(q.json.muted, m => typeof m.user === 'string' && m.user.trim())) { el.innerHTML = '<div class="statebox"><b>禁言名单加载失败</b><p>' + esc('论坛管理队列暂时不可用，请刷新重试，不要当作无人禁言。') + '</p><button class="btn sm" id="admMuteRetry">重新加载</button></div>'; const rb = $('#admMuteRetry', el); if (rb) rb.onclick = paintMute; return; }
    const muted = (q.json.muted || []).filter(Boolean);
    el.innerHTML = muted.length ? muted.map(m => `<div class="row"><span class="tile">${ic('shield')}</span><span><b>${esc(m.user || '')}</b><small>30 天驳回 ${esc(String(m.rejects30d == null ? '—' : m.rejects30d))} 次 · ${m.permanent ? '永久禁言' : '禁言到 ' + (m.until ? fmtDate(m.until) : '—')}</small></span><button class="btn sm" data-unmute="${esc(m.user || '')}">解除禁言</button></div>`).join('') : QFComponents.render('empty-state',{title:'当前无人被禁言', sub:'论坛梯度禁言出现时将列在这里，可直接解除。'});
    el.querySelectorAll('[data-unmute]').forEach(b => b.onclick = () => { const u = b.getAttribute('data-unmute'); confirmModal('解除论坛禁言', '确定解除账号 ' + u + ' 的论坛禁言吗？只清禁言状态，30 天内驳回计数保留。', '解除禁言', async () => { const r = await forumFetch('/api/forum/admin/mute', { method: 'POST', json: { username: u, mode: 'clear' } }); if (r.status === 200 && r.json && r.json.ok === true && r.json.mute && r.json.mute.permanent === false && r.json.mute.until === null) { toast('已解除禁言：' + u, 'ok'); paintMute(); } else toast('未确认解除结果，请先刷新名单核对。', 'err'); }); });
  };
  paintMute();
};

/* 走查/调试钩子（只暴露无副作用的界面动作） */
window.__qf = { toast, navigate, themeContext: currentThemeContext, setDrawer: (o) => setDrawer(o), state: () => ({ auth: S.auth, route: S.route, user: S.user }) };

/* ================= 启动 ================= */
(function boot() {
  if (QF_INDEPENDENT_SIGNIN_UNWIRED) {
    // Do not start the shared app account, notification or cache bootstrap.
    S.auth = 'out';
    showAuth('login-unavailable');
    return;
  }
  SavedCred.load(); // WEB244 8222058：启动即洗掉旧版落盘密码
  /* W-05：注册晚绑定钩子（早层经 QFHooks 调应用壳函数，见 qf-schema.js）。 */
  QFHooks.clearAccountTheme = () => notifyThemeContext(true);
  QFHooks.toast = toast; QFHooks.showShell = showShell; QFHooks.showAuth = showAuth;
  QFHooks.sessionDied = sessionDied; QFHooks.forceGate = forceGate; QFHooks.doLogout = doLogout;
  QFHooks.checkSessionInner = checkSessionInner; QFHooks.teardownSession = teardownSession;
  QFHooks.invalidateNodeMap = invalidateNodeMap;
  QFHooks.chatResetAll = () => { try { if (typeof chatResetAll === 'function') chatResetAll(); } catch (e) {} };
  QFHooks.renderAppeal = (box, opts) => { if (typeof renderAppeal === 'function') renderAppeal(box, opts); };
  QFHooks.showSupportGuest = (box) => { if (Views && typeof Views.support === 'function') Views.support(box, null, 0, { guest: true }); };
  QFHooks.navigate = navigate;
  QFHooks.closeAllModals = closeAllModals; QFHooks.resetNavOverlays = resetNavOverlays; // WEB244 e5d8f54 V02/M02/D02
  applyEffectiveTheme(); // P0-2（2026-11-17）：接管后按有效主题落 theme（壳手动优先，见 qf-runtime.js）；旧 applyTheme(getTheme()) 绕过壳手动，登录瞬间会把工具栏已切的手动主题闪回本机偏好，须等 getThemeState 异步纠正。首屏防闪白另由 index.html 内联脚本负责。
  // P0-2：壳内运行时向主进程取一次初始主题并订阅推送（工具栏手动模式须立即同步内容页；
  // 纯浏览器下 window.qfLea 不存在，走偏好/系统两层，不受影响）
  try { if (window.qfLea && typeof window.qfLea.onTheme === 'function') { window.qfLea.onTheme((resolved, mode) => onShellTheme(resolved, mode)); } } catch (e) {}
  try { if (window.qfLea && typeof window.qfLea.getThemeState === 'function') { window.qfLea.getThemeState().then((s) => { if (s) onShellTheme(s.resolved, s.mode); }).catch(() => {}); } } catch (e) {}
  $('#burgerBtn').innerHTML = ic('menu');
  $('#bellBtn').innerHTML = ic('bell');
  $('#topSearch').innerHTML = ic('search') + '<input id="topSearchIn" placeholder="搜索功能" aria-label="搜索功能">'; // r13：手机 390px 下搜索框实测仅 111px、原占位「搜索功能或关键词…」需 204px 被夹断；16px 字号不可缩（iOS 聚焦放大），改短占位＋CSS 隐藏 .grow 后搜索框约 212px、占位完整显示
  $('#burgerBtn').addEventListener('click', () => setDrawer(!drawerOpen));
  $('#bellBtn').title = '公告（论坛官方公告）';
  $('#bellBtn').setAttribute('aria-label', '公告（论坛官方公告）');
  $('#bellBtn').addEventListener('click', () => {
    if (S.auth === 'in') { forumBoard = 'announcements'; navigate('forum', null, { force: true }); }   // UX-KA 已在论坛时切公告板块须强制重渲，不走同路由不重建
    else toast('版本公告在论坛官方公告中发布，登录后可查看。', 'info');
  });
  // One toggle per activation. UX-KA 浮层打开焦点进首项，Esc 回 chip。
  const chip = $('#acctChip'), menu = $('#acctMenu');
  const openAccountMenu = (last = false) => {
    menu.classList.add('open');
    chip.setAttribute('aria-expanded', 'true');
    const items = menu.querySelectorAll('[role="menuitem"]');
    const target = items[last ? items.length - 1 : 0];
    if (target) target.focus();
  };
  chip.addEventListener('click', () => {
    if (menu.classList.contains('open')) closeAcctMenu(true);
    else openAccountMenu();
  });
  chip.addEventListener('keydown', e => {
    if (e.key === 'Tab') { if (menu.classList.contains('open')) closeAcctMenu(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault(); openAccountMenu(e.key === 'ArrowUp');
  });
  menu.addEventListener('keydown', e => {
    if (e.key === 'Tab') {
      // Tab / Shift+Tab leave the popup from its trigger in the normal tab order.
      // Do not prevent the browser's sequential focus movement.
      closeAcctMenu(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
    if (!items.length) return;
    e.preventDefault();
    const offset = e.key === 'ArrowDown' ? 1 : -1;
    const index = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 :
      (items.indexOf(document.activeElement) + offset + items.length) % items.length;
    items[index].focus();
  });
  menu.addEventListener('click', e => {
    // The official website is a native link (no data-nav handler).
    if (e.target.closest?.('a[role="menuitem"]')) closeAcctMenu(true);
  });
  menu.addEventListener('focusout', e => {
    // A redraw can temporarily remove the focused element; renderNavs restores it.
    if (e.relatedTarget && e.relatedTarget !== chip && !menu.contains(e.relatedTarget)) closeAcctMenu();
  });
  initServiceProbe();
  document.addEventListener('visibilitychange', () => {   // WEB244 7246e0d P2-1 切前台复查（30 秒节流）
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - _lastSessionOkAt < 30000) return;
    if (S.auth === 'in') checkSession(true, { force: true });
    else if (!ManualLogout.is() && !BanLock.active()) checkSession(true, { force: true }).then(ok => { if (ok && S.auth === 'in') _landAfterLogin(); }).catch(() => {});
  });
  /* UX-KA 搜索建议：输入即出多结果列表供选择（点击/↑↓+Enter），
     多结果时 Enter 不再擅自跳第一条；单结果 Enter 直达；Esc 关列表焦点回输入框。
     建议池走路由注册表（标题+kw，含 3.0 原别名词），admin 项仅站长可见。
     浮层内联样式只用 token 变量（W-01 无色值字面量）。 */
  (function initTopSearch() {
    const input = $('#topSearchIn'), wrap = $('#topSearch');
    if (!input || !wrap) return;
    wrap.style.position = 'relative';
    const list = document.createElement('div');
    list.id = 'topSearchList'; list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', '搜索建议');
    list.style.display = 'none';
    wrap.appendChild(list);
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', 'topSearchList'); input.setAttribute('aria-autocomplete', 'list');
    let items = [], active = -1, composing = false;
    const pool = () => Object.keys(QF_ROUTES)
      .filter(r => routeMeta(r).search !== false && (!routeMeta(r).adminOnly || S.isAdmin))
      .map(r => ({ route: r, label: routeMeta(r).title, kw: routeMeta(r).kw || '' }));
    const close = () => { list.style.display = 'none'; list.innerHTML = ''; items = []; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
    const paint = () => {
      list.innerHTML = items.length ? items.map((it, i) =>
        `<button type="button" role="option" tabindex="-1" id="topSearchOpt-${i}" aria-selected="${i === active}" data-route="${it.route}" style="display:flex;width:100%;text-align:left;border:0;padding:10px 14px;font:inherit;font-size:14px;cursor:pointer;background:${i === active ? 'var(--tint)' : 'var(--card)'};color:var(--tx)">${esc(it.label)}<small style="margin-left:auto;color:var(--sub)">${esc(routeMeta(it.route).parent ? routeMeta(routeMeta(it.route).parent).title : '')}</small></button>`).join('')
        : '<div style="padding:10px 14px;font-size:14px;color:var(--sub)">未找到相关功能，请从主菜单进入。</div>';
      list.style.display = 'block'; input.setAttribute('aria-expanded', 'true');
      if (active >= 0) {
        input.setAttribute('aria-activedescendant', 'topSearchOpt-' + active);
        const item = list.children[active];
        if (item && item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
        if (item && item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
          list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
      } else input.removeAttribute('aria-activedescendant');
    };
    const search = (q) => {
      const all = pool();
      const rank = (it) => it.label === q ? 0 : it.label.startsWith(q) ? 1 : it.label.includes(q) ? 2 : (it.kw.toLowerCase().includes(q.toLowerCase()) || q.includes(it.label)) ? 3 : 9;
      items = all.map(it => ({ it, r: rank(it) })).filter(x => x.r < 9).sort((a, b) => a.r - b.r).map(x => x.it).slice(0, 8);
      active = -1; paint();
    };
    const pick = (route) => {
      if (!pool().some(it => it.route === route)) { close(); return; }
      close(); input.value = ''; input.blur(); navigate(route);
    };
    // 只在完整点击后导航。鼠标按下仅保留输入焦点，不提交，触屏仍可纵向浏览。
    const optionAt = e => e.target.closest?.('[data-route]');
    list.addEventListener('mousedown', e => {
      if (e.button === 0 && optionAt(e)) e.preventDefault();
    });
    list.addEventListener('click', e => {
      const entry = optionAt(e);
      if (!composing && e.button === 0 && entry) pick(entry.dataset.route);
    });
    const refresh = () => {
      const q = input.value.trim();
      if (document.activeElement === input && !composing && q) search(q);
      else close();
    };
    input.addEventListener('compositionstart', () => { composing = true; close(); });
    input.addEventListener('compositionend', () => {
      composing = false;
      if (document.activeElement === input) refresh();
    });
    input.addEventListener('input', e => { if (!e.isComposing) refresh(); });
    input.addEventListener('focus', refresh);
    // 不用延时关闭：旧 blur 定时器不能收掉后来重新打开的建议。
    wrap.addEventListener('focusout', e => {
      if (!wrap.contains(e.relatedTarget)) { composing = false; close(); }
    });
    document.addEventListener('pointerdown', e => { if (!wrap.contains(e.target)) close(); });
    window.addEventListener('hashchange', close);
    input.addEventListener('keydown', (e) => {
      if (composing || e.isComposing || e.keyCode === 229) return;  // 不截获输入法确认、取消或候选选择。
      if (e.key === 'Escape') { if (list.style.display !== 'none') { e.preventDefault(); e.stopPropagation(); close(); input.focus(); } return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!items.length) return;
        e.preventDefault();
        active = e.key === 'ArrowDown' ? Math.min(active + 1, items.length - 1)
          : (active < 0 ? items.length - 1 : Math.max(active - 1, 0));
        paint(); return;
      }
      if (e.key !== 'Enter') return;
      const q = input.value.trim();
      if (!q) { toast('请输入要搜索的功能。', 'info'); return; }   // V01 空搜索不导航
      if (!items.length) search(q);
      if (!items.length) { toast('未找到相关功能，请从主菜单进入。', 'info'); return; }
      if (active >= 0) { pick(items[active].route); return; }
      if (items.length === 1) { pick(items[0].route); return; }
      active = 0; paint();   // 多结果：高亮第一条等用户确认/选择，不擅自跳转
    });
  })();
  // W-04：首屏 boot data——服务端在 index.html 里注入 window.__QF_BOOT__
  //（用户/设备列表/在线状态/主题偏好）时直接播种 store，首屏不再多轮请求
  // 才渲染；无注入时 qfApplyBootData() 返回 null，原有缓存＋校验流程不变。
  // 注入点在服务端渲染 index.html 的一侧（nginx 静态根目录 /opt/qfremote-webapp
  // 目前为纯静态文件，注入须由发版/部署线加渲染步）。
  const bootData = qfApplyBootData();
  const savedCache = Cache.load();
  const cache = bootData && bootData.user ? Object.assign({}, savedCache && savedCache.user === bootData.user ? savedCache : {}, { user: bootData.user }) : savedCache;
  // W-10：启动时先读 IndexedDB 设备快照播种 store（离线先放行），联网后
  // Views.devices 回填新数据；跨标签页的 docs/草稿更新经 QFLocal 广播同步
  // （只接更新的、输入框为空的草稿，不覆盖本页正在打的字）。W-04 的
  // QFNotifier（ETag 条件轮询）同时启动。
  try {
    const snapshotUser = cache && cache.user;
    if (snapshotUser && !ManualLogout.is()) QFLocal.load('docs', qfAccountStorageKey('devices', snapshotUser)).then((snap) => {
      if (S.user === snapshotUser && snap && snap.user === snapshotUser && Array.isArray(snap.value) && snap.value.length && !bootData) QFStore.seedDocs({ devices: snap.value });
    }).catch(() => {});
    QFLocal.onBroadcast((m) => {
      if (!m || typeof m.type !== 'string' || !m.payload || !S.user || m.payload.user !== S.user) return;
      if (m.type === 'docs:devices' && Array.isArray(m.payload.value)) {
        if ((m.payload.updatedAt || 0) > (QFStore._devicesAt || 0)) {
          QFStore._devicesAt = m.payload.updatedAt;
          QFStore.seedDocs({ devices: m.payload.value });
          try { const p = QFLocal.save('docs', qfAccountStorageKey('devices', S.user), m.payload); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) {}
        }
      } else if (m.type.indexOf('draft:chat:') === 0) {
        const peer = m.type.slice('draft:chat:'.length);
        const input = document.getElementById('chInput');
        if (peer && CH && CH.currentWith === peer && input && !input.value && m.payload.text) input.value = m.payload.text;
      }
    });
    QFNotifier.start();
  } catch (e) {}
  if (ManualLogout.is()) {
    // P1-4a（2026-11-11）：上次是手动登出（持久标记在）——页面可能在登出
    // 中途重载过，缓存仍在但内存标记已丢；绝不能按缓存复活壳，直接出登录
    // 表单。标记留到一次真实新登录再清（doLogin），多次重载仍出表单。
    Cache.clear();
    S.auth = 'out'; // 与 doLogout 落点一致：本页即已登出态，不留 'unknown'
    showAuth('login', { notice: '您已退出登录。' });
   } else if (cache && cache.user && ((bootData && bootData.user) || (cache.at && Date.now() - cache.at < 7*86400000))) {
    // 同账号只复用展示快照，待当前服务器确认资格后才显示业务壳。
    S.auth = 'in'; S.user = cache.user;
    // W-04 服务端注入：boot data 比缓存新——注入带了的字段不许缓存回填盖掉。
    // 原写法 S.license = cache.license 在缓存无 license 时会把 qfApplyBootData
    // 刚播种的 boot 快照清成 undefined（isAdmin 同理被 !!cache.isAdmin 清成
    // false）；注入没带的字段才回填。S.user 不动（换账号判定归 checkSession）。
    S.displayName = (bootData && bootData.displayName) ? bootData.displayName : (cache.displayName || cache.user);
    S.isAdmin = (bootData && typeof bootData.isAdmin === 'boolean') ? bootData.isAdmin : cache.isAdmin === true;
    if (!bootData || !bootData.license) S.license = cache.license;
    S.points = cache.points;
    // The cache is a display hint, not evidence that a returning account may
    // view normal business content. Await current /me before drawing a shell.
    waitingForColdIdentity = true;
    const probe = {};
    checkSession(true, { noDied: true, probe }).then(ok => {
      waitingForColdIdentity = false;
      if (probe.gated || BanLock.active()) return;
      if (probe.signInUnavailable) { S.auth = 'out'; showAuth('login-unavailable', { hint: probe.signInHint }); return; }
      if (!ok || !probe.confirmed) { S.auth = 'out'; showAuth('login', { notice: '暂时无法确认登录状态，请重新登录或稍后再试。' }); return; }
      if (presentRestricted(S.license)) return;
      // Restore only ordinary entry pages for the same server-confirmed
      // account. Do not restore an old account's destination or session.
      const returnToEntry = QF_VIEW_ON && S.user === cache.user &&
        (location.hash === '#devices' || location.hash === '#apikeys');
      if (!returnToEntry) location.hash = '#home';
      showShell();
    }).catch(() => { waitingForColdIdentity = false; if (!BanLock.active()) { S.auth = 'out'; showAuth('login'); } });   // WEB244 7246e0d P2-4 异常落登录表单不空白
  } else {
    // X2R7 冷启动：首次身份判定本身递增 sessGen（200 新身份、401/403 拒绝
    // 均然），启动前保存的代数必然对不上——旧守卫把首次判定误判为竞态提前
    // 返回，无缓存新浏览器停在加载页（503 不递增才正常出登录页）。防竞态
    // 改看当前呈现：主壳或 authRoot（登录/注册/受限门/强制下线门）已有人
    // 接管呈现才让位；无人呈现时按当前身份落点，首次判定必呈现目标界面。
    const probe = {};
    const presentColdBoot = (ok) => {
      const shell = document.getElementById('shellRoot');
      const auth = document.getElementById('authRoot');
      if ((shell && !shell.hidden) || (auth && !auth.hidden && auth.childElementCount)) return;
      if (BanLock.active() || presentRestricted(S.license)) return;
      if (ok && S.auth === 'in') _landAfterLogin();
      else showAuth(probe.signInUnavailable ? 'login-unavailable' : 'login', { hint: probe.signInHint });
    };
    checkSession(true, { probe }).then(presentColdBoot)
      .catch(() => presentColdBoot(S.auth === 'in')); // P0-J 移植：异常落登录表单不卡加载
  }
})();
