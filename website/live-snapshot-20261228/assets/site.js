(()=>{ "use strict";
const menu=document.getElementById('mobile-menu'),toggle=document.getElementById('menu-toggle'),main=document.getElementById('main'),toast=document.getElementById('toast');let toastTimer;const mobile=matchMedia('(max-width:920px)');
function menuSet(on,focus=false){
  if(!menu||!toggle)return;
  menu.hidden=!on;
  toggle.setAttribute('aria-expanded',String(on));
  toggle.setAttribute('aria-label',on?'关闭菜单':'打开菜单');
  if(focus)toggle.focus();
}
if(toggle&&menu){
  toggle.addEventListener('click',()=>menuSet(menu.hidden));
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!menu.hidden)menuSet(false,true);
  });
  const inside=target=>menu.contains(target)||toggle.contains(target);
  // This is a disclosure, not a modal. Let Tab continue into the page without
  // leaving the open navigation obscuring the newly focused control.
  function closeOutside(e){
    if(!menu.hidden&&!inside(e.target))menuSet(false);
  }
  document.addEventListener('focusin',closeOutside);
  document.addEventListener('click',closeOutside);
  menu.addEventListener('click',e=>{if(e.target.closest('a'))menuSet(false);});
  function resizeMenu(e){
    if(e.matches)return;
    const active=document.activeElement;
    const transferFocus=inside(active);
    const current=active?.closest('a');
    menuSet(false);
    if(!transferFocus)return;
    const destination=current&&Array.from(document.querySelectorAll('.nav a,.desktop-cta a'))
      .find(item=>item.href===current.href);
    const next=destination||document.querySelector('.nav [aria-current="page"]')||main;
    next?.focus({preventScroll:true});
  }
  if(mobile.addEventListener)mobile.addEventListener('change',resizeMenu);
  else if(mobile.addListener)mobile.addListener(resizeMenu);
}
function notify(t){if(!toast)return;toast.textContent=t;toast.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{toast.hidden=true},3300)}
// Static checksums remain readable without JS. Enable only working copy actions.
function fallbackCopy(text){
  const input=document.createElement('textarea');
  input.value=text;
  input.readOnly=true;
  input.style.cssText='position:fixed;left:-9999px';
  const previous=document.activeElement;
  document.body.append(input);
  try{
    input.focus({preventScroll:true});
    input.select();
    return document.execCommand('copy');
  }finally{
    input.remove();
    previous?.focus({preventScroll:true});
  }
}
const copies=Array.from(document.querySelectorAll('.download-product button[data-copy]'));
let copying=false;
for(const button of copies){
  const details=button.closest('details');
  const value=details?.querySelector('.sha-value');
  const status=details?.querySelector('[data-copy-status]');
  if(!value||!status)continue;
  button.addEventListener('click',async()=>{
    if(copying)return;
    const text=button.dataset.copy;
    if(!/^[a-f0-9]{64}$/.test(text)||text!==value.textContent.trim()){
      status.textContent='校验码未确认，请刷新后重试。';
      return;
    }
    copying=true;
    for(const copy of copies)copy.setAttribute('aria-disabled','true');
    status.textContent='正在复制…';
    const pending=setTimeout(()=>{status.textContent='浏览器尚未确认复制结果，请手动核对。';},8000);
    let ok=false;
    try{
      if(window.isSecureContext&&typeof navigator.clipboard?.writeText==='function'){
        await navigator.clipboard.writeText(text);
        ok=true;
      }else{
        ok=fallbackCopy(text);
      }
    }catch{
      // A late fallback could overwrite a newer selection or steal focus.
    }finally{
      clearTimeout(pending);
      copying=false;
      for(const copy of copies)copy.removeAttribute('aria-disabled');
      status.textContent=ok?'已复制完整 SHA-256。':'未能复制，请手动选择校验码复制。';
      notify(ok?'已复制完整 SHA-256':'复制失败，请手动选择校验码复制。');
    }
  });
  button.hidden=false;
}
document.querySelector('.skip')?.addEventListener('click',e=>{e.preventDefault();main.focus();main.scrollIntoView({block:'start'});});
const search=document.getElementById('faq-search');
const titles={home:'QFRemote 远程控制软件 | 官方网站',features:'产品功能 | QFRemote',pricing:'价格套餐 | QFRemote',download:'下载中心 | QFRemote',changelog:'更新日志 | QFRemote',help:'帮助中心 | QFRemote'};
function goAnchor(id){if(!id)return;const aliases={'auto-reconnect':'remote','guide':'faq','guide-key':'keys','faq-q2':'mobile','faq-q3':'connection','faq-q4':'connection','faq-q5':'keys','faq-q7':'install'};const el=document.getElementById(id)||document.getElementById(aliases[id]);if(!el)return;const faq=el.closest('#faq-list details');if(faq?.hidden&&search){search.value='';filterFaq();}for(let node=el;node;node=node.parentElement){if(node.tagName==='DETAILS')node.open=true;}requestAnimationFrame(()=>el.scrollIntoView({block:'start'}));}
function route(){if(document.body.dataset.mode!=='preview'||location.hash==='#main')return;const m=location.hash.match(/^#\/([^#]*)(?:#(.*))?$/);const raw=m?m[1]:'';const key=raw||'home';const page=Object.hasOwn(titles,key)?key:'home';let anchor='';try{anchor=m&&m[2]?decodeURIComponent(m[2]):''}catch(e){}document.querySelectorAll('[data-page]').forEach(x=>x.hidden=x.dataset.page!==page);document.querySelectorAll('[data-nav]').forEach(x=>{if(x.dataset.nav===page)x.setAttribute('aria-current','page');else x.removeAttribute('aria-current')});document.title=titles[page];menuSet(false);if(anchor)goAnchor(anchor);else window.scrollTo({top:0,behavior:'instant'});}
if(document.body.dataset.mode==='preview'){window.addEventListener('hashchange',route);route();document.addEventListener('click',e=>{const link=e.target.closest('a[href^="#/"]');if(link&&link.hash===location.hash){e.preventDefault();route();}});}else if(document.body.dataset.mode==='static'){const legacy=location.hash.match(/^#\/([^#]*)(?:#(.*))?$/);if(legacy&&Object.hasOwn(titles,legacy[1]||'home')){const k=legacy[1]||'home';const target=k==='home'?'/':'/'+k+'/';location.replace(target+(legacy[2]?'#'+legacy[2]:''));}else{window.addEventListener('hashchange',staticAnchor);staticAnchor();}}else if(document.body.dataset.mode==='topic'){window.addEventListener('hashchange',staticAnchor);staticAnchor();}
function staticAnchor(){if(!location.hash||location.hash==='#main')return;try{goAnchor(decodeURIComponent(location.hash.slice(1)))}catch(e){}}
function faqText(value){return value.normalize('NFKC').toLocaleLowerCase().trim();}
function filterFaq(){
  if(!search)return;
  const query=faqText(search.value);
  const terms=query?query.split(/\s+/):[];
  let visible=0;
  document.querySelectorAll('#faq-list details').forEach(item=>{
    const text=faqText(item.textContent);
    item.hidden=!terms.every(term=>text.includes(term));
    if(!item.hidden)visible++;
  });
  const empty=document.getElementById('no-results');
  if(empty)empty.hidden=visible!==0;
  const clear=document.getElementById('faq-clear');
  if(clear)clear.hidden=search.value.length===0;
  const feedback=document.getElementById('faq-feedback');
  if(feedback){
    const message=!query?`已显示全部 ${visible} 条问题。`:visible?`找到 ${visible} 条相关问题。`:'未找到相关问题。';
    if(feedback.textContent!==message)feedback.textContent=message;
  }
}
if(search){
  let composing=false;
  search.addEventListener('compositionstart',()=>{composing=true;});
  search.addEventListener('compositionend',()=>{composing=false;filterFaq();});
  search.addEventListener('input',event=>{if(!composing&&!event?.isComposing)filterFaq();});
  document.getElementById('faq-clear')?.addEventListener('click',()=>{
    search.value='';
    search.focus();
    filterFaq();
  });
  const tools=document.getElementById('faq-tools');
  if(tools){
    tools.hidden=false;
    if(search.value)filterFaq();
  }
}
if(document.body.dataset.mode!=='preview')document.addEventListener('click',e=>{const link=e.target.closest('a[href^="#"]');if(link&&link.hash===location.hash&&link.hash!=='#main')staticAnchor();});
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
    window.addEventListener('hashchange',()=>{
      const choice=choiceFor(location.hash);
      if(choice)select(choice);
    });
    document.addEventListener('click',event=>{
      if(event.defaultPrevented||event.button>0||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
      const link=event.target.closest('a[href^="#"]');
      const choice=link&&choiceFor(link.hash);
      if(!choice||link.target&&link.target!=='_self')return;
      select(choice);
      // Let the real link own the hash/history. Move focus only for the explicit
      // link action, never for cold entry or back/forward history.
      requestAnimationFrame(()=>{
        if(location.hash===link.hash)choice.panel.focus({preventScroll:true});
      });
    });
  });
})();
