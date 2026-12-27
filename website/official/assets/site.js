(()=>{ "use strict";
// Delayed navigation can assist a shortcut, but never undo later input.
let navigationInputEpoch=0;
const noteNavigationInput=()=>{navigationInputEpoch++;};
document.addEventListener('keydown',noteNavigationInput,true);
document.addEventListener('pointerdown',noteNavigationInput,true);
(()=>{
const menu=document.getElementById('mobile-menu'),toggle=document.getElementById('menu-toggle'),main=document.getElementById('main'),toast=document.getElementById('toast');let toastTimer;const mobile=matchMedia('(max-width:920px)');
const desktopNav='.site-head .nav a,.site-head .nav-cta,.desktop-cta a';
const compactNav='#menu-toggle,#mobile-menu a,#mobile-basic-nav a';
const insideNav=(target,selector)=>Boolean(target?.closest(selector));
// CSS can hide a navigation item before the media-change event reaches script.
let lastNavFocus=document.activeElement;
document.addEventListener('focusin',e=>{lastNavFocus=e.target;});
document.addEventListener('pointerdown',()=>{lastNavFocus=null;});
function resizeNav(e){
  const active=document.activeElement;
  const source=active===document.body?lastNavFocus:active;
  if(e.matches){
    if(insideNav(source,desktopNav)){
      const destination=toggle&&!toggle.hidden?toggle:document.querySelector('#mobile-basic-nav a');
      destination?.focus();
    }
    return;
  }
  menuSet(false);
  if(!insideNav(source,compactNav))return;
  const link=source.closest('a');
  const match=link&&Array.from(document.querySelectorAll(desktopNav)).find(item=>item.href===link.href);
  // The 3.0 topic only has some of the compact destinations on desktop.
  // Continue in that page's content when there is no equivalent link.
  const next=match||document.querySelector('.site-head .nav [aria-current="page"]')||main;
  next?.focus({preventScroll:true});
}
if(mobile.addEventListener)mobile.addEventListener('change',resizeNav);
else if(mobile.addListener)mobile.addListener(resizeNav);
function menuSet(on,focus=false){
  if(!menu||!toggle)return;
  menu.hidden=!on;
  // A newly opened short menu should start at its first destination.
  if(on)menu.scrollTop=0;
  toggle.setAttribute('aria-expanded',String(on));
  toggle.setAttribute('aria-label',on?'关闭菜单':'打开菜单');
  if(focus)toggle.focus();
}
if(toggle&&menu){
  toggle.addEventListener('click',()=>menuSet(menu.hidden));
  const modified=e=>e.altKey||e.ctrlKey||e.metaKey||e.shiftKey;
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||menu.hidden||e.defaultPrevented||e.isComposing||modified(e))return;
    e.preventDefault();
    menuSet(false,true);
  });
  const inside=target=>menu.contains(target)||toggle.contains(target);
  // This is a disclosure, not a modal. Let Tab continue into the page without
  // leaving the open navigation obscuring the newly focused control.
  function closeOutside(e){
    if(!menu.hidden&&!inside(e.target))menuSet(false);
  }
  document.addEventListener('focusin',closeOutside);
  document.addEventListener('click',closeOutside);
  menu.addEventListener('click',e=>{
    const link=e.target.closest('a[href]');
    if(!link||e.defaultPrevented||e.button!==0||modified(e)||
       (link.target&&link.target!=='_self')||link.hasAttribute('download'))return;
    menuSet(false);
  });
  const basic=document.getElementById('mobile-basic-nav');
  const revealMenu=()=>{
    if(basic)basic.hidden=true;
    toggle.hidden=false;
  };
  if(basic?.contains(document.activeElement)){
    const onLeave=e=>{
      if(basic.contains(e.relatedTarget))return;
      basic.removeEventListener('focusout',onLeave);
      revealMenu();
    };
    basic.addEventListener('focusout',onLeave);
  }else revealMenu();
}
function notify(t){if(!toast)return;toast.textContent=t;toast.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{toast.hidden=true},3300)}
function fallbackCopy(text){
  const previous=document.activeElement;
  const input=document.createElement('textarea');
  input.value=text;input.readOnly=true;input.style.position='fixed';input.style.left='-9999px';
  document.body.append(input);input.select();
  try{return !!document.execCommand('copy');}catch(_){return false;}
  finally{input.remove();previous?.focus({preventScroll:true});}
}
const checksumCards=[...document.querySelectorAll('details:has([data-copy])')].flatMap(card=>{
  const button=card.querySelector('[data-copy]'),value=card.querySelector('.sha-value'),status=card.querySelector('[data-copy-status]');
  if(!button||!value||!status)return [];
  const manual=document.createElement('button');
  manual.type='button';manual.className='copy-btn';manual.textContent='选择校验值';manual.hidden=true;
  const platform=button.dataset.checksumPlatform;
  if(platform)manual.setAttribute('aria-label','选择 '+platform+' 安装包校验值');
  status.after(manual);button.hidden=false;
  return [{card,button,value,status,manual}];
});
let checksumBusy=false,checksumStalled=false;
const confirmedChecksum=({button,value})=>{
  const displayed=value.textContent.trim();
  return /^[a-f0-9]{64}$/i.test(displayed)&&button.dataset.copy===displayed?displayed:'';
};
for(const entry of checksumCards){
  const {card,button,value,status,manual}=entry;
  let receiptRevision=0;
  const hideManual=()=>{
    if(!manual.hidden&&card.open&&document.activeElement===manual){
      // Keep a keyboard user at the originating package when its fallback becomes unusable.
      card.querySelector('summary')?.focus({preventScroll:true});
    }
    manual.hidden=true;
  };
  const observeClose=new MutationObserver(changes=>{
    // Native details toggle events may coalesce close and immediate reopen.
    if(!changes.some(change=>change.oldValue!==null))return;
    receiptRevision++;
    status.textContent='';
    // Clear the old result, not an available way to select the current value.
    manual.hidden=!((checksumStalled||!manual.hidden)&&confirmedChecksum(entry));
  });
  observeClose.observe(card,{attributes:true,attributeFilter:['open'],attributeOldValue:true});
  manual.addEventListener('click',()=>{
    if(!card.open)return;
    if(!confirmedChecksum(entry)){status.textContent='校验码未确认，请刷新页面后核对。';hideManual();return;}
    value.tabIndex=-1;value.focus({preventScroll:true});
    value.scrollIntoView({block:'nearest',inline:'nearest'});
    try{
      const selection=window.getSelection();
      if(selection){
        const range=document.createRange();
        range.selectNodeContents(value);selection.removeAllRanges();selection.addRange(range);
        status.textContent='已选中该安装包的校验值，请手动复制。';
        return;
      }
    }catch(_){/* Keep the visible checksum usable when browser selection is unavailable. */}
    status.textContent='未能自动选中校验值，请在上方手动选取并复制。';
  });
  button.addEventListener('click',async()=>{
    if(checksumBusy||!card.open)return;
    const revision=receiptRevision;
    const isCurrent=()=>card.open&&revision===receiptRevision;
    const text=confirmedChecksum(entry);manual.hidden=true;
    if(!text){status.textContent='校验码未确认，请刷新页面后核对。';return;}
    checksumBusy=true;
    checksumCards.forEach(({button:b,status:receipt})=>{
      b.setAttribute('aria-disabled','true');
      receipt.textContent='';
    });
    status.textContent='正在复制校验值…';
    let stalled=false;
    const timer=setTimeout(()=>{
      stalled=checksumStalled=true;
      if(isCurrent())status.textContent='浏览器尚未确认复制结果。可选择安装包的校验值后手动复制。';
      // Selection does not issue a clipboard request while the old write is pending.
      checksumCards.forEach(item=>{item.manual.hidden=!confirmedChecksum(item);});
    },8000);
    let copied=false;
    try{
      if(window.isSecureContext&&typeof navigator.clipboard?.writeText==='function'){
        await navigator.clipboard.writeText(text);copied=true;
      }else copied=fallbackCopy(text);
    }catch(_){/* Do not start another clipboard write after a rejected modern request. */}
    finally{
      clearTimeout(timer);checksumBusy=checksumStalled=false;
      checksumCards.forEach(({button:b})=>b.removeAttribute('aria-disabled'));
      if(isCurrent()){
        if(confirmedChecksum(entry)!==text){
          status.textContent='校验值已变化，之前的复制不代表当前值。请重新核对。';
          if(confirmedChecksum(entry))manual.hidden=false;
          else hideManual();
        }else{
          status.textContent=copied?'已复制完整 SHA-256。':'未能复制。可选择该安装包的校验值后手动复制。';
          // A late receipt must not remove a fallback the user may now be focused on.
          if(!stalled)manual.hidden=copied;
        }
      }
    }
  });
}
const search=document.getElementById('faq-search');
let renderedFaqInput='';
const titles={home:'QFRemote 远程控制软件 | 官方网站',features:'产品功能 | QFRemote',pricing:'价格套餐 | QFRemote',download:'下载中心 | QFRemote',changelog:'更新日志 | QFRemote',help:'帮助中心 | QFRemote'};
function goAnchor(id,focusQuestion=false){
  if(!id)return;
  const aliases={'auto-reconnect':'remote','guide':'faq','guide-key':'keys','faq-q2':'mobile','faq-q3':'connection','faq-q4':'connection','faq-q5':'keys','faq-q7':'install'};
  const el=document.getElementById(id)||document.getElementById(aliases[id]);
  if(!el)return;
  const faq=el.closest('#faq-list details');
  if(faq?.hidden&&search){search.value='';filterFaq();}
  for(let node=el;node;node=node.parentElement){if(node.tagName==='DETAILS')node.open=true;}
  const hash=location.hash, interaction=navigationInputEpoch, origin=document.activeElement;
  requestAnimationFrame(()=>{
    if(location.hash!==hash||!el.isConnected)return;
    if(focusQuestion&&(navigationInputEpoch!==interaction||
       (document.activeElement!==origin&&document.activeElement!==document.body)))return;
    // At a panel permalink, keep the sibling tab controls below the sticky header.
    // Links to a specific instruction inside a panel still scroll to that instruction.
    const surface=el.matches('[data-panel][role="tabpanel"]')?el.closest('[data-tabs]')||el:el;
    surface.scrollIntoView({block:'start'});
    if(focusQuestion==='answer')el.focus({preventScroll:true});
    else if(focusQuestion&&faq)faq.querySelector(':scope > summary')?.focus({preventScroll:true});
  });
}
function route(){if(document.body.dataset.mode!=='preview'||(location.hash==='#main'||location.hash==='#main-title'))return;const m=location.hash.match(/^#\/([^#]*)(?:#(.*))?$/);const raw=m?m[1]:'';const key=raw||'home';const page=Object.hasOwn(titles,key)?key:'home';let anchor='';try{anchor=m&&m[2]?decodeURIComponent(m[2]):''}catch(e){}document.querySelectorAll('[data-page]').forEach(x=>x.hidden=x.dataset.page!==page);document.querySelectorAll('[data-nav]').forEach(x=>{if(x.dataset.nav===page)x.setAttribute('aria-current','page');else x.removeAttribute('aria-current')});document.title=titles[page];menuSet(false);if(anchor)goAnchor(anchor);else window.scrollTo({top:0,behavior:'instant'});}
if(document.body.dataset.mode==='preview'){window.addEventListener('hashchange',route);route();document.addEventListener('click',e=>{const link=e.target.closest('a[href^="#/"]');if(link&&link.hash===location.hash){e.preventDefault();route();}});}else if(document.body.dataset.mode==='static'){const legacy=location.hash.match(/^#\/([^#]*)(?:#(.*))?$/);if(legacy&&Object.hasOwn(titles,legacy[1]||'home')){const k=legacy[1]||'home';const target=k==='home'?'/':'/'+k+'/';location.replace(target+(legacy[2]?'#'+legacy[2]:''));}else{window.addEventListener('hashchange',staticAnchor);staticAnchor();}}else if(document.body.dataset.mode==='topic'){window.addEventListener('hashchange',staticAnchor);staticAnchor();}
function staticAnchor(event){
  if(event?.oldURL&&event.oldURL.endsWith('#pricing-web-eligibility')){
    const previous=history.state?.qfrPricingViewport;
    if(previous?.hash===location.hash&&Number.isSafeInteger(previous.top)&&previous.top>=0)pricingRestore=previous.top;
  }
  if(restorePricingViewport()||!location.hash||(location.hash==='#main'||location.hash==='#main-title'))return;try{goAnchor(decodeURIComponent(location.hash.slice(1)))}catch(e){}}
// Save the reader's position only when following pricing's own eligibility link.
const pricingEligibility=document.querySelector('#pricing-purchase a[href="#pricing-web-eligibility"]');
let pricingHash=window.location?.hash||'';
var pricingRestore=null;
function restorePricingViewport(){
  if(!Number.isSafeInteger(pricingRestore))return false;
  const position=pricingRestore;
  pricingRestore=null;
  requestAnimationFrame(()=>window.scrollTo({top:position,behavior:'instant'}));
  return true;
}
if(pricingEligibility){
  pricingEligibility.addEventListener('click',event=>{
    if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
    if(location.hash!==''&&location.hash!=='#pricing-purchase')return;
    try{
      history.replaceState({...history.state,qfrPricingViewport:{hash:location.hash,top:Math.round(window.scrollY)}},'');
      // The accepted click records the destination before native navigation events.
      pricingHash=pricingEligibility.hash;
    }catch(_){}
  });
  window.addEventListener('popstate',event=>{
    const from=pricingHash;
    // A rapid Back can occur before the previous hashchange callback ran.
    pricingHash=location.hash;
    const previous=event.state?.qfrPricingViewport;
    if(from!=='#pricing-web-eligibility'||previous?.hash!==location.hash||
       !Number.isSafeInteger(previous.top)||previous.top<0)return;
    pricingRestore=previous.top;
    // Empty fragments are ignored by the generic anchor handler.
    if(!location.hash)restorePricingViewport();
  });
  window.addEventListener('hashchange',()=>{pricingHash=location.hash;});
}
function faqText(value){return value.normalize('NFKC').toLocaleLowerCase().trim();}
function filterFaq(){
  if(!search)return;
  renderedFaqInput=search.value;
  const query=faqText(renderedFaqInput);
  const terms=query?query.split(/\s+/):[];
 let visible=0;
  // A query that names a dedicated guide (its keyword list covers every term)
  // shows that guide only; incidental mentions inside other answers must not
  // keep those answers on screen. Everything else keeps the documented
  // title-AND-body matching.
  const topicsEarly=document.getElementById('faq-topic-results');
  const guided=!!query&&!!topicsEarly&&[...topicsEarly.querySelectorAll('[data-faq-terms]')]
    .some(link=>terms.every(term=>faqText(link.dataset.faqTerms).includes(term)));
  document.querySelectorAll('#faq-list details').forEach(item=>{
    // Minimal/DOM-less shells and older browsers may not expose querySelector
    // on the element: fall back to the whole section instead of throwing.
    const summary=typeof item.querySelector==='function'?item.querySelector(':scope > summary'):null;
    const haystack=faqText(guided?(summary?summary.textContent:item.textContent):item.textContent);
    item.hidden=!terms.every(term=>haystack.includes(term));
    if(!item.hidden)visible++;
  });
  let guides=0;
  const topics=document.getElementById('faq-topic-results');
  if(topics){
    for(const link of topics.querySelectorAll('[data-faq-terms]')){
      const keywords=faqText(link.dataset.faqTerms);
      link.hidden=!query||!terms.every(term=>keywords.includes(term));
      if(!link.hidden)guides++;
    }
    topics.hidden=guides===0;
  }
  const empty=document.getElementById('no-results');
  if(empty)empty.hidden=visible+guides!==0;
  const clear=document.getElementById('faq-clear');
  if(clear)clear.hidden=search.value.length===0;
  const feedback=document.getElementById('faq-feedback');
  if(feedback){
    const message=!query?`已显示全部 ${visible} 条问题。`:
      guides&&visible?`找到 ${visible} 条相关问题和 ${guides} 项帮助说明。`:
      guides?`找到 ${guides} 项帮助说明。`:visible?`找到 ${visible} 条相关问题。`:'未找到相关问题。';
    if(feedback.textContent!==message)feedback.textContent=message;
  }
}
if(search){
  // Only an explicit FAQ shortcut moves focus; loading a deep link or using Back does not.
  document.querySelector('.support-shortcuts')?.addEventListener('click',event=>{
    if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
    const link=event.target.closest('a[href^="#"]');
    if(!link||link.target||document.body.dataset.mode==='preview')return;
    let id='';
    try{id=decodeURIComponent(link.hash.slice(1));}catch(_){return;}
    const question=document.getElementById(id);
    if(!question?.matches('#faq-list details'))return;
    if(link.hash!==location.hash) {
      try{history.pushState(history.state,'',link.hash);}catch(_){return;}
    }
    event.preventDefault();
    goAnchor(id,true);
  });
  for(const section of ['install-platform-help','private-support-option','faq-topic-results']) document.getElementById(section)?.addEventListener('click',event=>{
    if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
    const link=event.target.closest('a[href^="#"]');
    const id=link?.hash.slice(1);
    if(!['windows-install-answer','android-install-answer','apple-install-answer','account-appeal-steps','account-recovery','account-closure'].includes(id))return;
    if(!document.getElementById(id))return;
    if(link.hash!==location.hash){
      try{history.pushState(history.state,'',link.hash);}catch(_){return;}
    }
    event.preventDefault();
    goAnchor(id,'answer');
  });
  document.getElementById('main')?.addEventListener('click',event=>{
    if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
    const link=event.target.closest(':is(#qfcore-guide,#stop-or-revoke,#contact,#network-recovery) a[href="#directory-recovery"]');
    if(!link||link.target||document.body.dataset.mode!=='static'||!document.getElementById('directory-recovery'))return;
    // Visible destinations keep native anchor behavior. Reveal a filtered result first.
    if(!document.getElementById('connection')?.hidden)return;
    if(link.hash!==location.hash){
      try{history.pushState(history.state,'',link.hash);}catch(_){return;}
    }
    event.preventDefault();
    goAnchor('directory-recovery','answer');
  });
  let composing=false;
  search.addEventListener('compositionstart',()=>{composing=true;});
  search.addEventListener('compositionend',()=>{composing=false;filterFaq();});
  search.addEventListener('input',event=>{if(!composing&&!event?.isComposing)filterFaq();});
  // On Back, the browser may restore the query after the initial page setup.
  // Synchronize the list without moving focus or storing the query ourselves.
  window.addEventListener('pageshow',()=>{
    const syncRestoredFaq=()=>{
      if(!composing&&search.value!==renderedFaqInput)filterFaq();
    };
    syncRestoredFaq();
    requestAnimationFrame(syncRestoredFaq);
  });
  search.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||event.defaultPrevented||event.repeat||composing||event.isComposing||
       event.keyCode===229||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||!faqText(search.value))return;
    filterFaq();
    const target=document.querySelector('#faq-list details:not([hidden]) > summary')||
      document.querySelector('#faq-topic-results:not([hidden]) a:not([hidden])');
    if(!target)return;
    event.preventDefault();
    target.focus();
  });
  document.getElementById('faq-edit-query')?.addEventListener('click',()=>{
    search.focus();
    search.select();
  });
  function clearFaqSearch(){
    search.value='';
    search.focus();
    filterFaq();
  }
  function faqEscape(event){
    if(event.key!=='Escape'||event.defaultPrevented||composing||event.isComposing||
       event.keyCode===229||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||!faqText(search.value))return;
    event.preventDefault();
    event.stopPropagation();
    clearFaqSearch();
  }
  search.addEventListener('keydown',faqEscape);
  document.getElementById('faq-list')?.addEventListener('keydown',faqEscape);
  for(const id of ['faq-topic-results','no-results']) {
    document.getElementById(id)?.addEventListener('keydown',faqEscape);
  }
  document.getElementById('faq-clear')?.addEventListener('click',clearFaqSearch);
  const tools=document.getElementById('faq-tools');
  if(tools){
    tools.hidden=false;
    if(search.value)filterFaq();
  }
}
if(document.body.dataset.mode!=='preview')document.addEventListener('click',e=>{
  if(e.defaultPrevented||e.button!==0||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return;
  const link=e.target.closest('a[href^="#"]');
  if(link&&(!link.target||link.target==='_self')&&!link.hasAttribute('download')&&
      link.hash===location.hash&&link.hash!=='#main'&&link.hash!=='#main-title')staticAnchor();
});
})();
(()=>{
  function panelRef(hash){
    if(!hash)return '';
    if(hash.startsWith('#/')){
      const inner=hash.indexOf('#',1);
      if(inner<0)return '';
      hash=hash.slice(inner);
    }
    try{return decodeURIComponent(hash.slice(1));}catch(_){return '';}
  }
  document.querySelectorAll('[data-tabs]').forEach(group=>{
    const rail=group.querySelector('[role="tablist"]');
    const tabs=[...group.querySelectorAll('[data-tab]')], panels=[...group.querySelectorAll('[data-panel]')];
    const panelsById=new Map(panels.map(panel=>[panel.id,panel]));
    const pairs=tabs.map(tab=>({tab,panel:panelsById.get(tab.getAttribute('aria-controls'))}));
    // Only activate a complete one-to-one set; static content remains available otherwise.
    if(!rail||!pairs.length||pairs.length!==panels.length||
       new Set(pairs.map(({panel})=>panel)).size!==panels.length||
       pairs.some(({tab,panel})=>!tab.id||!panel?.id||panel.getAttribute('aria-labelledby')!==tab.id||!rail.contains(tab)))return;
    function choiceFor(hash){
      const target=document.getElementById(panelRef(hash));
      return target?pairs.find(({tab,panel})=>tab===target||panel===target||panel.contains(target)):undefined;
    }
    function select(choice,{focus=false,rewrite=false}={}){
      for(const pair of pairs){
        const active=pair===choice;
        pair.tab.setAttribute('aria-selected',String(active));
        pair.tab.tabIndex=active?0:-1;
        pair.panel.hidden=!active;
      }
      // Keep an already shared panel link accurate without creating a history entry
      // for each arrow, or rewriting unrelated page anchors.
      if(rewrite&&choiceFor(location.hash)&&window.history&&
         document.body.dataset.mode!=='preview'){
        const next='#'+encodeURIComponent(choice.panel.id);
        if(next!==location.hash){
          try{window.history.replaceState(window.history.state,'',next);}catch(_){}
        }
      }
      if(focus)choice.tab.focus();
    }
    for(const [i,choice] of pairs.entries()){
      const {tab,panel}=choice;
      panel.setAttribute('role','tabpanel');
      panel.tabIndex=0;
      tab.addEventListener('click',()=>select(choice,{rewrite:true}));
      tab.addEventListener('keydown',event=>{
        if(event.defaultPrevented||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
        const n=event.key==='ArrowRight'?(i+1)%pairs.length:
          event.key==='ArrowLeft'?(i+pairs.length-1)%pairs.length:
          event.key==='Home'?0:event.key==='End'?pairs.length-1:null;
        if(n===null)return;
        event.preventDefault();
        select(pairs[n],{focus:true,rewrite:true});
      });
    }
    rail.hidden=false;
    select(choiceFor(location.hash)||pairs[0]);
    let historyFocus;
    const losesFocus=(choice,active)=>pairs.some(pair=>pair!==choice&&
      (pair.tab===active||pair.panel.contains(active)));
    window.addEventListener('popstate',()=>{
      const choice=choiceFor(location.hash);
      // Some browsers clear focus as they try to target the still hidden panel.
      historyFocus=choice&&losesFocus(choice,document.activeElement)?location.hash:null;
    });
    window.addEventListener('hashchange',()=>{
      const choice=choiceFor(location.hash);
      const fromHistory=historyFocus===location.hash;
      historyFocus=null;
      if(!choice)return;
      const active=document.activeElement;
      const losingFocus=losesFocus(choice,active)||(fromHistory&&active===document.body);
      select(choice);
      // History must not steal external focus, but a tab or panel that is
      // becoming inactive cannot remain the keyboard's starting point.
      if(losingFocus)choice.tab.focus({preventScroll:true});
    });
    document.addEventListener('click',event=>{
      if(event.defaultPrevented||event.button>0||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
      const link=event.target.closest('a[href^="#"]');
      const choice=link&&choiceFor(link.hash);
      if(!choice||link.target&&link.target!=='_self')return;
      select(choice);
      // Native anchor navigation owns the hash/history and may focus the panel
      // before the next paint. A later user action must win over our fallback.
      const interaction=navigationInputEpoch, origin=document.activeElement;
      requestAnimationFrame(()=>{
        const active=document.activeElement;
        if(location.hash!==link.hash||navigationInputEpoch!==interaction||
           (active!==origin&&active!==document.body))return;
        if(active!==choice.panel)choice.panel.focus({preventScroll:true});
      });
    });
  });
})();
// 邀请活动入口按同一截止时刻自动关闭；页面从往返缓存恢复时也再判一次。
// 直达邀请页仍由该页自己的截止判定兜底，本段只负责首页/专题页入口。
(()=>{
  const entry=document.querySelector('[data-invite-entry]');
  if(!entry)return;
  const end=Date.parse(entry.getAttribute('data-invite-end')||'');
  if(!Number.isFinite(end))return;
  const close=()=>{
    if(Date.now()<end)return;
    entry.remove();
  };
  close();
  window.addEventListener('pageshow',close);
  if(Date.now()<end)setInterval(close,60000);
})();
})();
