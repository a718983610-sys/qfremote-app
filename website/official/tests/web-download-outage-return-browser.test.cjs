'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'), origin='https://qfr-install-return.invalid';
const types={'.html':'text/html','.css':'text/css','.js':'application/javascript','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};

test('web users can distinguish a stale page from unavailable sign-in and return',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [width,javaScriptEnabled] of [[320,false],[320,true],[1280,true]])await t.test(width+' JS='+javaScriptEnabled,async()=>{
    const p=await browser.newPage({viewport:{width,height:720},javaScriptEnabled,reducedMotion:'reduce',colorScheme:width===320?'dark':'light'});
    const unexpected=[];
    await p.route('**/*',async r=>{
      const req=r.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET'){unexpected.push(u.href);return r.abort();}
      const f=path.resolve(root,'.'+(u.pathname.endsWith('/')?u.pathname+'index.html':u.pathname));
      if(!f.startsWith(root+path.sep)||!types[path.extname(f)])return r.abort();
      try{return await r.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return r.fulfill({status:404,body:''});}
    });
    const entry=origin+'/download/';
    const focus=async id=>{
      await p.waitForURL(u=>u.hash==='#'+id);
      await p.waitForFunction(id=>document.activeElement.id===id,id,{timeout:1800});
    };
    try {
      await p.goto(entry+'#web-access');
      await p.locator('#web-access').getByRole('link',{name:'网页打不开或没更新？',exact:true}).press('Enter');
      await focus('upgrade-web');
      const card=p.locator('#upgrade-web');
      const link=card.getByRole('link',{name:'查看网页打不开或登录服务不可用的排查',exact:true});
      assert.equal(await link.count(),1,'stale-page help alone does not answer an outage');
      assert.match(await card.innerText(),/网页打不开或提示登录服务不可用.*不用重新注册/s);
      await link.press('Enter');
      await p.waitForURL(origin+'/help/#login-service-unavailable');
      await focus('login-service-unavailable');
      const help=p.locator('#account-recovery');
      assert.match(await help.innerText(),/服务不可用不等于密码错误/);
      assert.equal(await help.locator('form,input').count(),0);
      const back=help.getByRole('link',{name:'返回网页版更新与排查',exact:true});
      assert.equal(await back.count(),1);
      await back.press('Enter');
      await p.waitForURL(origin+'/download/#upgrade-web-outage');
      await focus('upgrade-web-outage');
      assert.ok(await link.evaluate(el=>el===document.activeElement));
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      const localData=card.getByRole('link',{name:'查看清理网页数据前的须知',exact:true});
      await localData.press('Enter');
      await focus('before-uninstall-web');
      const data=p.locator('#before-uninstall-web');
      assert.match(await data.innerText(),/先保存输入、结束会话，再刷新/);
      assert.match(await data.innerText(),/可能需要重新登录.*不会注销账号.*不撤销.*设备授权/);
      await data.getByRole('link',{name:'返回网页版排查',exact:true}).press('Enter');
      await focus('upgrade-web');
      assert.deepEqual(unexpected,[]);
    } finally { await p.close(); }
  });
});
