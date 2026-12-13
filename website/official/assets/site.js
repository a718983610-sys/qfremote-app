(()=>{ "use strict";
const menu=document.getElementById('mobile-menu'),toggle=document.getElementById('menu-toggle'),main=document.getElementById('main');const mobile=matchMedia('(max-width:920px)');
function menuSet(on,focus=false){if(!menu||!toggle)return;menu.hidden=!on;toggle.setAttribute('aria-expanded',String(on));toggle.setAttribute('aria-label',on?'关闭菜单':'打开菜单');if(focus)toggle.focus();}if(toggle&&menu)toggle.addEventListener('click',()=>menuSet(menu.hidden));document.addEventListener('keydown',e=>{if(e.key==='Escape'&&menu&&!menu.hidden)menuSet(false,true)});document.addEventListener('click',e=>{if(menu&&!menu.hidden&&!menu.contains(e.target)&&!toggle?.contains(e.target))menuSet(false)});if(mobile.addEventListener)mobile.addEventListener('change',e=>{if(!e.matches)menuSet(false)});if(menu)menu.addEventListener('click',e=>{if(e.target.closest('a'))menuSet(false)});
// Copy only a published checksum from the same visible download card.
function fallbackCopy(text){
  const prior=document.activeElement;
  const input=document.createElement('textarea');
  input.value=text;
  input.readOnly=true;
  input.style.cssText='position:fixed;opacity:0;pointer-events:none;inset:0 auto auto 0';
  document.body.append(input);
  let copied=false;
  try{
    input.focus({preventScroll:true});
    input.select();
    copied=document.execCommand('copy')===true;
  }catch(_){}
  finally{
    const restore=document.activeElement===input;
    input.remove();
    if(restore&&prior?.isConnected)prior.focus({preventScroll:true});
  }
  return copied;
}
const copyButtons=[...document.querySelectorAll('[data-copy]')];
let copyBusy=false;
for(const button of copyButtons){
  const card=button.closest('details');
  const status=card?.querySelector('[data-copy-status]');
  const code=card?.querySelector('.sha-value');
  if(!status||!code)continue;
  button.hidden=false;
  button.addEventListener('click',async ()=>{
    if(copyBusy)return;
    const visible=code.textContent.trim(),expected=button.dataset.copy;
    const valid=/^[0-9a-f]{64}$/i;
    if(!valid.test(visible)||!valid.test(expected)||visible.toLowerCase()!==expected.toLowerCase()){
      status.textContent='校验码未确认，请勿使用这条校验码。';
      return;
    }
    copyBusy=true;
    for(const control of copyButtons)control.setAttribute('aria-disabled','true');
    status.textContent='正在等待复制确认…';
    const slow=setTimeout(()=>{
      if(status.isConnected)status.textContent='尚未确认复制，可手动选择校验码。';
    },8000);
    let copied=false;
    try{
      if(window.isSecureContext&&typeof navigator.clipboard?.writeText==='function'){
        await navigator.clipboard.writeText(visible);
        copied=true;
      }else{
        // Only try the legacy command during the original user gesture. An
        // asynchronous rejection cannot safely restore that gesture or focus.
        copied=fallbackCopy(visible);
      }
    }catch(_){}
    finally{
      clearTimeout(slow);
      copyBusy=false;
      for(const control of copyButtons)control.removeAttribute('aria-disabled');
      if(status.isConnected)status.textContent=copied?'已复制完整 SHA-256。':'未能复制，请手动选择校验码。';
    }
  });
}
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
})();(()=>{document.querySelectorAll('[data-tabs]').forEach(group=>{const tabs=[...group.querySelectorAll('[data-tab]')],panels=[...group.querySelectorAll('[data-panel]')];function select(n,focus=false){tabs.forEach((t,i)=>{t.setAttribute('aria-selected',String(i===n));t.tabIndex=i===n?0:-1;});panels.forEach((p,i)=>p.hidden=i!==n);if(focus)tabs[n].focus();}tabs.forEach((t,i)=>{t.addEventListener('click',()=>select(i));t.addEventListener('keydown',e=>{let n;if(e.key==='ArrowRight')n=(i+1)%tabs.length;else if(e.key==='ArrowLeft')n=(i+tabs.length-1)%tabs.length;else if(e.key==='Home')n=0;else if(e.key==='End')n=tabs.length-1;else return;e.preventDefault();select(n,true);});});function selectAnchor(){let id;try{id=decodeURIComponent(location.hash.slice(1));}catch(e){return false;}if(!id)return false;const target=document.getElementById(id);if(!target)return false;const index=panels.findIndex(p=>p===target||p.contains(target));if(index<0||index>=tabs.length)return false;select(index);return true;}if(!selectAnchor())select(0);window.addEventListener('hashchange',selectAnchor);document.addEventListener('click',e=>{const link=e.target.closest('a[href^="#"]');if(link&&link.hash===location.hash)selectAnchor();});});})();
