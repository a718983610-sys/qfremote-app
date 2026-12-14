'use strict';
const {test,after,before}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../../../server/webapp/tests')]}));
const root=path.resolve(__dirname,'..');
let browser;
before(async()=>{browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined});});
after(async()=>{if(browser) await browser.close();});
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.png':'image/png','.ico':'image/x-icon'};
async function open(t,{width=390,enabled=true,hash=''}={}){
  const page=await browser.newPage({viewport:{width,height:740},javaScriptEnabled:enabled,serviceWorkers:'block',reducedMotion:'reduce'});
  page.setDefaultTimeout(1600);
  const errors=[];
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const r=route.request(),u=new URL(r.url());
    if(u.origin!=='https://site.invalid'||r.method()!=='GET') {errors.push('unexpected '+r.url());return route.abort();}
    const pathname=u.pathname.endsWith('/')?u.pathname+'index.html':u.pathname;
    const file=path.resolve(root,'.'+pathname);
    if(!file.startsWith(root+path.sep)||!fs.existsSync(file)) return route.fulfill({status:404});
    return route.fulfill({path:file,contentType:types[path.extname(file)]});
  });
  await page.goto('https://site.invalid/changelog/'+hash);
  return page;
}
const query=p=>p.getByRole('searchbox',{name:'查找已发布版本'});
const found=p=>p.locator('#release-search-status');
const versions=p=>p.locator('.log-entry:visible h2').allTextContents();
test('normalizes exact old version and excludes 3.0 preview and strict near matches',async t=>{
  const p=await open(t);
  await query(p).fill('Ｖ１．０．５');
  assert.deepEqual(await versions(p),['v1.0.5']);
  assert.match(await found(p).textContent(),/1 条已发布/);
  await query(p).fill('3.0.0');
  assert.deepEqual(await versions(p),[]);
  assert.match(await found(p).textContent(),/未找到已发布版本/);
  assert.equal(await p.locator('#v3-0-0').isVisible(),true);
  assert.match(await p.locator('#v3-0-0').textContent(),/尚未正式发布/);
});
test('matches content and clear button restores the previous disclosure and keyboard focus',async t=>{
  const p=await open(t);
  const older=p.locator('#older-versions');
  assert.equal(await older.getAttribute('open'),null);
  await query(p).fill('远程服务的连接配置');
  assert.deepEqual(await versions(p),['v2.4.4','v2.4.3']);
  assert.equal(await older.isVisible(),false);
  const clear=p.getByRole('button',{name:'清除'});
  await clear.focus();
  await p.keyboard.press('Enter');
  assert.equal(await p.evaluate(()=>document.activeElement.id),'release-query');
  assert.equal(await older.getAttribute('open'),null);
  await older.locator('summary').click();
  await query(p).fill('没有这个记录');
  await p.keyboard.press('Escape');
  assert.notEqual(await older.getAttribute('open'),null);
  assert.equal(await query(p).inputValue(),'');
});
test('fragment jumps reveal filtered records and work again on the same hash',async t=>{
  const p=await open(t,{hash:'#v1-0-3'});
  assert.equal(await p.locator('#v1-0-3').isVisible(),true);
  await query(p).fill('v2.4.4');
  await p.evaluate(()=>{location.hash='#v1-0-4';});
  await p.waitForFunction(()=>document.getElementById('release-query').value==='');
  assert.equal(await p.locator('#v1-0-4').isVisible(),true);
  await query(p).fill('v1.0.4');
  await p.getByRole('link',{name:'最新版本'}).click();
  assert.equal(await query(p).inputValue(),'');
  assert.equal(await p.locator('#v2-4-4').isVisible(),true);
  await query(p).fill('v1.0.4');
  await p.getByRole('link',{name:'最新版本'}).click();
  assert.equal(await query(p).inputValue(),'');
});
test('320px mobile under dark theme: controls have room and native disclosure works without script',async t=>{
  const p=await open(t,{width:320});
  await p.emulateMedia({colorScheme:'dark'});
  await query(p).fill('2.4.4');
  const rects=await p.locator('#release-search').evaluate(el=>[...el.querySelectorAll('input,button')].map(n=>{
    const r=n.getBoundingClientRect();
    return [r.left,r.right,r.width,r.height];
  }));
  assert.ok(rects.every(([l,r,w,h])=>l>=0&&r<=320&&w>=44&&h>=44));
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);
  const plain=await open(t,{width:320,enabled:false});
  assert.equal(await plain.getByRole('searchbox').count(),0);
  await plain.locator('#older-versions summary').click();
  assert.equal(await plain.locator('#v1-0-0').isVisible(),true);
});
test('IME keeps the list stable during composition; malformed anchors are ignored',async t=>{
  const p=await open(t,{hash:'#%E0%A4%A'});
  const input=query(p);
  const before=await versions(p);
  await input.evaluate(el=>{
    el.value='版本不可能匹配';
    el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
  });
  assert.deepEqual(await versions(p),before);
  await input.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
  assert.deepEqual(await versions(p),[]);
  await input.press('Escape');
  assert.deepEqual(await versions(p),before);
});
