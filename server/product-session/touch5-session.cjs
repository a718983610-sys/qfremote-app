'use strict';
const {randomUUID}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {createReceiptMatcher}=require('./touch5-receipt.cjs');
const BIND=['account','device','session','revision'];
const AUTH=[...BIND,'hostKey'];
const scopes=new Map([['tap','input'],['key','input'],['double','input'],['right','input'],
  ['move','input'],['click','input'],['doubleClick','input'],['rightClick','input'],['leftDown','input'],['leftUp','input'],
  ['down','input'],['up','input'],['dclick','input'],['rclick','input'],['wheel','input'],
  ['scroll','input'],['copy','clipboard:read-host'],['paste','clipboard:write-host']]);
const now=()=>Math.floor(performance.timeOrigin+performance.now());
const no=Object.freeze({state:'unavailable'});
const equal=(a,b,k)=>!!a&&!!b&&k.every(x=>a[x]===b[x]);
const small=x=>typeof x==='string'&&x.length>0&&x.length<=256;
const text=x=>typeof x==='string'&&x.length<=65536&&Buffer.byteLength(x)<=65536;
const exact=(v,keys)=>v!==null&&typeof v==='object'&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const point=x=>typeof x==='number'&&x>=0&&x<=1;
const code=/^(?:Key[A-Z]|Digit[0-9]|Numpad[0-9]|F(?:[1-9]|1[0-2])|Arrow(?:Left|Right|Up|Down)|Enter|Escape|Backspace|Delete|Home|End|PageUp|PageDown|Tab|Space|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash)$/;
const mods=new Set(['Control','Shift','Alt','Meta']);
function clean(a,p) {
  if(a==='copy')return exact(p,[])?{}:null;
  if(a==='down'||a==='up'||a==='click'||a==='dclick'||a==='rclick')return exact(p,[])?{}:null;
  if(a==='wheel'){
    if(!exact(p,['delta','dx'])||!Number.isInteger(p.delta)||!Number.isInteger(p.dx)||
       Math.abs(p.delta)>1200||Math.abs(p.dx)>1200||(p.delta===0&&p.dx===0))return null;
    return {delta:p.delta,dx:p.dx};
  }
  if(a==='paste'||a==='key'){
    if(exact(p,['text'])&&text(p.text))return {text:p.text};
    if(a==='key'&&exact(p,['code','modifiers'])&&typeof p.code==='string'&&code.test(p.code)&&
        Array.isArray(p.modifiers)&&p.modifiers.length<=4&&p.modifiers.every(m=>mods.has(m))&&
        new Set(p.modifiers).size===p.modifiers.length)
      return {code:p.code,modifiers:Object.freeze([...p.modifiers])};
    return null;
  }
  if(!['tap','double','right','scroll','move','click','doubleClick','rightClick','leftDown','leftUp'].includes(a)||!p||typeof p!=='object')return null;
  if(a==='move'){
    if(!exact(p,['dx','dy'])||!Number.isInteger(p.dx)||!Number.isInteger(p.dy)||
        Math.abs(p.dx)>2000||Math.abs(p.dy)>2000||(p.dx===0&&p.dy===0))return null;
    return {dx:p.dx,dy:p.dy};
  }
  if(['click','doubleClick','rightClick','leftDown','leftUp'].includes(a)){
    return exact(p,[])?{}:null;
  }
  if(!point(p.x)||!point(p.y))return null;
  if(a==='scroll'){
    const hasAxis=Object.hasOwn(p,'axis');
    if(exact(p,['x','y','delta','dx'])){
      return Number.isInteger(p.delta)&&Number.isInteger(p.dx)&&Math.abs(p.delta)<=1200&&
        Math.abs(p.dx)<=1200&&(p.delta!==0||p.dx!==0)?{x:p.x,y:p.y,delta:p.delta,dx:p.dx}:null;
    }
    if(!exact(p,hasAxis?['x','y','delta','axis']:['x','y','delta']))return null;
    if(hasAxis&&p.axis!=='x'&&p.axis!=='y')return null;
    return Number.isInteger(p.delta)&&p.delta!==0&&Math.abs(p.delta)<=1200
      ?{x:p.x,y:p.y,delta:p.delta,...(hasAxis?{axis:p.axis}:{})}:null;
  }
  if(!exact(p,['x','y']))return null;
  return {x:p.x,y:p.y};
}
function snapshot(read,handle) {
  try {
    const r=read(handle);
    if(!r||typeof r.then==='function')return null;
    const result=Object.fromEntries(AUTH.map(k=>[k,r[k]]));
    return BIND.every(k=>small(result[k]))&&typeof result.hostKey==='string'&&/^[a-f0-9]{64}$/.test(result.hostKey)?Object.freeze(result):null;
  }catch{return null;}
}

/** Private composition seams. The caller must supply server-owned authenticated
 * handles, fresh live authority, and a host executor that honors abort and
 * verifies the complete receipt including clipboard text. No HTTP listener,
 * claim-to-handle conversion, transport, or implicit provider is installed. */
function createTouchSessionBroker({authority,host}={}) {
  if(typeof authority?.current!=='function'||typeof authority?.permits!=='function'||
     typeof host?.execute!=='function'||typeof host?.verify!=='function')return null;
  const read=authority.current.bind(authority), permit=authority.permits.bind(authority);
  const execute=host.execute.bind(host), verify=host.verify.bind(host);
  const holders=new WeakMap(), busy=new Map();
  return handle=>{
    if(!handle||typeof handle!=='object')return null;
    const prior=holders.get(handle);
    const bind=snapshot(read,handle);
    if(!bind)return null;
    if(prior)return equal(prior.bind,bind,AUTH)?prior.port:null;
    const key=JSON.stringify([bind.account,bind.device,bind.session]);
    const publicBind=Object.freeze(Object.fromEntries(BIND.map(k=>[k,bind[k]])));
    let pending=null,closed=false,active=null,issued=0;
    const current=s=>{try{return !closed&&equal(snapshot(read,handle),bind,AUTH)&&
      permit(handle,s,bind)===true;}catch{return false;}};
    const port=Object.freeze({
      permits:(scope,b)=>equal(b,publicBind,BIND)&&current(scope),
      begin(action,b){
        if(!equal(b,publicBind,BIND)||!scopes.has(action)||issued>=4096||!current(scopes.get(action))||
            active||busy.has(key)||(pending&&now()<pending.deadline))return null;
        issued++;
        const id=randomUUID();
        pending=Object.freeze({...publicBind,action,id,deadline:now()+4000,hostKey:bind.hostKey});
        return id;
      },
      async finish(action,id,b,payload){
        const serverReceivedAtMs=now();
        const op=pending;
        if(!op||op.action!==action||op.id!==id||!equal(b,publicBind,BIND))return no;
        pending=null;
        const s=scopes.get(action);
        let data;
        try{data=clean(action,payload);}catch{return no;}
        if(!data||!current(s)||now()>=op.deadline||busy.size>=64||busy.has(key))return no;
        const controller=new AbortController();
        active=controller;
        busy.set(key,controller);
        const signal=controller.signal;
        const time=setTimeout(()=>controller.abort(),Math.max(0,op.deadline-now()));
        const watch=setInterval(()=>{if(!current(s))controller.abort();},200);
        let abort;
        const stop=new Promise(resolve=>{abort=()=>resolve(null);signal.addEventListener('abort',abort,{once:true});});
        const work=Promise.resolve().then(()=>{
          if(signal.aborted||!current(s)||now()>=op.deadline)return null;
          return execute(bind,op,Object.freeze(data),signal);
        }).catch(()=>null).finally(()=>{
          if(busy.get(key)===controller)busy.delete(key);
          if(active===controller)active=null;
        });
        try {
          const raw=await Promise.race([work,stop]);
          if(!raw||signal.aborted||!current(s)||now()>=op.deadline)return no;
          const r=Object.freeze(Object.fromEntries([...AUTH,'action','id','status','editable','text'].map(k=>[k,raw[k]])));
          const decide=createReceiptMatcher(op,{
            permits:current,isTrusted:()=>equal(r,op,AUTH)&&verify(bind,op,raw,r,data)===true
          });
          const out=decide(r,now());
          if(out.state!=='applied'||!current(s)||now()>=op.deadline||
              (action==='copy'&&!text(r.text)))return no;
          const replyTiming=['scroll','move'].includes(action)&&raw.timing&&typeof raw.timing==='object'?raw.timing:null;
          const timing=replyTiming?(()=>{
            const fin=x=>Number.isFinite(x)?Math.round(x*1000)/1000:null;
            const t={serverReceivedAtMs:fin(serverReceivedAtMs),serverReplyAtMs:fin(now())};
            for(const k of ['hostReceivedAtMs','hostPerformStartAtMs','hostPerformEndAtMs','hostPerformMs'])t[k]=fin(replyTiming[k]);
            return t;
          })():null;
          return Object.freeze({...publicBind,id,action,...out,...(action==='copy'?{text:r.text}:{}),...(timing?{timing}:{})});
        } catch {return no;}
        finally {
          clearTimeout(time);clearInterval(watch);
          signal.removeEventListener('abort',abort);
        }
      },
      close(){closed=true;pending=null;active?.abort();}
    });
    holders.set(handle,{bind,port});
    return port;
  };
}
module.exports={createTouchSessionBroker,normalizeTouchPayload:clean,touchScope:action=>scopes.get(action)};
