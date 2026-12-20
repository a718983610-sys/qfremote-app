'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://ordinary-workbench-skip.invalid';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.json':'application/json'};

test('workbench keyboard users can skip navigation without changing their route',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [width,signedIn] of [[320,true],[1280,true],[320,false]])await t.test(width+'px '+(signedIn?'ordinary account':'visitor'),async()=>{
    const p=await browser.newPage({viewport:{width,height:width===320?450:680},colorScheme:width===320?'dark':'light',reducedMotion:'reduce'});
    const external=[],writes=[],errors=[];
    p.on('pageerror',error=>errors.push(error.message));
    p.setDefaultTimeout(2500);
    t.after(()=>p.close());
    await p.route('**/*',async r=>{
      const req=r.request(),u=new URL(req.url());
      if(u.origin!==origin){external.push(u.href);return r.abort();}
      if(req.method()!=='GET'){writes.push(u.pathname);return r.abort();}
      if(u.pathname==='/license/api/me')return signedIn
        ?r.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}})
        :r.fulfill({status:401,json:{ok:false,code:'SIGN_IN_REQUIRED'}});
      if(u.pathname==='/home/api/stats')return r.fulfill({json:{ok:true,displayName:'普通用户',devices:[]}});
      if(u.pathname==='/health')return r.fulfill({json:{ok:true}});
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep)||!mime[path.extname(f)])return r.fulfill({status:404});
      try{return await r.fulfill({body:await fs.readFile(f),contentType:mime[path.extname(f)]});}
      catch{return r.fulfill({status:404});}
    });
    const skip=p.getByRole('button',{name:'跳至当前页主要内容',exact:true});
    if(!signedIn){
      await p.goto(origin+'/index.html');
      await p.locator('#loginForm').waitFor();
      assert.equal(await skip.count(),0,'visitor must not get a hidden workbench control');
    }else{
      await p.goto(origin+'/index.html#feedback');
      await p.locator('#qfFeedbackStatus').waitFor();
      await p.locator('#bootFail').waitFor({state:'hidden'});
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'workbench-skip','skip must be the first Tab stop');
      // Wait for the focus-reveal layout and hit-test to settle after Tab.
      await p.waitForFunction(()=>{
        const el=document.getElementById('workbench-skip');
        const r=el.getBoundingClientRect();
        return el===document.activeElement&&r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.height>=44&&
          el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      });
      if(width===320){
        if(process.env.QFR_SKIP_SHOT)await p.screenshot({path:process.env.QFR_SKIP_SHOT});
        await p.evaluate(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
        assert.ok(await p.evaluate(()=>window.scrollY>80),'need a scrolled mobile viewport');
        assert.ok(await skip.evaluate(el=>el===document.activeElement),'fixed skip stays focused after page scroll');
      }
      const initial=p.url(), length=await p.evaluate(()=>history.length);
      await p.keyboard.press('Enter');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'view');
      assert.equal(p.url(),initial);
      assert.equal(await p.evaluate(()=>history.length),length);
      assert.ok(await p.locator('#view h1').evaluate(el=>el.getBoundingClientRect().top>=document.querySelector('#shellRoot .top').getBoundingClientRect().bottom));
      await p.keyboard.press('Tab');
      const field=p.getByRole('textbox',{name:'当前网页构建标识',exact:true});
      assert.ok(await field.evaluate(el=>el===document.activeElement),'Tab must continue in the main content');
      const returnLink=p.getByRole('link',{name:'返回「我的」',exact:true});
      await returnLink.press('Enter');
      await p.waitForURL(/#profile$/);
      await p.locator('#pfSec [data-action=feedback]').waitFor();
      if(width===320){
        const burger=p.locator('#burgerBtn');
        await burger.press('Enter');
        await p.waitForFunction(()=>{
          const burger=document.getElementById('burgerBtn'), skip=document.getElementById('workbench-skip');
          return burger.getAttribute('aria-expanded')==='true'&&!!skip.closest('[inert]');
        });
        await p.keyboard.press('Escape');
        assert.ok(await burger.evaluate(el=>el===document.activeElement));
      }
      await p.goBack();
      await p.waitForURL(/#feedback$/);
      assert.ok(await field.isVisible());
    }
    assert.deepEqual(external,[]);
    assert.deepEqual(writes,[]);
    assert.deepEqual(errors,[]);
  });
});
