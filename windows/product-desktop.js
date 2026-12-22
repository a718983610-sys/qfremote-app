'use strict';
(() => {
  const byId = id => document.getElementById(id);
  const panel=byId('panel'), status=byId('status'), detail=byId('detail'), list=byId('devices');
  const refresh=byId('refresh'), next=byId('next'), stop=byId('stop'), canvas=document.querySelector('canvas');
  const api=window.qfrProduct;
  const mode=document.querySelector('header .tag'),modeNote=document.querySelector('.foot span');
  byId('feedback')?.addEventListener('click',async()=>{
    if(!await api?.feedback?.())byId('feedback-note').textContent='请在浏览器打开 qfremote.top/#feedback。';
  });
  function showScope(actions=[]){
    const input=actions.some(a=>['tap','key','double','right','scroll'].includes(a));
    const clipboard=actions.some(a=>a==='copy'||a==='paste');
    if(mode)mode.textContent=input?'已授权控制':clipboard?'剪贴板已授权':'只读模式';
    if(modeNote)modeNote.textContent=input||clipboard?'只有已授权的操作可发送，结果以宿主回执为准。':
      '只读查看不会向对方发送键盘或鼠标操作。';
    canvas.setAttribute('aria-label',input?'远程桌面，可操作':'远程桌面，只读画面');
  }
  const dark=matchMedia('(prefers-color-scheme: dark)');
  const theme=()=>document.documentElement.dataset.theme=dark.matches?'dark':'light';
  theme();dark.addEventListener('change',theme);
  let epoch=0, disposeTouch=null, waitingForNetwork=false;
  let isSignedIn=false, manualDisconnected=false, activeSlot=null, resumeTarget=null, reconnecting=false, reconnectTimer=null;
  const RECONNECT_DELAYS=[300,1000,2500];
  function clearReconnect(){
    if(reconnectTimer!==null){clearTimeout(reconnectTimer);reconnectTimer=null;}
    reconnecting=false;
  }
  function say(title,copy,kind='empty') {
    panel.dataset.kind=kind;
    status.textContent=title;detail.textContent=copy;
  }
  function reset() {
    epoch++;if(disposeTouch){disposeTouch();disposeTouch=null;}
    showScope();
    list.replaceChildren();
    canvas.hidden=true;canvas.width=1;canvas.height=1;
    next.hidden=stop.hidden=true;refresh.hidden=false;refresh.disabled=false;
  }
  function mountTouch(ticket, actions) {
    if(!Array.isArray(actions)||!actions.length)return;
    showScope(actions);
    const live=()=>ticket===epoch&&!canvas.hidden;
    const available=action=>live()&&actions.includes(action);
    const ctr=document.createElement('div'),input=document.createElement('input'),feedback=document.createElement('span');
    const abort=new AbortController(),opts={signal:abort.signal};
    input.type='text';input.autocomplete='off';input.setAttribute('aria-label','远端文字输入');
    feedback.setAttribute('role','status');
    const buttons=new Map();
    const add=(name,action,fn)=>{
      if(!actions.includes(action))return;
      const button=document.createElement('button');button.type='button';button.textContent=name;
      button.addEventListener('click',fn,opts);ctr.append(button);buttons.set(name,{action,button});
    };
    const run=async(action,payload={})=>{
      if(!available(action))return;
      const r=await api.touch(action,payload);
      if(!available(action))return;
      feedback.textContent=r.state==='applied'?'宿主已确认':'宿主未确认';
      if(r.state==='applied'&&action==='tap'&&r.openKeyboard===true&&available('key'))input.focus();
      return r;
    };
    add('键盘','key',()=>{if(available('key'))input.focus();});
    if(actions.includes('key'))ctr.append(input);
    add('发送文字','key',async()=>{const text=input.value;if(!text)return;const r=await run('key',{text});if(r?.state==='applied'&&input.value===text)input.value='';});
    add('复制电脑文本','copy',()=>run('copy'));add('粘贴到电脑','paste',()=>run('paste'));
    ctr.append(feedback);canvas.after(ctr);
    if(actions.includes('key'))canvas.tabIndex=0;
    const initialTouch=canvas.style.touchAction;
    let start=null,previous=null,timer=null;
    const clear=()=>{clearTimeout(timer);previous=null;timer=null;};
    const releasePointer=()=>{
      const id=start?.id;
      start=null;clear();
      if(id!==undefined&&canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
      canvas.style.touchAction=initialTouch;
    };
    // Main-process availability is authoritative; only contract the mounted scope.
    let refreshing=false;
    const refreshScope=async()=>{
      if(!live()||refreshing||abort.signal.aborted)return;
      refreshing=true;
      let next=[];
      try { const r=await api.touch('availability'); if(r?.state==='ready'&&Array.isArray(r.actions))next=r.actions; }
      catch { /* unavailable means no enabled control */ }
      finally { refreshing=false; }
      if(!live()||abort.signal.aborted)return;
      const remaining=actions.filter(action=>next.includes(action));
      if(remaining.length===actions.length)return;
      actions=remaining;
      showScope(actions);
      for(const {action,button} of buttons.values())if(!actions.includes(action))button.remove();
      if(!actions.includes('tap'))releasePointer();
      if(!actions.includes('key')){
        input.value='';input.blur();input.remove();
        if(document.activeElement===canvas)canvas.blur();
        canvas.removeAttribute('tabindex');
      }
    };
    const scopeWatch=setInterval(refreshScope,250);
    // Atomic key strokes only: no global hook, no held-key lifecycle in this slice.
    canvas.addEventListener('keydown',e=>{
      if(!e.isTrusted||!available('key')||e.repeat||e.isComposing||e.key==='Escape'||e.key==='Tab'||e.metaKey)return;
      const modifiers=['Shift','Alt','Control'].filter(k=>e.getModifierState(k));
      e.preventDefault();void run('key',{code:e.code,modifiers});
    },opts);
    const move=(action,e,delta)=>{
      const r=canvas.getBoundingClientRect();if(!r.width||!r.height)return;
      const x=Math.min(1,Math.max(0,(e.x-r.left)/r.width)),y=Math.min(1,Math.max(0,(e.y-r.top)/r.height));
      void run(action,delta===undefined?{x,y}:{x,y,delta});
    };
    if(actions.includes('tap'))canvas.style.touchAction='none';
    canvas.addEventListener('pointerdown',e=>{
      if(!e.isPrimary){start=null;clear();return;}
      if(!available('tap')||e.button!==0||!e.isTrusted)return;
      start={x:e.clientX,y:e.clientY,t:performance.now(),id:e.pointerId};canvas.setPointerCapture(e.pointerId);
    },opts);
    canvas.addEventListener('pointerup',e=>{
      if(!start||start.id!==e.pointerId||!e.isTrusted)return;
      const end={x:e.clientX,y:e.clientY,t:performance.now()},prior=previous;
      const dx=end.x-start.x,dy=end.y-start.y,elapsed=end.t-start.t;
      start=null;clear();
      if(Math.max(Math.abs(dx),Math.abs(dy))>=12){if(Math.abs(dy)>Math.abs(dx))move('scroll',end,Math.max(-1200,Math.min(1200,Math.round(-dy))));return;}
      if(elapsed>=500){move('right',end);return;}
      if(prior&&end.t-prior.t<=350&&Math.hypot(end.x-prior.x,end.y-prior.y)<=20){move('double',end);return;}
      if(prior)move('tap',prior);
      previous=end;timer=setTimeout(()=>{clear();move('tap',end);},350);
    },opts);
    canvas.addEventListener('pointercancel',()=>{start=null;clear();},opts);
    disposeTouch=()=>{clearInterval(scopeWatch);releasePointer();abort.abort();input.value='';showScope();canvas.removeAttribute('tabindex');ctr.remove();};
  }
  function blocked(reason='directory') {
    reset();
    if (!api) {
      refresh.disabled=true;
      return say('当前版本无法核验设备','只读服务未接入，本次没有连接设备。');
    }
    if (reason==='offline'||navigator.onLine===false) {
      waitingForNetwork=true;
      refresh.disabled=true;
      return say('网络已断开','没有显示远程画面。网络恢复后可手动刷新设备。');
    }
    waitingForNetwork=false;
    if (reason==='view') return say('未能打开只读画面','没有显示远程画面。可刷新设备后再试。');
    if (reason==='stop') return say('未能确认远端已停止','本机画面已清除。请在网络正常后核对连接状态。');
    say('暂时无法核验账号与设备','没有打开远程画面。请在账号服务可用后刷新设备。');
  }
  function row(d) {
    const el=document.createElement('li');
    const device=document.createElement('div'), name=document.createElement('strong');
    const category=document.createElement('p'), id=document.createElement('code');
    device.className='device';
    name.textContent=d.name;id.textContent=d.id;
    category.append(d.platform+' · ',id);device.append(name,category);
    const state=document.createElement('span'), dot=document.createElement('span');
    state.className='state';dot.className='dot';
    const allowed=d.available===true;
    if (allowed) state.classList.add('available');
    state.append(dot,!d.online?'离线':d.busy?'使用中':allowed?'在线':'只读查看未开放');
    const button=document.createElement('button');
    button.type='button';button.textContent='只读查看';button.disabled=!allowed;
    button.setAttribute('aria-label','只读查看 '+d.name+' · '+d.id);
    button.addEventListener('click',()=>view(d.slot));
    el.append(device,state,button);
    return el;
  }
  async function load(more=false) {
    manualDisconnected=false;clearReconnect();
    if (navigator.onLine===false) return blocked('offline');
    reset();const ticket=epoch;refresh.disabled=true;
    say('正在核验账号与设备','仅显示当前账号已获授权的设备。');
    try {
      const p=await (more?api.next():api.list());
      if (epoch!==ticket) return;
      if (p.state!=='directory') return blocked();
      refresh.disabled=false;next.hidden=!p.more;
      if (!p.devices.length) return say('暂无可查看的设备','当前账号未查到已授权的设备。');
      say('已获授权的设备','如果设备同名，请核对名称下方的设备编号。','list');
      list.replaceChildren(...p.devices.map(row));
    } catch (_) { if (epoch===ticket) blocked(); }
  }
  const draw=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  async function view(slot) {
    manualDisconnected=false;clearReconnect();
    if(slot) activeSlot=slot;
    reset();const ticket=epoch;
    refresh.hidden=true;stop.hidden=false;stop.focus();
    say('正在等待首帧','核对通过后才会显示画面。','view');
    try {
      let packet=await (slot?api.view(slot):api.resume()), first=true;
      while (ticket===epoch) {
        if (packet.state==='ended') {activeSlot=null;reset();say('本次查看已结束','需要继续时，请刷新设备。');return;}
        if (packet.state==='renewing') {
          if(disposeTouch){disposeTouch();disposeTouch=null;}
          canvas.hidden=true;canvas.width=1;canvas.height=1;
          first=true;say('正在重新核验只读权限','收到新画面后才会继续显示。','view');
          await draw();await draw();
          if(ticket!==epoch)return;
          packet=await api.pull(packet.turn);continue;
        }
        if (packet.state!=='frame') return blocked('view');
        const {width,height,pixels,turn,id}=packet;
        if (!Number.isInteger(width)||width<1||width>960||!Number.isInteger(height)||height<1||height>540||
            !(pixels instanceof Uint8Array)||pixels.length!==width*height*4) throw Error('invalid frame');
        if (canvas.width!==width || canvas.height!==height) { canvas.width=width; canvas.height=height; }
        const ctx=canvas.getContext('2d',{alpha:false});
        ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels),width,height),0,0);
        canvas.hidden=false;
        await draw();
        if (first) await draw();
        if (ticket!==epoch) return;
        if (first) {
          const access=typeof api.touch==='function'?await api.touch('availability'):{state:'unavailable'};
          if(ticket!==epoch)return;
          if(access.state==='ready'&&access.actions?.length){mountTouch(ticket,access.actions);say('远程会话','设备编号：'+id,'view');}
          else say('正在只读查看','设备编号：'+id,'view');
          first=false;
        }
        packet=await api.pull(turn);
      }
    } catch (_) {
      if (epoch===ticket) {blocked('view');api.stop().catch(()=>{});}
    }
  }
  async function disconnect() {
    manualDisconnected=true;waitingForNetwork=false;activeSlot=null;resumeTarget=null;clearReconnect();
    reset(); const ticket=epoch;
    refresh.disabled=true;say('正在停止查看','已清除画面。');
    try {
      const reply=await api.stop();
      if (epoch!==ticket) return;
      if (reply.state!=='stopped') return blocked('stop');
      refresh.disabled=false;refresh.focus();
      say('已停止查看','不会自动重新连接。请刷新设备后再选择。');
    } catch (_) { if (epoch===ticket) blocked('stop'); }
  }
  refresh.addEventListener('click',()=>load());
  next.addEventListener('click',()=>load(true));
  stop.addEventListener('click',disconnect);
  window.addEventListener('keydown',e=>{if (e.key==='Escape' && !stop.hidden) disconnect();});
  const welcome=byId('welcome'),workspace=byId('workspace');
  let register=false;
  function signedIn(value){
    isSignedIn=Boolean(value);
    if(!isSignedIn){waitingForNetwork=false;activeSlot=null;resumeTarget=null;clearReconnect();}
    if(!welcome)return;
    welcome.hidden=value;workspace.hidden=!value;
    byId('password').value='';
  }
  if(welcome){
    const submit=byId('submit'),change=byId('switch'),message=byId('auth-message');
    change.onclick=()=>{
      register=!register;
      byId('form-title').textContent=register?'创建账号':'账号登录';
      submit.textContent=register?'注册并登录':'登录';
      change.textContent=register?'已有账号，返回登录':'创建账号';
      message.textContent=register?'账号使用 3–64 个英文字母、数字或 . _ -，密码至少 8 位。':'';
      byId('password').autocomplete=register?'new-password':'current-password';
    };
    submit.onclick=async()=>{
      if(!api?.login){message.textContent='请在 QFRemote 客户端登录。';return;}
      if(!byId('account').value.trim() || !byId('password').value){message.textContent='请输入账号和密码。';return;}
      change.disabled=submit.disabled=true;
      message.textContent='正在核对账号与服务…';
      const request=api.login(register?'register':'login',byId('account').value.trim(),byId('password').value);
      byId('password').value='';
      const ok=await request;
      change.disabled=submit.disabled=false;
      if(!ok){message.textContent='登录未获确认。请核对网络、账号和密码后重试。';return;}
      if(register)change.click();
      message.textContent='';
      signedIn(true);load();
    };
    byId('password').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)submit.click();};
    byId('logout').onclick=()=>{reset();signedIn(false);api?.logout?.();};
    signedIn(false);
  }
  if (!api) {blocked();return;}
  function attemptReconnect(attempt=0){
    if(!reconnecting)return;
    if(!isSignedIn||manualDisconnected||navigator.onLine===false){clearReconnect();return;}
    const target=resumeTarget;
    reset();const ticket=epoch;refresh.disabled=true;
    say('网络已恢复，正在自动重连…','第 '+(attempt+1)+' 次尝试恢复设备连接。');
    api.list().then(p=>{
      if(!reconnecting||epoch!==ticket||!isSignedIn||manualDisconnected)return;
      if(p?.state==='directory'){
        clearReconnect();resumeTarget=null;
        if(target?.slot){
          const matched=(p.devices||[]).find(d=>d.slot===target.slot||d.id===target.slot);
          if(matched){view(matched.slot||target.slot);return;}
        }
        refresh.disabled=false;next.hidden=!p.more;
        if(!p.devices.length){say('暂无可查看的设备','当前账号未查到已授权的设备。');return;}
        say('已获授权的设备','网络已恢复，设备列表已自动刷新。','list');
        list.replaceChildren(...p.devices.map(row));
        return;
      }
      scheduleNextReconnect(attempt);
    }).catch(()=>{
      if(!reconnecting||epoch!==ticket)return;
      scheduleNextReconnect(attempt);
    });
  }
  function scheduleNextReconnect(attempt){
    if(!reconnecting||!isSignedIn||manualDisconnected||navigator.onLine===false){clearReconnect();return;}
    if(attempt+1>=RECONNECT_DELAYS.length){
      clearReconnect();resumeTarget=null;reset();
      refresh.disabled=false;
      say('自动重连未成功','请手动点击刷新设备重试。');
      return;
    }
    reconnectTimer=setTimeout(()=>{reconnectTimer=null;attemptReconnect(attempt+1);},RECONNECT_DELAYS[attempt+1]);
  }
  window.addEventListener('pagehide',()=>{clearReconnect();resumeTarget=null;reset();api.stop().catch(()=>{});});
  window.addEventListener('offline',()=>{
    clearReconnect();
    resumeTarget=(isSignedIn&&!manualDisconnected)?{slot:activeSlot}:null;
    blocked('offline');api.stop().catch(()=>{});
  });
  window.addEventListener('online',()=>{
    if(!waitingForNetwork||navigator.onLine===false||!isSignedIn||manualDisconnected||reconnecting)return;
    waitingForNetwork=false;reconnecting=true;
    reconnectTimer=setTimeout(()=>{reconnectTimer=null;attemptReconnect(0);},RECONNECT_DELAYS[0]);
  });
  api.onReset(reason=>{
    if (reason==='unavailable'&&api.login){reset();signedIn(false);return;}
    if (reason==='resume') return view(null);
    if (reason==='hidden'||reason==='refresh') {reset();say('画面已清除','请刷新设备。');return;}
    blocked();
  });
  if(!welcome||!api.login){signedIn(true);load();}
})();
