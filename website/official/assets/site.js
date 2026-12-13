(()=>{ "use strict";
const menu=document.getElementById('mobile-menu'),toggle=document.getElementById('menu-toggle'),main=document.getElementById('main'),toast=document.getElementById('toast');let toastTimer;const mobile=matchMedia('(max-width:920px)');
function menuSet(on,focus=false){if(!menu||!toggle)return;menu.hidden=!on;toggle.setAttribute('aria-expanded',String(on));toggle.setAttribute('aria-label',on?'关闭菜单':'打开菜单');if(focus)toggle.focus();}if(toggle&&menu)toggle.addEventListener('click',()=>menuSet(menu.hidden));document.addEventListener('keydown',e=>{if(e.key==='Escape'&&menu&&!menu.hidden)menuSet(false,true)});document.addEventListener('click',e=>{if(menu&&!menu.hidden&&!menu.contains(e.target)&&!toggle?.contains(e.target))menuSet(false)});if(mobile.addEventListener)mobile.addEventListener('change',e=>{if(!e.matches)menuSet(false)});if(menu)menu.addEventListener('click',e=>{if(e.target.closest('a'))menuSet(false)});
function notify(t){if(!toast)return;toast.textContent=t;toast.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{toast.hidden=true},3300)}
function fallbackCopy(text){const input=document.createElement('textarea');input.value=text;input.setAttribute('readonly','');input.style.position='fixed';input.style.left='-9999px';document.body.append(input);input.select();let ok=false;try{ok=document.execCommand('copy')}catch(e){}input.remove();return ok;}
document.addEventListener('click',async e=>{const btn=e.target.closest('[data-copy]');if(!btn)return;const value=btn.dataset.copy;btn.disabled=true;let ok=false;try{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(value);ok=true;}else ok=fallbackCopy(value);}catch(e){ok=fallbackCopy(value)}finally{btn.disabled=false;btn.focus({preventScroll:true});notify(ok?'已复制完整 SHA-256':'复制失败，请手动选择校验码复制。');}});
document.querySelector('.skip')?.addEventListener('click',e=>{e.preventDefault();main.focus();main.scrollIntoView({block:'start'});});
const search=document.getElementById('faq-search');
const titles={home:'QFRemote 远程控制软件 | 官方网站',features:'产品功能 | QFRemote',pricing:'价格套餐 | QFRemote',download:'下载中心 | QFRemote',changelog:'更新日志 | QFRemote',help:'帮助中心 | QFRemote'};
function goAnchor(id){if(!id)return;const aliases={'auto-reconnect':'remote','guide':'faq','guide-key':'keys','faq-q2':'mobile','faq-q3':'connection','faq-q4':'connection','faq-q5':'keys','faq-q7':'install'};const el=document.getElementById(id)||document.getElementById(aliases[id]);if(!el)return;const faq=el.closest('#faq-list details');if(faq?.hidden&&search){search.value='';filterFaq();}for(let node=el;node;node=node.parentElement){if(node.tagName==='DETAILS')node.open=true;}requestAnimationFrame(()=>el.scrollIntoView({block:'start'}));}
function route(){if(document.body.dataset.mode!=='preview'||location.hash==='#main')return;const m=location.hash.match(/^#\/([^#]*)(?:#(.*))?$/);const raw=m?m[1]:'';const key=raw||'home';const page=Object.hasOwn(titles,key)?key:'home';let anchor='';try{anchor=m&&m[2]?decodeURIComponent(m[2]):''}catch(e){}document.querySelectorAll('[data-page]').forEach(x=>x.hidden=x.dataset.page!==page);document.querySelectorAll('[data-nav]').forEach(x=>{if(x.dataset.nav===page)x.setAttribute('aria-current','page');else x.removeAttribute('aria-current')});document.title=titles[page];menuSet(false);if(anchor)goAnchor(anchor);else window.scrollTo({top:0,behavior:'instant'});}
if(document.body.dataset.mode==='preview'){window.addEventListener('hashchange',route);route();document.addEventListener('click',e=>{const link=e.target.closest('a[href^="#/"]');if(link&&link.hash===location.hash){e.preventDefault();route();}});}else if(document.body.dataset.mode==='static'){const legacy=location.hash.match(/^#\/([^#]*)(?:#(.*))?$/);if(legacy&&Object.hasOwn(titles,legacy[1]||'home')){const k=legacy[1]||'home';const target=k==='home'?'/':'/'+k+'/';location.replace(target+(legacy[2]?'#'+legacy[2]:''));}else{window.addEventListener('hashchange',staticAnchor);staticAnchor();}}else if(document.body.dataset.mode==='topic'){window.addEventListener('hashchange',staticAnchor);staticAnchor();}
function staticAnchor(){if(!location.hash||location.hash==='#main')return;try{goAnchor(decodeURIComponent(location.hash.slice(1)))}catch(e){}}
function filterFaq(){if(!search)return;const q=search.value.trim().toLocaleLowerCase();let n=0;document.querySelectorAll('#faq-list details').forEach(d=>{d.hidden=q!==''&&!d.textContent.toLocaleLowerCase().includes(q);if(!d.hidden)n++});const empty=document.getElementById('no-results');if(empty)empty.hidden=n>0;}
if(search)search.addEventListener('input',filterFaq);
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
