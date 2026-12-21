'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.resolve(process.env.QF_SITE_ROOT || path.join(__dirname, '..'));
const origin = 'https://qfr-static.test';
const active = page => page.evaluate(() => document.activeElement.id || document.activeElement.getAttribute('href') || document.activeElement.tagName);

test('keyboard focus follows the responsive public navigation', async t => {
  const browser = await chromium.launch({executablePath: process.env.QF_CHROMIUM || undefined, args:['--no-sandbox']});
  t.after(() => browser.close());
  async function pageFor(route, width, {scripts=true, blocked=false, largeSkip=false}={}) {
    const page = await browser.newPage({viewport:{width,height:680},javaScriptEnabled:scripts});
    await page.route('**/*', async request => {
      const u = new URL(request.request().url());
      if (u.origin !== origin || (blocked && u.pathname==='/assets/site.js')) return request.abort();
      const relative = u.pathname.endsWith('/') ? u.pathname+'index.html' : u.pathname;
      const filename = path.resolve(root, '.'+relative);
      if (!filename.startsWith(root+path.sep)) return request.abort();
      try {
        const contentType = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png'}[path.extname(filename)] || 'application/octet-stream';
        const body=await fs.readFile(filename);
        await request.fulfill({body:largeSkip&&u.pathname==='/assets/site.css'?Buffer.concat([body,Buffer.from('.skip{font-size:70px}')]):body,contentType});
      } catch { await request.fulfill({status:404,body:''}); }
    });
    await page.goto(origin+route);
    return page;
  }
  for (const route of ['/','/features/','/pricing/','/download/','/changelog/','/help/','/3.0/']) {
    await t.test(route+' preserves reachable focus while narrowing', async () => {
      const p = await pageFor(route,1280);
      try {
        await p.keyboard.press('Tab'); // Skip link
        await p.keyboard.press('Tab'); // Brand
        await p.keyboard.press('Tab'); // Desktop Home
        assert.equal(await p.evaluate(() => document.activeElement.matches('.nav a')),true);
        await p.setViewportSize({width:320,height:680});
        await p.waitForFunction(() => matchMedia('(max-width:920px)').matches);
        const compact = route==='/3.0/';
        const expected = compact ? '/download/' : 'menu-toggle';
        await p.waitForFunction(target => {
          const el = document.activeElement;
          return (el.id || el.getAttribute('href')) === target;
        }, expected, {timeout:1100}).catch(() => {});
        assert.equal(await active(p),expected);
        if (compact) {
          assert.equal(await p.evaluate(() => document.activeElement.matches('#mobile-basic-nav a')),true);
          await p.keyboard.press('Tab');
          assert.equal(await active(p),'/help/');
        } else {
          assert.equal(await p.locator('#menu-toggle').getAttribute('aria-expanded'),'false');
          await p.keyboard.press('Enter');
          assert.equal(await p.locator('#menu-toggle').getAttribute('aria-expanded'),'true');
          await p.keyboard.press('Tab');
          assert.equal(await p.evaluate(() => document.activeElement.matches('#mobile-menu a')),true);
        }
        if (route==='/help/' && process.env.QF_NAV_SCREENSHOT) await p.screenshot({path:process.env.QF_NAV_SCREENSHOT});
        assert.equal(new URL(p.url()).pathname,route);
      } finally { await p.close(); }
    });
  }
  await t.test('skip link stays offscreen until focused at enlarged text size',async()=>{
    const p=await pageFor('/help/',195,{scripts:false,largeSkip:true});
    try{
      const skip=p.getByRole('link',{name:'跳至主要内容',exact:true});
      assert.ok(await skip.evaluate(el=>el.getBoundingClientRect().bottom<=0),'unfocused link overlaps visible navigation');
      await p.keyboard.press('Tab');
      const measured=await skip.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return {focus:document.activeElement===el,top:r.top,left:r.left,right:r.right,width:innerWidth,active:document.activeElement.outerHTML.slice(0,130)};
      });
      assert.ok(measured.focus&&measured.top>=0&&measured.left>=0&&measured.right<=measured.width,JSON.stringify(measured));
      await p.keyboard.press('Enter');
      await p.waitForURL('**/help/#main-title');
      assert.equal(await active(p),'main-title');
    }finally{await p.close();}
  });
  for(const width of [320,1280])for(const scripts of [true,false])await t.test('skip to main keeps the same URL, focus and Back behavior at '+width+'px JS='+scripts,async()=>{
    const p=await pageFor('/download/#android',width,{scripts});
    try{
      await p.emulateMedia({reducedMotion:'reduce'});
      async function visiblyBelowHeader(selector){
        for(let i=0;i<100;i++){
          if(await p.locator(selector).evaluate(el=>{
            const item=el.getBoundingClientRect(),head=document.querySelector('.site-head').getBoundingClientRect();
            return item.top>=Math.max(0,head.bottom)-1&&item.bottom<=innerHeight;
          }))return true;
          await new Promise(resolve=>setTimeout(resolve,25));
        }
        return false;
      }
      assert.equal(await visiblyBelowHeader('#android h2'),true,'initial Android heading remains out of view');
      const skip=p.getByRole('link',{name:'跳至主要内容',exact:true});
      await skip.focus();
      assert.equal(await skip.evaluate(el=>el===document.activeElement),true);
      await p.keyboard.press('Enter');
      await p.waitForURL('**/download/#main-title',{timeout:3000});
      assert.equal(await active(p),'main-title');
      assert.equal(await visiblyBelowHeader('main h1'),true,'main heading remains out of view: '+await p.evaluate(()=>JSON.stringify({top:document.querySelector('main h1').getBoundingClientRect().top,y:scrollY})));
      if(width===320&&scripts&&process.env.QF_SKIP_SHOT)
        await p.screenshot({path:process.env.QF_SKIP_SHOT});
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.closest('main')?.id),'main');
      await p.goBack({waitUntil:'load'});
      assert.equal(new URL(p.url()).hash,'#android');
      assert.equal(await visiblyBelowHeader('#android h2'),true,'Back did not restore the Android heading');
    }finally{await p.close();}
  });
  for(const variant of [{scripts:false,blocked:false},{scripts:true,blocked:true}]) await t.test('mobile fallback reaches features and pricing without the menu script '+JSON.stringify(variant),async()=>{
    const p=await pageFor('/help/',195,variant);
    try{
      const quick=p.getByRole('navigation',{name:'快捷导航'});
      assert.deepEqual(await quick.getByRole('link').allTextContents(),['下载','帮助','功能','价格']);
      assert.equal(await p.locator('#menu-toggle').isVisible(),false);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),195);
      for(const action of await quick.getByRole('link').all())assert.ok((await action.boundingBox()).height>=44);
      if(variant.blocked&&process.env.QF_FALLBACK_SHOT)await p.locator('.site-head').screenshot({path:process.env.QF_FALLBACK_SHOT});
      await quick.getByRole('link',{name:'功能',exact:true}).press('Enter');
      await p.waitForURL('**/features/');
      assert.equal(await quick.getByRole('link',{name:'功能',exact:true}).getAttribute('aria-current'),'page');
      await quick.getByRole('link',{name:'价格',exact:true}).press('Enter');
      await p.waitForURL('**/pricing/');
      assert.equal(await quick.getByRole('link',{name:'价格',exact:true}).getAttribute('aria-current'),'page');
    }finally{await p.close();}
  });
  await t.test('short landscape menu scroll does not move the underlying help article',async()=>{
    const p=await pageFor('/help/',568);
    try {
      await p.setViewportSize({width:568,height:240});
      await p.emulateMedia({reducedMotion:'reduce'});
      await p.evaluate(()=>window.scrollTo({top:300,behavior:'instant'}));
      await p.locator('#menu-toggle').press('Enter');
      const menu=p.locator('#mobile-menu');
      const last=menu.getByRole('link',{name:'登录控制台'});
      await last.focus();
      assert.equal(await last.evaluate(e=>document.activeElement===e),true);
      await menu.evaluate(e=>{e.scrollTop=e.scrollHeight;});
      const bounds=await menu.boundingBox();
      assert.ok(bounds && bounds.y+bounds.height<=241);
      assert.ok(await last.evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
      const before=await p.evaluate(()=>window.scrollY);
      assert.ok(before>0);
      await p.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
      await p.mouse.wheel(0,250);
      await p.waitForTimeout(150);
      assert.equal(await p.evaluate(()=>window.scrollY),before,'滚到菜单底部时不应带动背后的文章');
      if(process.env.QF_LANDSCAPE_MENU_SHOT)await p.screenshot({path:process.env.QF_LANDSCAPE_MENU_SHOT});
      await p.keyboard.press('Escape');
      assert.equal(await active(p),'menu-toggle');
      assert.equal(await p.locator('#menu-toggle').getAttribute('aria-expanded'),'false');
      await p.mouse.wheel(0,250);
      await p.waitForFunction(start=>window.scrollY>start,before);
    } finally { await p.close(); }
  });
  await t.test('reopening a scrolled short-screen menu shows its first destination again',async()=>{
    const p=await pageFor('/help/',568);
    try {
      await p.setViewportSize({width:568,height:240});
      await p.emulateMedia({reducedMotion:'reduce'});
      const toggle=p.locator('#menu-toggle'), menu=p.locator('#mobile-menu');
      const first=menu.getByRole('link',{name:'首页',exact:true});
      const last=menu.getByRole('link',{name:'登录控制台'});
      await toggle.press('Enter');
      for(let i=0;i<7;i++)await p.keyboard.press('Tab');
      assert.equal(await last.evaluate(el=>el===document.activeElement),true);
      assert.ok(await menu.evaluate(el=>el.scrollTop>0));
      await p.keyboard.press('Escape');
      assert.equal(await active(p),'menu-toggle');
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-expanded'),'true');
      assert.equal(await menu.evaluate(el=>el.scrollTop),0);
      assert.equal(await first.evaluate(el=>{
        const item=el.getBoundingClientRect(), window=el.parentElement.getBoundingClientRect();
        return item.top>=window.top&&item.bottom<=window.bottom;
      }),true);
      if(process.env.QF_REOPEN_SHOT)await p.screenshot({path:process.env.QF_REOPEN_SHOT});
      await toggle.focus();
      await p.keyboard.press('Tab');
      assert.equal(await first.evaluate(el=>el===document.activeElement),true);
      await p.keyboard.press('Escape');
      assert.equal(await active(p),'menu-toggle');
    }finally{await p.close();}
  });
  for (const [route,href,desktopSelector] of [
    ['/help/','/download/','.site-head .nav a[href="/download/"]'],
    ['/help/','https://app.qfremote.top','.site-head a.nav-cta'],
    ['/3.0/','/download/','main#main'],
  ]) await t.test(route+' widening preserves reachable focus from '+href,async()=>{
    const p=await pageFor(route,320);
    try {
      if(route!=='/3.0/')await p.locator('#menu-toggle').press('Enter');
      const selector=route==='/3.0/'?'#mobile-basic-nav':'#mobile-menu';
      const compact=p.locator(selector+' a[href="'+href+'"]');
      await compact.focus();
      assert.equal(await compact.evaluate(el=>el===document.activeElement),true);
      await p.setViewportSize({width:1280,height:680});
      await p.waitForFunction(()=>!matchMedia('(max-width:920px)').matches);
      const desktop=p.locator(desktopSelector);
      await p.waitForFunction(sel=>document.activeElement.matches(sel),desktopSelector,{timeout:800}).catch(()=>{});
      assert.equal(await desktop.evaluate(el=>el===document.activeElement),true);
      if(href.startsWith('https:')&&process.env.QF_FOCUS_SHOT)await p.screenshot({path:process.env.QF_FOCUS_SHOT});
      assert.equal(new URL(p.url()).pathname,route);
      await p.keyboard.press('Tab');
      assert.notEqual(await active(p),'BODY');
    }finally{await p.close();}
  });
  await t.test('opening a destination separately does not dismiss the current narrow menu',async()=>{
    const p=await pageFor('/help/',320);
    try{
      const toggle=p.locator('#menu-toggle'), menu=p.locator('#mobile-menu');
      const link=menu.getByRole('link',{name:'下载',exact:true});
      await toggle.press('Enter');
      await link.focus();
      // Observe the app's click handler, but keep all navigation in the fixture.
      await p.evaluate(()=>window.addEventListener('click',event=>{
        if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)event.preventDefault();
      }));
      for(const mod of ['ctrlKey','metaKey','shiftKey','altKey']){
        await link.evaluate((a,mod)=>a.dispatchEvent(new MouseEvent('click',{
          [mod]:true,bubbles:true,cancelable:true,
        })),mod);
        assert.equal(await toggle.getAttribute('aria-expanded'),'true',mod);
        assert.equal(await link.evaluate(a=>a===document.activeElement),true,mod);
      }
      await link.press('Enter');
      await p.waitForURL('**/download/');
      assert.equal(await p.locator('#menu-toggle').getAttribute('aria-expanded'),'false');
    }finally{await p.close();}
  });
  await t.test('menu Escape respects reserved or already handled shortcuts but closes normally',async()=>{
    const p=await pageFor('/help/',320);
    try{
      const toggle=p.locator('#menu-toggle'), menu=p.locator('#mobile-menu');
      const first=menu.getByRole('link',{name:'首页',exact:true});
      await toggle.press('Enter');
      await first.focus();
      for(const mode of ['ctrlKey','altKey','isComposing','alreadyHandled']){
        await first.evaluate((a,mode)=>{
          const event=new KeyboardEvent('keydown',{key:'Escape',[mode]:true,bubbles:true,cancelable:true});
          if(mode==='alreadyHandled')event.preventDefault();
          a.dispatchEvent(event);
        },mode);
        assert.equal(await toggle.getAttribute('aria-expanded'),'true',mode);
        assert.equal(await first.evaluate(a=>a===document.activeElement),true,mode);
      }
      await p.keyboard.press('Escape');
      assert.equal(await toggle.getAttribute('aria-expanded'),'false');
      assert.equal(await active(p),'menu-toggle');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>Boolean(document.activeElement.closest('main'))),true);
    }finally{await p.close();}
  });
  await t.test('narrowing does not steal focus from a FAQ input', async () => {
    const p = await pageFor('/help/',1280);
    try {
      const input = p.locator('#faq-search');
      await input.fill('安装');
      await p.setViewportSize({width:320,height:680});
      await p.waitForFunction(() => matchMedia('(max-width:920px)').matches);
      assert.equal(await active(p),'faq-search');
      assert.equal(await input.inputValue(),'安装');
      assert.equal(await p.locator('#menu-toggle').getAttribute('aria-expanded'),'false');
    } finally { await p.close(); }
  });
});
