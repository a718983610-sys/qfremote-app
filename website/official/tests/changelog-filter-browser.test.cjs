'use strict';
const {test,after,before}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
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
test('a visitor searching for 3.0 can open the clearly labeled preview from zero results',async t=>{
  const p=await open(t,{width:320});
  await query(p).fill('Ｖ３．０．０');
  assert.deepEqual(await versions(p),[]);
  assert.equal(await query(p).evaluate(el=>el===document.activeElement),true);
  const preview=p.getByRole('link',{name:'查看 3.0 预告（未发布）',exact:true});
  assert.equal(await preview.count(),1,'missing preview route in zero-result state');
  assert.equal(await preview.isVisible(),true);
  assert.ok((await preview.boundingBox()).height>=44);
  if(process.env.EVIDENCE_DIR) await p.locator('#release-search').screenshot({path:process.env.EVIDENCE_DIR+'/preview-search-320.png'});
  await preview.press('Enter');
  await p.waitForURL('**/3.0/');
  assert.equal(await p.locator('main h1').isVisible(),true);
});
test('ordinary unmatched search offers help, and clearing or matching hides recovery links',async t=>{
  const p=await open(t,{width:195});
  const help=p.locator('#release-search').getByRole('link',{name:'到帮助中心查找'});
  const preview=p.locator('#release-search').getByRole('link',{name:/3.0 预告/});
  await query(p).fill('不存在的版本');
  assert.equal(await help.isVisible(),true);
  assert.equal(await preview.isVisible(),false);
  assert.ok((await help.boundingBox()).height>=44);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),195);
  await query(p).fill('1.0.5');
  assert.equal(await help.isVisible(),false);
  assert.deepEqual(await versions(p),['v1.0.5']);
  await query(p).fill('东西没有');
  await query(p).press('Escape');
  assert.equal(await help.isVisible(),false);
  await query(p).fill('东西没有');
  await help.press('Enter');
  await p.waitForURL('**/help/');
  assert.equal(await p.locator('main h1').isVisible(),true);
});
test('Enter moves to the first published match, including in an older section',async t=>{
  const p=await open(t,{width:320});
  const input=query(p);
  await input.fill('远程服务的连接配置');
  const start=await p.evaluate(()=>[location.href,history.length]);
  await input.press('Enter');
  assert.equal(await p.evaluate(()=>document.activeElement.textContent),'v2.4.4','回车未把焦点交给第一条已发布记录');
  assert.deepEqual(await p.evaluate(()=>[location.href,history.length]),start);
  await input.fill('Ｖ１．０．５');
  await input.press('Enter');
  assert.equal(await p.evaluate(()=>document.activeElement.textContent),'v1.0.5');
  assert.equal(await input.inputValue(),'Ｖ１．０．５');
});
test('Enter on no match focuses the right recovery without navigating',async t=>{
  const p=await open(t,{width:195});
  const input=query(p);
  const initial=p.url();
  await input.fill('不存在的版本');
  await input.press('Enter');
  assert.equal(await p.evaluate(()=>document.activeElement.textContent),'到帮助中心查找');
  assert.equal(p.url(),initial);
  await input.fill('3.0.0');
  await input.press('Enter');
  assert.equal(await p.evaluate(()=>document.activeElement.id),'release-preview-link');
  assert.equal(p.url(),initial);
  if(process.env.QF_CHANGELOG_SHOT) {
    await p.setViewportSize({width:320,height:740});
    await p.screenshot({path:process.env.QF_CHANGELOG_SHOT});
  }
});
test('Enter leaves an empty or composing version input alone',async t=>{
  const p=await open(t);
  const input=query(p);
  await input.press('Enter');
  assert.equal(await input.evaluate(e=>document.activeElement===e),true);
  await input.fill('v2.4.4');
  await input.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));
  await input.press('Enter');
  assert.equal(await input.evaluate(e=>document.activeElement===e),true);
  await input.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
  await input.press('Enter');
  assert.equal(await p.evaluate(()=>document.activeElement.textContent),'v2.4.4');
});
test('Escape from a focused old-version result returns to search and restores the prior folded list',async t=>{
  const p=await open(t,{width:320});
  const search=query(p), older=p.locator('#older-versions');
  assert.equal(await older.getAttribute('open'),null);
  await search.fill('v1.0.5');
  await search.press('Enter');
  assert.equal(await p.evaluate(()=>document.activeElement.textContent),'v1.0.5');
  await p.keyboard.press('Escape');
  assert.equal(await search.evaluate(e=>e===document.activeElement),true);
  assert.equal(await search.inputValue(),'');
  assert.equal(await older.getAttribute('open'),null);
  assert.match(await found(p).textContent(),/恢复全部/);
  if(process.env.QF_ESCAPE_SHOT)await p.locator('#release-search').screenshot({path:process.env.QF_ESCAPE_SHOT});
});
test('Escape from a recovery link resets search, but Escape elsewhere keeps the query',async t=>{
  const p=await open(t,{width:320});
  const input=query(p);
  await input.fill('3.0.0');
  await input.press('Enter');
  assert.equal(await p.evaluate(()=>document.activeElement.id),'release-preview-link');
  await p.keyboard.press('Escape');
  assert.equal(await input.evaluate(e=>e===document.activeElement),true);
  assert.equal(await input.inputValue(),'');
  await input.fill('v2.4.4');
  await p.getByRole('link',{name:'最新版本'}).focus();
  await p.keyboard.press('Escape');
  assert.equal(await input.inputValue(),'v2.4.4');
  assert.deepEqual(await versions(p),['v2.4.4']);
});
for (const width of [320,1280]) test('Escape returns to search from a matching release download link at '+width+'px',async t=>{
  const p=await open(t,{width});
  const input=query(p);
  await input.fill('2.4.4');
  await input.press('Enter');
  const links=p.locator('#v2-4-4').getByRole('link',{name:/正式下载区/});
  assert.equal(await links.count(),2);
  for(const [i,platform] of ['Windows','Android'].entries()){
    if(i){await input.fill('2.4.4');await input.press('Enter');}
    for(let step=0;step<=i;step++)await p.keyboard.press('Tab');
    assert.ok(await links.nth(i).evaluate(el=>el===document.activeElement),platform);
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(()=>document.activeElement.id),'release-query');
    assert.equal(await input.inputValue(),'');
    assert.match(await found(p).textContent(),/恢复全部已发布版本/);
    assert.equal(await p.locator('#older-versions').getAttribute('open'),null);
    assert.equal(new URL(p.url()).pathname,'/changelog/');
  }
});
test('modified Escape leaves search and its keyboard position unchanged',async t=>{
  const p=await open(t,{width:320});
  const input=query(p);
  await input.fill('v1.0.5');
  for(const key of ['altKey','ctrlKey','metaKey','shiftKey']){
    const accepted=await input.evaluate((el,key)=>el.dispatchEvent(new KeyboardEvent('keydown',{
      key:'Escape',[key]:true,bubbles:true,cancelable:true,
    })),key);
    assert.equal(accepted,true,key+' Escape should not be handled by search');
    assert.equal(await input.inputValue(),'v1.0.5');
    assert.deepEqual(await versions(p),['v1.0.5']);
    assert.equal(await input.evaluate(el=>el===document.activeElement),true);
  }
  await input.press('Escape');
  assert.equal(await input.inputValue(),'');
});
test('separate-tab and already-canceled anchor clicks preserve this changelog search',async t=>{
  const p=await open(t,{width:320,hash:'#v2-4-4'});
  const input=query(p), latest=p.getByRole('link',{name:'最新版本',exact:true});
  await input.fill('v1.0.5');
  await p.evaluate(()=>{
    // Canceled at the target by another component.
    document.querySelector('a[href="#v2-4-4"]').addEventListener('click',e=>{
      if(e.detail===17)e.preventDefault();
    });
    // Keep test-only modified actions in this tab, after real handlers have run.
    window.addEventListener('click',e=>{
      if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)e.preventDefault();
    });
  });
  for(const opts of [{ctrlKey:true},{metaKey:true},{shiftKey:true},{altKey:true},{detail:17}]){
    await latest.evaluate((el,opts)=>el.dispatchEvent(new MouseEvent('click',{
      ...opts,bubbles:true,cancelable:true,
    })),opts);
    assert.equal(await input.inputValue(),'v1.0.5',JSON.stringify(opts));
    assert.deepEqual(await versions(p),['v1.0.5']);
    assert.equal(new URL(p.url()).hash,'#v2-4-4');
  }
  await latest.press('Enter');
  assert.equal(await input.inputValue(),'');
  assert.equal(await p.locator('#v2-4-4').isVisible(),true);
});
for(const [route,term] of [['help','没有匹配的版本记录'],['3.0','3.0.0']]){
  test('Back from '+route+' keeps the changelog consistent with the restored search field',async t=>{
    const p=await open(t,{width:320});
    const search=query(p);
    await search.fill(term);
    await search.press('Enter');
    await p.keyboard.press('Enter');
    await p.waitForURL('**/'+route+'/');
    await p.goBack({waitUntil:'load'});
    await p.waitForURL('**/changelog/');
    assert.equal(await search.inputValue(),term);
    await found(p).getByText(/未找到已发布版本/).waitFor();
    assert.deepEqual(await versions(p),[]);
    assert.equal(await p.locator('#release-preview-link').isVisible(),route==='3.0');
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(route==='3.0'&&process.env.QF_CHANGELOG_BACK_SHOT)
      await p.locator('#release-search').screenshot({path:process.env.QF_CHANGELOG_BACK_SHOT});
    await search.fill('v1.0.5');
    assert.deepEqual(await versions(p),['v1.0.5']);
    assert.equal(await p.locator('#release-search-actions').isVisible(),false);
    await search.press('Escape');
    assert.equal(await p.locator('#older-versions').getAttribute('open'),null);
  });
}

for(const enabled of [true,false])test('four platform paths distinguish published records, preview and no-install Web; JS='+enabled,async t=>{
  const p=await open(t,{width:320,enabled});
  const prefix='https://site.invalid';
  for(const [id,name] of [['windows','Windows'],['android','Android']]){
    await p.goto(prefix+'/download/#'+id);
    await p.locator('#'+id).getByRole('link',{name:'查看 2.4.4 更新记录',exact:true}).press('Enter');
    await p.waitForURL(prefix+'/changelog/#v2-4-4');
    const record=p.locator('#v2-4-4');
    assert.equal(await record.isVisible(),true);
    assert.match(await record.innerText(),/历史发布记录，不代表设备、目录或远程会话当前已经恢复/);
    const back=record.getByRole('link',{name:'返回 '+name+' 正式下载区',exact:true});
    await back.press('Enter');
    await p.waitForURL(prefix+'/download/#'+id);
    assert.ok(await p.locator('#'+id).isVisible());
  }
  await p.goto(prefix+'/download/#apple');
  await p.locator('#apple').getByRole('link',{name:'查看 Apple 发布预告（未发布）'}).press('Enter');
  await p.waitForURL(prefix+'/changelog/#v3-0-0');
  const aside=p.locator('#v3-0-0');
  assert.match(await aside.innerText(),/尚未正式发布/);
  await aside.getByRole('link',{name:'查看 Apple 安装与续签说明'}).press('Enter');
  await p.waitForURL(prefix+'/download/#apple-install-guide');
  assert.equal(await p.locator('#apple a[href*=".ipa"]').count(),0);
  await p.goto(prefix+'/download/#web-access');
  await p.getByRole('link',{name:'网页打不开或没更新？'}).press('Enter');
  await p.waitForURL(prefix+'/download/#upgrade-web');
  assert.match(await p.locator('#upgrade-web').innerText(),/无需安装或卸载/);
  assert.equal(await p.locator('#upgrade-web a[href*="/dl/"]').count(),0);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});
