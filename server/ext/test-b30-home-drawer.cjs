'use strict';
// QF_CHROMIUM=/path/to/chromium node --test server/ext/test-b30-home-drawer.cjs
// Actual standalone /home document, with only isolated GET fixtures. Never
// forward an action, call a service or operate a real account or device.
const {test,after} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../webapp/tests')]}));
const {homePageHtml} = require('./home-page');
let browser;
after(async()=>{if(browser)await browser.close();});
async function open(t,width=390,height=640){
  if(!browser)browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined});
  const p=await browser.newPage({viewport:{width,height},reducedMotion:'reduce',serviceWorkers:'block'});
  p.setDefaultTimeout(2400);
  const f={p,errors:[],reads:[]};
  const data={
    '/home/api/stats':{ok:true,user:'fixture',displayName:'示例',isAdmin:false,devices:[],groups:[],deviceCount:0,onlineCount:0,storageBytes:0,lastLoginMs:null},
    '/license/api/me':{ok:true,username:'fixture',planName:'示例套餐',displayStatus:'正常',hasKey:false,
      slots:{pc:0,mobile:0,pcMax:2,mobileMax:2},webEnabled:false},
    '/license/api/transfers':{ok:true,incoming:[],outgoing:[],keys:[]},
    '/release.json':{version:'2.4.4'}
  };
  p.on('pageerror',e=>f.errors.push(e.message));
  t.after(async()=>{await p.close();assert.deepEqual(f.errors,[]);});
  await p.route('**/*',r=>{
    const req=r.request(),u=new URL(req.url()),k=u.pathname;
    if(u.origin!=='https://home.invalid'||req.method()!=='GET'){
      f.errors.push(req.method()+' '+k);return r.abort();
    }
    f.reads.push(k);
    if(k==='/home')return r.fulfill({contentType:'text/html; charset=utf-8',body:homePageHtml()});
    if(k==='/friends')return r.fulfill({contentType:'text/html',body:'<p>fixture</p>'});
    if(k==='/release.json'&&f.release)return f.release(r);
    if(data[k])return r.fulfill({json:data[k]});
    f.errors.push('unhandled '+k);return r.abort();
  });
  await p.goto('https://home.invalid/home');
  await p.waitForFunction(()=>document.querySelector('#chipName').innerText==='示例');
  return f;
}
async function opened(p){
  assert.equal(await p.locator('#burger').getAttribute('aria-expanded'),'true');
  assert.equal(await p.getByRole('dialog',{name:'主导航'}).count(),1);
  assert.equal(await p.locator('#qfSide').getAttribute('aria-modal'),'true');
  assert.equal(await p.locator('#qfSide').evaluate(e=>e.inert),false);
  assert.equal(await p.locator('#top').evaluate(e=>e.inert),true);
  assert.equal(await p.evaluate(()=>getComputedStyle(document.documentElement).overflowY),'hidden');
  assert.equal(await p.getByRole('button',{name:'关闭导航'}).evaluate(e=>e===document.activeElement),true);
}
async function closed(p){
  assert.equal(await p.locator('#burger').getAttribute('aria-expanded'),'false');
  assert.equal(await p.locator('#qfSide').evaluate(e=>e.inert),true);
  assert.equal(await p.locator('#qfSide').isVisible(),false);
  assert.equal(await p.getByRole('dialog',{name:'主导航'}).count(),0);
  assert.equal(await p.locator('#top').evaluate(e=>e.inert),false);
  assert.notEqual(await p.evaluate(()=>getComputedStyle(document.documentElement).overflowY),'hidden');
}
const active=p=>p.evaluate(()=>document.activeElement.id);
test('a closed mobile drawer is not in the Tab order; Enter, Shift+Tab, Tab and Escape are scoped',async t=>{
  const {p}=await open(t);
  await p.keyboard.press('Tab');
  assert.equal(await active(p),'burger');
  await closed(p);
  assert.equal(await p.locator('#burger').getAttribute('aria-controls'),'qfSide');
  await p.keyboard.press('Enter');
  await opened(p);
  await p.keyboard.press('Shift+Tab');
  assert.equal(await p.evaluate(()=>document.activeElement.dataset.nav),'logout');
  await p.keyboard.press('Tab');
  await opened(p);
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(()=>document.activeElement.dataset.nav),'home');
  await p.evaluate(()=>document.querySelector('#qfSearch').focus());
  assert.equal(await p.evaluate(()=>document.activeElement.dataset.nav),'home');
  await p.keyboard.press('Escape');
  await closed(p);
  assert.equal(await active(p),'burger');
  await p.keyboard.press('Tab');
  assert.equal(await active(p),'qfSearch');
});
test('scrim and close button restore focus without triggering an underlying control or losing scroll',async t=>{
  const {p,reads}=await open(t,320,520);
  await p.locator('#burger').focus();
  await p.evaluate(()=>scrollTo(0,30));
  const before=await p.evaluate(()=>scrollY);
  const initial=reads.length;
  assert.equal(before,30);
  await p.keyboard.press('Enter');
  await opened(p);
  await p.mouse.click(312,180);
  await closed(p);
  assert.equal(await active(p),'burger');
  assert.equal(await p.evaluate(()=>scrollY),before);
  await p.locator('#burger').click();
  await p.getByRole('button',{name:'关闭导航'}).click();
  await closed(p);
  assert.equal(await active(p),'burger');
  assert.equal(reads.length,initial);
});
test('search can hide every destination without hiding the only exit or breaking the focus loop',async t=>{
  const {p}=await open(t);
  await p.locator('#qfSearch').fill('no-such-entry');
  await p.locator('#burger').click();
  await opened(p);
  assert.match(await p.locator('#qfSide').innerText(),/没有匹配的导航/);
  for(const key of ['Tab','Shift+Tab']){
    await p.keyboard.press(key);
    await opened(p);
  }
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('#qfSearch').inputValue(),'no-such-entry');
  await p.locator('#qfSearch').fill('好友');
  await p.locator('#burger').click();
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(()=>document.activeElement.dataset.nav),'friends');
  await p.keyboard.press('Tab');
  await opened(p);
});
test('320 x 380: large type, scroll, reduced motion, visible focus rings and 44px controls',async t=>{
  const {p}=await open(t,320,380);
  assert.ok(await p.locator('#burger').evaluate(b=>b.offsetWidth>=44&&b.offsetHeight>=44));
  await p.addStyleTag({content:'#qfSide .nav,#qfSide .brand b{font-size:25px!important}'});
  await p.locator('#burger').click();
  await opened(p);
  assert.ok(await p.locator('#qfSide').evaluate(d=>d.scrollWidth<=d.clientWidth &&
    d.offsetHeight<=innerHeight && d.offsetWidth<=innerWidth-44 && d.scrollHeight>d.clientHeight &&
    getComputedStyle(d).transitionDuration==='0s' && Array.from(d.querySelectorAll('button')).every(b=>
      !b.getClientRects().length||(b.offsetWidth>=44&&b.offsetHeight>=44&&b.scrollWidth<=b.clientWidth))));
  await p.keyboard.press('Shift+Tab');
  assert.ok(await p.evaluate(()=>{
    const b=document.activeElement,box=b.getBoundingClientRect();
    return b.dataset.nav==='logout' && box.bottom<=innerHeight && box.top>0 && getComputedStyle(b).outlineStyle!=='none';
  }));
  await p.getByRole('button',{name:'关闭导航'}).click();
  await closed(p);
});
test('720/721 breakpoint and history restore never retain a mobile lock or hide the desktop navigation',async t=>{
  const {p}=await open(t,720);
  await p.locator('#burger').click();
  await opened(p);
  await p.setViewportSize({width:721,height:660});
  await p.waitForFunction(()=>!document.getElementById('top').inert);
  assert.equal(await p.getByRole('complementary',{name:'主导航'}).count(),1);
  assert.equal(await p.locator('#burger').isVisible(),false);
  assert.equal(await p.locator('#qfSide').evaluate(d=>d.inert||d.classList.contains('open')),false);
  await p.locator('#qfSide [data-nav="home"]').focus();
  await p.setViewportSize({width:720,height:640});
  await p.waitForFunction(()=>document.getElementById('qfSide').inert);
  await closed(p);
  await p.locator('#burger').click();
  await p.evaluate(()=>{
    dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
    dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
  });
  await closed(p);
  await p.locator('#burger').click();
  await opened(p);
});
test('choosing home dismisses the menu; choosing friends hands focus to the existing panel and back',async t=>{
  const {p,reads}=await open(t);
  await p.locator('#burger').click();
  await p.locator('#qfSide [data-nav="home"]').click();
  await closed(p);
  assert.equal(await active(p),'burger');
  await p.locator('#burger').click();
  await p.locator('#qfSide [data-nav="friends"]').press('Enter');
  await p.frameLocator('#qfHomePanel iframe').getByText('fixture').waitFor();
  await closed(p);
  assert.equal(await active(p),'pBack');
  await p.keyboard.press('Enter');
  assert.equal(await active(p),'burger');
  assert.equal(reads.filter(x=>x==='/friends').length,1);
});
test('a delayed read-only update prompt does not leave a second drawer over or under it',async t=>{
  const f=await open(t),{p}=f;
  let hold;
  const pending=new Promise(resolve=>{hold=resolve;});
  f.release=r=>hold(r);
  await p.locator('#burger').click();
  await p.locator('#qfSide [data-nav="update"]').click();
  await closed(p);
  const r=await pending;
  await p.locator('#burger').click();
  await r.fulfill({json:{version:'2.4.4'}});
  await p.locator('#qfMask.on').waitFor();
  await closed(p);
  assert.ok(await p.evaluate(()=>document.querySelector('#qfMask').contains(document.activeElement)));
  await p.locator('#dBtns button').click();
  assert.equal(await active(p),'burger');
});
