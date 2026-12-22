'use strict';
(() => {
  const byId = id => document.getElementById(id);
  const panel=byId('panel'), status=byId('status'), detail=byId('detail'), list=byId('devices');
  const pageJump=byId('jump-to-next'), pageTop=byId('directory-top');
  const pageCount=byId('directory-page-count'), stopDirectory=byId('stop-directory-wait');
  const refresh=byId('refresh'), next=byId('next'), stop=byId('stop'), canvas=document.querySelector('canvas');
  // Renderer and preload can come from different versions after an update.
  const bridge=window.qfrProduct;
  let api=bridge && ['list','view','stop','onReset'].every(method=>typeof bridge[method]==='function')
    ? bridge : null;
  const target=byId('view-target'), help=byId('bridge-help');
  const firstDeviceHelp=byId('first-device-help'), versionHelp=byId('directory-version-help');
  const networkGuide=byId('offline-network-guide');
  networkGuide?.addEventListener('click',event=>{
    if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    const disclosure=byId('official-feedback');
    if(disclosure) disclosure.open=true;
  });
  const helpPanels=[help,firstDeviceHelp,versionHelp];
  const helpOwnsFocus=el=>helpPanels.some(panel=>panel?.contains(el));
  // All of these shortcuts write to the same OS clipboard. A panel may
  // hide its receipt, but it cannot cancel an already issued OS write.
  let helpClipboardAttempt=null;
  const helpCopyControls=[];
  function markHelpCopyBusy(busy) {
    for (const {copy,receipt,blockedMessage} of helpCopyControls) {
      if (busy) copy.setAttribute('aria-disabled','true');
      else {
        copy.removeAttribute('aria-disabled');
        if (receipt.textContent===blockedMessage) receipt.textContent='';
      }
    }
  }
  function wireHelpCopy(container, isVisible, {
    readValue=input=>input.defaultValue, subject='地址', success='已复制官方地址。'
  }={}) {
    const input=container.querySelector('input[readonly]');
    const copy=container.querySelector('[data-help-copy]');
    const receipt=container.querySelector('[data-help-copy-status]');
    input?.addEventListener('focus',()=>input.select());
    if (!input || !copy || !receipt) return ()=>{};
    const blockedMessage='另一项复制还在等待确认。可手动复制上方'+subject+'；不会自动重试。';
    helpCopyControls.push({copy,receipt,blockedMessage});
    let pending=null, waitingNotice=null;
    const resetCopy=()=>{
      pending=null;
      if (waitingNotice!==null) clearTimeout(waitingNotice);
      waitingNotice=null;
      receipt.textContent='';
    };
    copy.addEventListener('click',async()=>{
      if (pending || !isVisible()) return;
      if (helpClipboardAttempt) {
        receipt.textContent=blockedMessage;
        return;
      }
      const value=readValue(input);
      if (!value) return;
      const attempt={};
      pending=helpClipboardAttempt=attempt;
      // An older success is not a receipt for the current clipboard value.
      for (const control of helpCopyControls) control.receipt.textContent='';
      markHelpCopyBusy(true);
      receipt.textContent='正在复制，也可手动复制上方'+subject+'。';
      let showedManualFallback = false;
      waitingNotice=setTimeout(()=>{
        waitingNotice=null;
        if (pending===attempt && isVisible()) {
          showedManualFallback = true;
          receipt.textContent='仍未收到剪贴板确认，可手动复制上方'+subject+'。不会自动重试。';
        }
      },5000);
      let confirmed=false;
      try {
        // The controls supply only a public address or the local version text.
        await navigator.clipboard.writeText(value);
        confirmed=true;
      } catch (_) {}
      finally {
        if (helpClipboardAttempt===attempt) {
          helpClipboardAttempt=null;
          markHelpCopyBusy(false);
        }
      }
      if (pending!==attempt || !isVisible()) return;
      resetCopy();
      if (confirmed) receipt.textContent=success;
      else {
        receipt.textContent='未能复制，可手动复制上方'+subject+'。';
        // A late denial updates the receipt, not the user's keyboard position.
        if (!showedManualFallback && document.activeElement===copy && document.visibilityState==='visible') {
          input.focus();
          input.select();
        }
      }
    });
    return resetCopy;
  }
  const resetHelpCopies=helpPanels.filter(Boolean).map(panel=>wireHelpCopy(panel,()=>!panel.hidden));
  // These public instructions stay available independently of the directory.
  for (const publicHelp of [byId('official-feedback'),byId('windows-removal-help'),byId('windows-update-help')].filter(Boolean)) {
    const summary=publicHelp.querySelector(':scope > summary');
    publicHelp.querySelector(':scope > [data-public-help-close]')?.addEventListener('click',()=>{
      if (!publicHelp.open) return;
      publicHelp.open=false;
      summary?.focus();
    });
    const resets=Array.from(publicHelp.querySelectorAll('[data-public-help-address]'),
      group=>wireHelpCopy(group,()=>publicHelp.open));
    // A close and reopen can be coalesced into one toggle event. A
    // removal of the open attribute still invalidates the old UI receipt.
    const disclosureObserver=new MutationObserver(changes=>{
      if (changes.some(change=>change.oldValue!==null)) resets.forEach(reset=>reset());
    });
    disclosureObserver.observe(publicHelp,{attributes:true,attributeFilter:['open'],attributeOldValue:true});
  }
  const clearHelpCopyReceipts=()=>resetHelpCopies.forEach(resetCopy=>resetCopy());
  const waitNote=byId('view-wait-note');
  function describeStop(){
    const ids=[target && !target.hidden && target.id, waitNote && !waitNote.hidden && waitNote.id].filter(Boolean);
    if (ids.length) stop.setAttribute('aria-describedby',ids.join(' '));
    else stop.removeAttribute('aria-describedby');
  }
  function showWait(show){
    if (waitNote) waitNote.hidden=!show;
    describeStop();
  }
  function showTarget(device=null) {
    if (!target) return;
    target.hidden=!device;
    target.replaceChildren();
    if (device) {
      const field=(cls,title,value,direction)=>{
        const line=document.createElement('span'), text=document.createElement('bdi');
        line.className=cls;
        line.textContent=title;
        text.textContent=value;
        if (direction) text.dir=direction;
        line.append(text);
        return line;
      };
      target.append(field('qf-target-name','所选设备：',device.name),
        field('qf-target-id','设备编号：',device.id,'ltr'));
    }
    describeStop();
  }
  const mode=document.querySelector('header .tag'),modeNote=document.querySelector('.foot span');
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
  let epoch=0, disposeTouch=null, waitingForNetwork=false, requiresNewSelection=false;
  const RECONNECT_DELAYS=[300,1000,2500];
  let manualDisconnected=false, signedOut=false;
  let activeTarget=null, reconnectTarget=null, reconnecting=false, pendingReconnectOnVisible=false, reconnectTimer=null;
  const isPageVisible=()=>!document.hidden && document.visibilityState==='visible';
  function clearReconnect(keepTarget=false) {
    if (reconnectTimer!==null) { clearTimeout(reconnectTimer); reconnectTimer=null; }
    reconnecting=false;
    pendingReconnectOnVisible=false;
    if (!keepTarget) reconnectTarget=null;
  }
  function normalizeDeviceList(rawDevices) {
    if (!Array.isArray(rawDevices)) return [];
    const safe=[];
    for (const item of rawDevices) {
      if (!item || typeof item!=='object') continue;
      const id=typeof item.id==='string'?item.id.trim():'';
      if (!id) continue;
      safe.push({
        id,
        name:typeof item.name==='string'&&item.name.trim()?item.name:id,
        platform:typeof item.platform==='string'?item.platform:'',
        slot:typeof item.slot==='string'?item.slot:'',
        available:item.available===true,
        online:item.online===true,
        busy:item.busy===true
      });
    }
    return safe;
  }
  let waitingForFirstFrame=false, directoryFocusPending=false, mountedControls=null;
  let directoryNotConfigured=false, directoryWait=null, nativeDirectoryInterrupted=false;
  const viewOwnsFocus=el=>el===stop||el===canvas||mountedControls?.contains(el)===true;
  function say(title,copy,kind='empty') {
    panel.dataset.kind=kind;
    status.textContent=title;detail.textContent=copy;
  }
  function describeViewReturn(title,copy) {
    say(title,copy);
    refresh.setAttribute('aria-describedby','status detail');
  }
  function syncPageJump() {
    if (pageJump) pageJump.hidden=next.hidden||next.disabled||list.childElementCount===0;
    if (pageTop) pageTop.hidden=next.disabled||refresh.disabled||
      (list.childElementCount<8&&refresh.textContent!=='返回第一页');
  }
  function reset() {
    epoch++;
    const retired=directoryWait;
    directoryWait=null;
    retired?.controller.abort();
    if (stopDirectory) stopDirectory.hidden=true;
    if(disposeTouch){disposeTouch();disposeTouch=null;}
    showScope();
    showWait(false);
    showTarget();
    if (help) help.hidden=true;
    if (firstDeviceHelp) firstDeviceHelp.hidden=true;
    if (versionHelp) versionHelp.hidden=true;
    if (networkGuide) networkGuide.hidden=true;
    clearHelpCopyReceipts();
    list.replaceChildren();
    if (pageCount) { pageCount.hidden=true;pageCount.textContent=''; }
    list.removeAttribute('aria-busy');
    canvas.hidden=true;canvas.width=1;canvas.height=1;
    next.hidden=stop.hidden=true;next.disabled=false;refresh.hidden=false;refresh.disabled=false;
    next.removeAttribute('aria-describedby');
    waitingForFirstFrame=false;directoryFocusPending=false;stop.textContent='停止查看';
    refresh.textContent='刷新设备';refresh.removeAttribute('aria-describedby');
    syncPageJump();
  }
  async function askTouch(action,payload) {
    // An optional control bridge failure is not a host acknowledgement.
    try { return await api?.touch?.(action,payload); }
    catch (_) { return null; }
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
      const r=await askTouch(action,payload);
      if(!available(action))return;
      feedback.textContent=r?.state==='applied'?'宿主已确认':'宿主未确认';
      if(r?.state==='applied'&&action==='tap'&&r.openKeyboard===true&&available('key'))input.focus();
      return r;
    };
    add('键盘','key',()=>{if(available('key'))input.focus();});
    if(actions.includes('key'))ctr.append(input);
    let textWritePending=false,draftRevision=0,pendingWriteHint=null;
    input.addEventListener('input',()=>{draftRevision++;},opts);
    const writeText=async(action,payload,afterReceipt)=>{
      if(textWritePending||!available(action))return;
      textWritePending=true;
      // Keep keyboard focus without accepting another Send or Paste.
      const writeButtons=['发送文字','粘贴到电脑'].map(name=>buttons.get(name)?.button).filter(Boolean);
      for(const button of writeButtons)button.setAttribute('aria-disabled','true');
      feedback.textContent='正在等待宿主确认…';
      pendingWriteHint=setTimeout(()=>{
        if(available(action))feedback.textContent='仍未收到宿主回执。请先核对远端画面，或停止查看；不会自动重发。';
      },5000);
      try { const r=await run(action,payload);afterReceipt?.(r); }
      finally {
        clearTimeout(pendingWriteHint);pendingWriteHint=null;
        textWritePending=false;
        for(const button of writeButtons)button.removeAttribute('aria-disabled');
      }
    };
    add('发送文字','key',()=>{
      if(!input.value)return;
      const text=input.value,revision=draftRevision;
      return writeText('key',{text},r=>{
        if(r?.state==='applied'&&draftRevision===revision&&input.value===text)input.value='';
      });
    });
    add('复制电脑文本','copy',()=>run('copy'));add('粘贴到电脑','paste',()=>writeText('paste'));
    ctr.append(feedback);canvas.after(ctr);mountedControls=ctr;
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
      const focused=document.activeElement;
      const lostFocusTarget=(!remaining.includes('key')&&(focused===input||focused===canvas)) ||
        Array.from(buttons.values()).some(({action,button})=>focused===button&&!remaining.includes(action));
      actions=remaining;
      showScope(actions);
      for(const {action,button} of buttons.values())if(!actions.includes(action))button.remove();
      if(!actions.includes('tap'))releasePointer();
      if(!actions.includes('key')){
        input.value='';input.blur();input.remove();
        if(document.activeElement===canvas)canvas.blur();
        canvas.removeAttribute('tabindex');
      }
      // Keep Stop reachable when the focused input/control was just removed.
      if(lostFocusTarget&&!stop.hidden&&!stop.disabled&&document.visibilityState==='visible'&&
         (document.activeElement===focused||document.activeElement===document.body)) {
        stop.focus();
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
    disposeTouch=()=>{clearInterval(scopeWatch);clearTimeout(pendingWriteHint);releasePointer();abort.abort();input.value='';showScope();canvas.removeAttribute('tabindex');ctr.remove();mountedControls=null;};
  }
  function blocked(reason='directory', showedFrame=false) {
    reset();
    if (directoryNotConfigured) {
      refresh.disabled=true;
      if (versionHelp) versionHelp.hidden=false;
      if (help) help.hidden=false;
      return say('本版本尚未接入账号与设备服务','没有核对设备，也没有连接。本版本不能通过刷新解决，可复制官网地址核对 Windows 发布状态。');
    }
    if (!api) {
      refresh.disabled=true;
      if (help) help.hidden=false;
      return say('当前版本无法核验设备','只读服务未接入，本次没有连接设备。');
    }
    if (reason==='offline'||navigator.onLine===false) {
      waitingForNetwork=true;
      requiresNewSelection=true;
      refresh.disabled=true;
      if (networkGuide) networkGuide.hidden=false;
      return say('网络已断开','没有显示远程画面。设备目录暂不显示，不代表设备已删除或解绑。网络恢复后可手动刷新设备。');
    }
    waitingForNetwork=false;
    if (reason==='view') return describeViewReturn(showedFrame?'远程画面已关闭':'未能打开只读画面',
      (showedFrame?'本机已清除画面。':'没有显示远程画面。')+'不会自动重试。请点「刷新设备」后手动重新选择。');
    if (reason==='stop') return describeViewReturn('未能确认远端已停止','本机画面已清除。请在网络正常后核对连接状态。');
    const hiddenDirectoryNote='设备暂不显示，不代表已被删除或解绑。';
    if (reason==='next') {
      say('未能核验下一页设备',`${hiddenDirectoryNote}请点“刷新设备”，从第一页重新核验。`);
      refresh.setAttribute('aria-describedby','detail');
      return;
    }
    if (help) help.hidden=false;
    const retryLabel='重试核对设备';
    say('暂时无法核验账号与设备',`未显示设备列表，也没有打开远程画面。${hiddenDirectoryNote}可点“${retryLabel}”再次核对。`);
    refresh.textContent=retryLabel;
    refresh.setAttribute('aria-describedby','detail');
  }
  const hasFrameStream=()=>typeof api?.pull==='function';
  function row(d,index,refreshLabel,similarName,laterPage) {
    const el=document.createElement('li');
    const device=document.createElement('div'), name=document.createElement('strong');
    const category=document.createElement('p'), id=document.createElement('code');
    device.className='device';
    name.textContent=d.name;id.textContent=d.id;id.dir='ltr';
    category.append(d.platform+' · 设备编号：',id);device.append(name,category);
    const state=document.createElement('span'), dot=document.createElement('span');
    state.className='state';state.id='qf-directory-status-'+index;
    dot.className='dot';dot.setAttribute('aria-hidden','true');
    const canStream=hasFrameStream();
    const permitted=d.available===true&&d.online===true&&d.busy!==true;
    const allowed=permitted&&canStream;
    if (allowed) state.classList.add('available');
    else if (d.online&&d.busy) state.classList.add('busy');
    state.append(dot,!d.online?'离线':d.busy?'使用中':permitted?'在线':'只读查看未开放');
    const button=document.createElement('button');
    button.type='button';button.textContent='只读查看';button.disabled=!allowed;
    button.dataset.qfDirectoryViewAction='';
    button.setAttribute('aria-label','只读查看 '+d.name+' · 设备编号：'+d.id);
    const descriptions=[state.id];
    if (similarName) {
      const nameNote=document.createElement('p');
      nameNote.className='qf-similar-device-note';
      nameNote.id=state.id+'-similar';
      nameNote.textContent='名称相近，请核对设备编号。';
      device.append(nameNote);
      descriptions.push(nameNote.id);
    }
    const needsReturnId=laterPage&&(!d.online||d.busy);
    if (similarName||needsReturnId) {
      const proof=document.createElement('details'), caption=document.createElement('summary');
      const field=document.createElement('input');
      proof.className='similar-id-check';
      caption.textContent='核对或复制编号';
      caption.setAttribute('aria-label', '核对或复制编号：'+d.name+' · 设备编号：'+d.id);
      field.type='text';
      field.readOnly=true;
      field.dir='ltr';
      field.value=d.id;
      field.setAttribute('aria-label','完整设备编号');
      const help=document.createElement('p');
      help.className='qf-similar-id-help';
      help.id=state.id+'-id-help';
      help.textContent='选中后可手动复制，不会连接设备。不要公开分享设备编号。';
      field.setAttribute('aria-describedby',help.id);
      field.addEventListener('focus',()=>field.select());
      const close=document.createElement('button');
      close.type='button';
      close.className='similar-id-close';
      close.textContent='收起编号';
      close.setAttribute('aria-label','收起编号：'+d.name+' · 设备编号：'+d.id);
      close.addEventListener('click',()=>{
        proof.open=false;
        caption.focus();
      });
      proof.append(caption,field,help,close);
      device.append(proof);
    }
    if (!allowed) {
      const hint=document.createElement('p');
      hint.className='directory-action-hint';
      hint.id='qf-directory-action-hint-'+index;
      const deviceHint=needsReturnId?
        `先核对完整设备编号。${!d.online?'设备联网':'设备空闲'}后，点“${refreshLabel}”，再按编号找回这台设备。`:
        !d.online?`设备联网后，点“${refreshLabel}”重新核对。`:
        d.busy?`等设备空闲后，点“${refreshLabel}”重新核对。`:
        !d.available?'当前未开放只读查看。如需查看，请向设备管理者确认。':'';
      const versionHint=canStream?'':deviceHint?
        '当前版本也不能连续显示远程画面，请查看上方 Windows 官网版本地址。':
        '当前版本不能连续显示远程画面，请查看上方 Windows 官网版本地址。';
      hint.textContent=[deviceHint,versionHint].filter(Boolean).join(' ');
      device.append(hint);
      descriptions.push(hint.id);
    }
    button.setAttribute('aria-describedby',descriptions.join(' '));
    button.addEventListener('click',()=>view(d.slot,{name:d.name,id:d.id}));
    el.append(device,state,button);
    return el;
  }
  const directoryBridgeTimeout = Symbol('directory bridge timeout');
  const directoryWaitStopped = Symbol('local directory wait stopped');
  async function awaitDirectory(read, signal) {
    let timer, retire;
    try {
      return await Promise.race([
        new Promise(resolve=>{
          retire=()=>resolve(directoryWaitStopped);
          if (signal.aborted) retire();
          else signal.addEventListener('abort',retire,{once:true});
          timer=setTimeout(()=>resolve(directoryBridgeTimeout),12000);
        }),
        read(),
      ]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort',retire);
    }
  }
  stopDirectory?.addEventListener('click',()=>{
    const wait=directoryWait;
    if (!wait || stopDirectory.hidden) return;
    wait.stopHeldFocus=document.activeElement===stopDirectory;
    wait.controller.abort();
  });
  const stopDirectoryByEscape=event=>{
    if (event.key!=='Escape' || event.isComposing || event.defaultPrevented ||
        !stopDirectory || stopDirectory.hidden || !directoryWait) return;
    event.preventDefault();
    event.stopPropagation();
    stopDirectory.click();
  };
  stopDirectory?.setAttribute('aria-keyshortcuts','Escape');
  stopDirectory?.addEventListener('keydown',stopDirectoryByEscape);
  status.addEventListener('keydown',stopDirectoryByEscape);
  async function load(more=false) {
    if (!api || directoryNotConfigured) return blocked();
    if (navigator.onLine===false) return blocked('offline');
    if (more && (next.disabled || next.hidden || typeof api.next!=='function')) return;
    const trigger = more ? next : refresh;
    const restoreDirectoryFocus = document.activeElement === trigger;
    let waitingStatusOwnsFocus=false;
    let wait;
    const focusResult = target => {
      const focused = document.activeElement;
      if ((restoreDirectoryFocus || wait?.stopHeldFocus) && !target.disabled && !target.hidden &&
          document.visibilityState === 'visible' &&
          (focused === trigger || focused === document.body || focused === stopDirectory || (waitingStatusOwnsFocus && focused === status))) {
        target.focus({preventScroll: target === trigger && focused !== status});
      }
    };
    const directoryFailed = () => {
      blocked(more?'next':'directory');
      focusResult(refresh);
    };
    // Local identifier disclosures are not remote viewing actions.
    const retained = more ? Array.from(list.querySelectorAll('[data-qf-directory-view-action]'), b=>[b,b.disabled]) : [];
    if (more) {
      clearHelpCopyReceipts();
      epoch++;next.disabled=true;next.removeAttribute('aria-describedby');
      syncPageJump();
      for (const [b] of retained) b.disabled=true;
    } else reset();
    const ticket=epoch;directoryFocusPending=restoreDirectoryFocus;refresh.disabled=true;
    wait={controller:new AbortController(),more,stopHeldFocus:false};
    directoryWait=wait;
    if (stopDirectory) {
      stopDirectory.textContent=more?'停止等待下一页':'停止等待设备核对';
      stopDirectory.hidden=false;
    }
    list.setAttribute('aria-busy','true');
    if (more) {
      say('正在核对下一页','保留当前设备列表；如有设备，可核对编号。核对结束前暂不能打开画面。','list');
    } else say('正在核验账号与设备','仅显示当前账号已获授权的设备。');
    if (restoreDirectoryFocus && document.visibilityState === 'visible' &&
        (document.activeElement === trigger || document.activeElement === document.body)) {
      status.focus();
      waitingStatusOwnsFocus=document.activeElement === status;
    }
    try {
      const p=await awaitDirectory(()=>more?api.next():api.list(),wait.controller.signal);
      if (epoch!==ticket) return;
      wait.stopHeldFocus ||= document.activeElement===stopDirectory;
      directoryWait=null;
      if (stopDirectory) stopDirectory.hidden=true;
      list.removeAttribute('aria-busy');
      if (p===directoryWaitStopped) {
        if (more) {
          // The renderer stopped waiting; the native cursor may have advanced.
          // Require a fresh first page rather than reusing rows or asking for next.
          blocked('next');
          describeViewReturn('已停止等待下一页','未能确认目录进度，不代表设备已被删除或解绑。可点“刷新设备”从第一页重新核对；不会自动连接。');
        } else {
          describeViewReturn('已停止等待设备核对','没有取得新的设备目录，不代表设备已删除或解绑。可手动刷新设备；不会自动连接。');
          refresh.disabled=false;
          syncPageJump();
        }
        focusResult(refresh);
        return;
      }
      if (p===directoryBridgeTimeout) {
        // Only abandon the renderer's wait. Do not auto-retry, claim remote
        // cancellation, or paint an old response after a manual retry.
        if (more) {
          // The native cursor can already have moved. Do not simply request
          // "next" again or make stale row actions available.
          blocked('next');
          say('等待下一页超时','未能确认目录进度。可点“刷新设备”从第一页重新核对；不会自动连接。');
        } else {
          blocked();
          say('首次核对设备超时','没有取得新的设备目录，不代表设备已删除或解绑。可手动重试核对；不会自动连接。');
        }
        focusResult(refresh);
        return;
      }
      if (more && p.state==='directory-timeout') {
        next.disabled=refresh.disabled=false;
        for (const [b,disabled] of retained) b.disabled=disabled;
        const canViewRetained=retained.some(([,disabled])=>!disabled);
        const retryHint=canViewRetained?'当前页已可查看的设备仍可选择。':'当前页没有可查看的设备。';
        say('下一页加载超时',retryHint+'可点“下一页”重试。','list');
        next.setAttribute('aria-describedby','detail');
        syncPageJump();
        focusResult(next);
        return;
      }
      if (!more && p.state==='directory-not-configured') {
        directoryNotConfigured=true;
        return blocked();
      }
      if (p.state!=='directory') return directoryFailed();
      p.devices=normalizeDeviceList(p.devices);
      if (pageCount) {
        pageCount.textContent=`本页已核对 ${p.devices.length} 台，不是账号设备总数，也不代表套餐名额。`;
        pageCount.hidden=false;
      }
      const paginationUnavailable=Boolean(p.more) && typeof api.next!=='function';
      if (versionHelp) versionHelp.hidden=!(paginationUnavailable||(!hasFrameStream()&&p.devices.length>0));
      const partialNotice='当前版本无法加载更多设备。可刷新当前页，或查看官方版本说明。';
      refresh.disabled=false;
      next.hidden=!p.more || paginationUnavailable;
      next.disabled=paginationUnavailable;
      if (more) refresh.textContent='返回第一页';
      if (!p.devices.length) {
        list.replaceChildren();
        if (p.more) {
          say('此页暂无可查看的设备',paginationUnavailable?partialNotice:'还有下一页，可以继续核对。');
          refresh.setAttribute('aria-describedby','detail');
          focusResult(paginationUnavailable?refresh:next);
          return;
        }
        if (more) {
          say('已到设备列表末尾','没有更多设备。点“返回第一页”可重新核对目录。');
          refresh.setAttribute('aria-describedby','detail');
          focusResult(refresh);
          return;
        }
        say('暂无可查看的设备','如已在电脑端登记，请确认两端使用同一账号，再点“重新核对设备”。此操作不会绑定设备或开启连接。');
        if (firstDeviceHelp) firstDeviceHelp.hidden=false;
        refresh.textContent='重新核对设备';refresh.setAttribute('aria-describedby','detail');
        focusResult(more ? status : refresh);
        return;
      }
      const deviceNameKey=name=>name.trim().normalize('NFKC').toLowerCase();
      const names=new Set(), duplicateNames=new Set();
      for (const d of p.devices) {
        const key=deviceNameKey(d.name);
        if (names.has(key)) duplicateNames.add(key);
        names.add(key);
      }
      const duplicateHint=duplicateNames.size?'有同名设备，请核对完整设备编号，不能只凭名称。':'';
      const instruction=!hasFrameStream()?'当前版本不能连续显示远程画面。核对设备状态不等于可以开启查看。'+duplicateHint:
        duplicateHint||'请选择要只读查看的设备。';
      say('已获授权的设备',paginationUnavailable?instruction+partialNotice:instruction,'list');
      if (paginationUnavailable) refresh.setAttribute('aria-describedby','detail');
      list.replaceChildren(...p.devices.map((d,index)=>row(d,index,refresh.textContent,duplicateNames.has(deviceNameKey(d.name)),more)));
      syncPageJump();
      focusResult(more ? status : refresh);
    } catch (_) { if (epoch===ticket) directoryFailed(); }
    finally { if (epoch===ticket) directoryFocusPending=false; }
  }
  const draw=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  async function view(slot,selected=null) {
    if (navigator.onLine===false || waitingForNetwork || !hasFrameStream()) return;
    manualDisconnected=false;signedOut=false;clearReconnect();
    const selectedId=selected && typeof selected.id==='string' ? selected.id.trim() : '';
    activeTarget=(slot && selectedId) ? { id:selectedId, slot:String(slot), name:typeof selected.name==='string'&&selected.name.trim()?selected.name:selectedId } : null;
    if (!slot && requiresNewSelection) return;
    if (slot) requiresNewSelection=false;
    reset();const ticket=epoch;
    let showedFrame=false;
    waitingForFirstFrame=true;stop.textContent='取消查看';
    showWait(true);
    showTarget(slot?selected:null);
    refresh.hidden=true;stop.hidden=false;stop.focus();
    say('正在等待首帧','核对通过后才会显示画面。','view');
    const returnToDirectory = (update) => {
      const focused=document.activeElement;
      const owned=viewOwnsFocus(focused);
      update();
      if (owned && document.visibilityState==='visible' && !refresh.disabled &&
          (document.activeElement===focused || document.activeElement===document.body)) {
        refresh.focus();
      }
    };

    try {
      let packet=await (slot?api.view(slot):api.resume()), first=true;
      while (ticket===epoch) {
        if (packet.state==='ended') return returnToDirectory(()=>{
          activeTarget=null;clearReconnect();reset();
          describeViewReturn(showedFrame?'本次查看已结束':'查看在首帧前已结束',
            (showedFrame?'本机已清除画面。':'没有显示远程画面。')+'不会自动重试。请点「刷新设备」后手动重新选择。');
        });
        if (packet.state==='renewing') {
          const focused=document.activeElement;
          const removedFocus=focused!==stop&&viewOwnsFocus(focused);
          if(disposeTouch){disposeTouch();disposeTouch=null;}
          canvas.hidden=true;canvas.width=1;canvas.height=1;
          first=true;say('正在重新核验只读权限','收到新画面后才会继续显示。','view');
          if(removedFocus&&!stop.hidden&&!stop.disabled&&document.visibilityState==='visible'&&
             (document.activeElement===focused||document.activeElement===document.body)) {
            stop.focus();
          }
          await draw();await draw();
          if(ticket!==epoch)return;
          packet=await api.pull(packet.turn);continue;
        }
        if (packet.state!=='frame') { if (navigator.onLine!==false && !waitingForNetwork) activeTarget=null; return returnToDirectory(()=>blocked('view',showedFrame)); }
        const {width,height,pixels,turn,id}=packet;
        if (!Number.isInteger(width)||width<1||width>960||!Number.isInteger(height)||height<1||height>540||
            !(pixels instanceof Uint8Array)||pixels.length!==width*height*4) throw Error('invalid frame');
        if (canvas.width!==width || canvas.height!==height) { canvas.width=width; canvas.height=height; }
        const ctx=canvas.getContext('2d',{alpha:false});
        ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels),width,height),0,0);
        canvas.hidden=false;showedFrame=true;
        waitingForFirstFrame=false;stop.textContent='停止查看';
        showWait(false);
        await draw();
        if (first) await draw();
        if (ticket!==epoch) return;
        if (first) {
          if (slot && typeof id==='string' && id.trim()) {
            activeTarget={ id:id.trim(), slot:String(slot), name:(selected && typeof selected.name==='string' && selected.name.trim()) ? selected.name : id.trim() };
          }
          const access=await askTouch('availability');
          if(ticket!==epoch)return;
          const picked=slot && selected && selected.id===id;
          const line=picked?'已收到所选设备画面。':'设备编号：'+id;
          showTarget(picked?selected:null);
          if(access?.state==='ready'&&Array.isArray(access.actions)&&access.actions.length){mountTouch(ticket,access.actions);say('远程会话',line,'view');}
          else say('正在只读查看',line,'view');
          first=false;
        }
        packet=await api.pull(turn);
      }
    } catch (_) {
      if (epoch===ticket) {returnToDirectory(()=>blocked('view',showedFrame));api.stop().catch(()=>{});}
    }
  }
  async function disconnect() {
    manualDisconnected=true;waitingForNetwork=false;activeTarget=null;clearReconnect();
    const canceling=waitingForFirstFrame;
    const focused=document.activeElement;
    const restoreFocus=viewOwnsFocus(focused);
    reset(); const ticket=epoch;
    refresh.disabled=true;
    const returnFocus=()=>{
      if (restoreFocus && !refresh.disabled && document.visibilityState==='visible' &&
          (document.activeElement===focused || document.activeElement===document.body)) refresh.focus();
    };
    if (canceling) say('正在取消查看','本机未显示画面。');
    else say('正在停止查看','已清除画面。');
    try {
      const reply=await api.stop();
      if (epoch!==ticket) return;
      if (reply.state!=='stopped') {blocked('stop');returnFocus();return;}
      refresh.disabled=false;
      describeViewReturn(canceling?'已取消查看':'已停止查看','此操作不会撤销设备授权，也不会自动重新连接。请刷新设备后再选择。');
      returnFocus();
    } catch (_) { if (epoch===ticket) {blocked('stop');returnFocus();} }
  }
  refresh.addEventListener('click',()=>{nativeDirectoryInterrupted=false;load();});
  next.addEventListener('click',()=>load(true));
  pageJump?.addEventListener('click',()=>{if (!pageJump.hidden && !next.hidden && !next.disabled) next.focus();});
  pageTop?.addEventListener('click',()=>{if (!pageTop.hidden&&!refresh.disabled) refresh.focus();});
  stop.addEventListener('click',disconnect);
  window.addEventListener('keydown',e=>{if (e.key==='Escape' && !e.isComposing && !stop.hidden) disconnect();});
  const installedCheck=byId('installed-version-check'), installedStatus=byId('installed-version-status');
  const installedCopy=byId('installed-version-copy'), installedSelect=byId('installed-version-select');
  const installedNavigation=byId('installed-version-navigation');
  const installedDismiss=byId('installed-version-dismiss');
  const installedDefaultLabel=installedCheck?.textContent;
  const setInstalledRetryLabel=retry=>{
    if (installedCheck) installedCheck.textContent=retry?'重新读取本机安装版本':installedDefaultLabel;
  };
  let installedCopyText='';
  const resetInstalledCopy=installedCopy?wireHelpCopy(installedCopy,()=>!installedCopy.hidden,{
    readValue:()=>installedCopyText, subject:'版本', success:'已复制本机版本。'
  }):()=>{};
  const showInstalledCopy=version=>{
    if (!installedCopy || !installedSelect) return;
    resetInstalledCopy();
    installedCopyText=version ? 'QFRemote Windows 本机安装版本：'+version : '';
    installedSelect.value=installedCopyText;
    installedCopy.hidden=!version;
  };
  const closeInstalledVersion=()=>{
    if (!installedStatus || installedCheck?.getAttribute('aria-disabled')==='true') return;
    showInstalledCopy(null);
    if (installedNavigation) installedNavigation.hidden=true;
    if (installedDismiss) installedDismiss.hidden=true;
    installedStatus.textContent='';
    setInstalledRetryLabel(false);
    installedCheck?.focus();
  };
  byId('installed-version-close')?.addEventListener('click',()=>{
    if (installedCopy && !installedCopy.hidden) closeInstalledVersion();
  });
  installedDismiss?.addEventListener('click',()=>{
    if (installedNavigation && !installedNavigation.hidden && !installedDismiss.hidden) closeInstalledVersion();
  });
  installedCheck?.addEventListener('click',async()=>{
    if (!installedStatus || installedCheck.getAttribute('aria-disabled')==='true') return;
    installedCheck.setAttribute('aria-disabled','true');
    showInstalledCopy(null);
    if (installedNavigation) installedNavigation.hidden=true;
    installedStatus.textContent='正在读取本机安装版本…';
    let version=null, expired=false, timer;
    const canReadVersion=typeof bridge?.installedVersion === 'function';
    try {
      if (canReadVersion) {
        version=await Promise.race([
          bridge.installedVersion(),
          new Promise(resolve=>{ timer=setTimeout(()=>{expired=true;resolve(null);},5000); })
        ]);
      }
    } catch {} finally { clearTimeout(timer); }
    const known=typeof version==='string' && version===version.trim() &&
      /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[A-Za-z0-9.-]{1,36})?(?:\+[A-Za-z0-9.-]{1,36})?$/.test(version);
    installedStatus.textContent=expired?'读取本机安装版本超时。可重新读取。':
      '本机安装版本：'+(known?version:'未读取')+'。';
    setInstalledRetryLabel(canReadVersion && !known);
    showInstalledCopy(known?version:null);
    // A version read can fail without losing the reader's way back to help.
    if (installedNavigation) installedNavigation.hidden=false;
    if (installedDismiss) installedDismiss.hidden=known;
    installedCheck.removeAttribute('aria-disabled');
  });
  if (!api) {blocked();return;}
  let offlineRestoreFocus=false, nativeRestoreFocus=false;
  const describeInterruptedDirectory=()=>describeViewReturn('设备核对已中断',
    '没有取得新的设备目录，不代表设备已删除或解绑。请手动点「刷新设备」重新核对；不会自动连接。');
  try {
    api.onReset(reason=>{
      if (!api) return;
      if (directoryNotConfigured) return blocked();
      if (reason==='logout' || reason==='signed_out') {
        signedOut=true;activeTarget=null;clearReconnect();
        reset();blocked();return;
      }
      if (reason==='hidden' || reason==='unavailable') {
        if (reason==='unavailable') { signedOut=true;activeTarget=null;clearReconnect(); }
        else if (reconnecting) { clearReconnect(true);pendingReconnectOnVisible=true; }
        const focused=document.activeElement;
        nativeRestoreFocus=((nativeRestoreFocus || directoryFocusPending) && focused===document.body) ||
          (directoryFocusPending && focused===status) ||
          viewOwnsFocus(focused) || focused===stopDirectory || focused===refresh || focused===next || focused===pageJump || focused===pageTop ||
          list.contains(focused) || helpOwnsFocus(focused);
        if (waitingForNetwork || navigator.onLine===false) {
          offlineRestoreFocus ||= nativeRestoreFocus;
          nativeRestoreFocus=false;
          nativeDirectoryInterrupted=false;
          return blocked('offline');
        }
        if (reason==='hidden') {
          nativeDirectoryInterrupted ||= directoryWait!==null;
          reset();
          if (nativeDirectoryInterrupted) describeInterruptedDirectory();
          else say('画面已清除','请刷新设备。');
          return;
        }
        nativeDirectoryInterrupted=false;
        blocked();
        if (document.visibilityState==='visible') {
          if (nativeRestoreFocus && !refresh.disabled &&
              (document.activeElement===document.body || document.activeElement===refresh || document.activeElement===status)) {
            refresh.focus();
          }
          nativeRestoreFocus=false;
        }
        return;
      }
      const restoreFocus=nativeRestoreFocus;
      const interruptedDirectory=nativeDirectoryInterrupted;
      nativeRestoreFocus=nativeDirectoryInterrupted=false;
      if (reason==='resume' && typeof api.resume==='function' && hasFrameStream()) return view(null);
      if (reason==='refresh'||reason==='resume') {
        if (waitingForNetwork || navigator.onLine===false) return blocked('offline');
        reset();
        if (reason==='resume') {
          say('当前版本无法自动恢复查看','未显示远程画面。请刷新设备后重新选择。');
          api.stop().catch(()=>{});
        } else if (interruptedDirectory) describeInterruptedDirectory();
        else say('画面已清除','请刷新设备。');
        if (restoreFocus && document.visibilityState==='visible' &&
            (document.activeElement===document.body || document.activeElement===refresh || document.activeElement===status)) refresh.focus();
        return;
      }
      blocked();
    });
  } catch (_) {
    api=null;
    blocked();
    return;
  }
  function startControlledReconnect() {
    if (reconnecting || manualDisconnected || signedOut || navigator.onLine===false || !reconnectTarget?.id) return;
    if (!isPageVisible()) {
      pendingReconnectOnVisible=true;
      return;
    }
    reconnecting=true;
    pendingReconnectOnVisible=false;
    reconnectTimer=setTimeout(()=>{ reconnectTimer=null; attemptReconnect(0); }, RECONNECT_DELAYS[0]);
  }
  function scheduleNextReconnect(attempt) {
    if (!reconnecting || manualDisconnected || signedOut || navigator.onLine===false || !reconnectTarget?.id) {
      clearReconnect();
      return;
    }
    if (!isPageVisible()) {
      clearReconnect(true);
      pendingReconnectOnVisible=true;
      return;
    }
    if (attempt+1>=RECONNECT_DELAYS.length) {
      activeTarget=null;clearReconnect();reset();
      refresh.disabled=false;
      describeViewReturn('自动重连未成功','已达重试上限，请手动点「刷新设备」重试。');
      return;
    }
    reconnectTimer=setTimeout(()=>{ reconnectTimer=null; attemptReconnect(attempt+1); }, RECONNECT_DELAYS[attempt+1]);
  }
  function attemptReconnect(attempt=0) {
    if (!reconnecting) return;
    if (manualDisconnected || signedOut || navigator.onLine===false || !reconnectTarget?.id) {
      clearReconnect();
      return;
    }
    if (!isPageVisible()) {
      clearReconnect(true);
      pendingReconnectOnVisible=true;
      return;
    }
    const target=reconnectTarget;
    reset();const ticket=epoch;refresh.disabled=true;
    say('网络已恢复，正在自动重连…','第 '+(attempt+1)+' 次核对锁定设备。');
    Promise.resolve().then(()=>api.list()).then(p=>{
      if (!reconnecting || epoch!==ticket || manualDisconnected || signedOut || navigator.onLine===false) return;
      if (!isPageVisible()) { clearReconnect(true); pendingReconnectOnVisible=true; return; }
      if (!p || typeof p!=='object' || p.state!=='directory') {
        scheduleNextReconnect(attempt);
        return;
      }
      const devices=normalizeDeviceList(p.devices);
      const matched=devices.find(d=>d.id===target.id);
      if (!matched || matched.available!==true) {
        activeTarget=null;clearReconnect();reset();
        refresh.disabled=false;
        describeViewReturn('目标设备已不可用或已撤销授权','已停止自动重连，不会自动打开其他设备。请点「刷新设备」重新选择。');
        return;
      }
      if (matched.online===true && matched.busy!==true && matched.slot) {
        clearReconnect();
        view(matched.slot,{name:matched.name,id:matched.id});
        return;
      }
      scheduleNextReconnect(attempt);
    }).catch(()=>{
      if (!reconnecting || epoch!==ticket) return;
      scheduleNextReconnect(attempt);
    });
  }
  document.addEventListener('visibilitychange',()=>{
    if (!isPageVisible()) {
      if (reconnecting) {
        clearReconnect(true);
        pendingReconnectOnVisible=true;
      }
      return;
    }
    if (pendingReconnectOnVisible && reconnectTarget?.id && !manualDisconnected && !signedOut && navigator.onLine!==false) {
      pendingReconnectOnVisible=false;
      startControlledReconnect();
    }
  });
  window.addEventListener('pagehide',()=>{offlineRestoreFocus=nativeDirectoryInterrupted=false;activeTarget=null;clearReconnect();reset();api.stop().catch(()=>{});});
  window.addEventListener('offline',()=>{
    nativeDirectoryInterrupted=false;
    const locked=(!manualDisconnected && !signedOut) ? ((activeTarget && activeTarget.id) ? { ...activeTarget } : (reconnectTarget && reconnectTarget.id ? { ...reconnectTarget } : null)) : null;
    clearReconnect();
    reconnectTarget=locked;
    activeTarget=null;
    const focused=document.activeElement;
    // Directory actions disappear during the offline reset. A pending keyboard
    // trigger may already have lost focus when it was disabled.
    offlineRestoreFocus=((offlineRestoreFocus || directoryFocusPending) && focused===document.body) ||
      ((offlineRestoreFocus || directoryFocusPending) && focused===status) ||
      viewOwnsFocus(focused) || focused===stopDirectory || focused===refresh || focused===next || focused===pageJump || focused===pageTop ||
      list.contains(focused) || helpOwnsFocus(focused);
    blocked('offline');
    if (offlineRestoreFocus && document.visibilityState==='visible' &&
        (document.activeElement===focused || document.activeElement===document.body || document.activeElement===status)) {
      status.focus({preventScroll:true});
    }
    api.stop().catch(()=>{});
  });
  window.addEventListener('online',()=>{
    if (!waitingForNetwork||navigator.onLine===false) return;
    const focused=document.activeElement;
    const claimFocus=document.visibilityState==='visible' &&
      ((networkGuide && focused===networkGuide) ||
       (offlineRestoreFocus && (focused===document.body || focused===refresh || focused===status || helpOwnsFocus(focused))));
    offlineRestoreFocus=false;
    waitingForNetwork=false;
    if (manualDisconnected || signedOut || !reconnectTarget?.id) {
      clearReconnect();
      reset();
      describeViewReturn('网络已恢复','远程服务仍未核对。请手动点「刷新设备」；不会自动连接或恢复旧画面。');
      if (claimFocus) refresh.focus();
      return;
    }
    if (!isPageVisible()) {
      pendingReconnectOnVisible=true;
      reset();
      say('网络已恢复，等待页面回到前台','页面隐藏期间不会自动重连。');
      return;
    }
    startControlledReconnect();
  });
  load();
})();
