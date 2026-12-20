'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..'), official=path.resolve(__dirname,'../../../website/official');
const appOrigin='https://client-review.invalid', helpOrigin='https://qfremote.top';
const type={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.json':'application/json','.css':'text/css','.png':'image/png','.svg':'image/svg+xml'};
test('a failed directory offers contextual help without treating the account as empty',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const width of [390,1280])await t.test(width+'px',async()=>{
    const ctx=await browser.newContext({viewport:{width,height:820},reducedMotion:'reduce'});
    let status=503;
    const calls=[];
    await ctx.route('**/*',async route=>{
      const request=route.request(), u=new URL(request.url());
      if(u.origin===appOrigin){
        if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
        if(u.pathname==='/license/api/qfcore/directory'){
          calls.push(request.method());
          return route.fulfill({status,headers:{'cache-control':'no-store'},
            json:status===200?{ok:true,schema:'qfr.product-session.v1',devices:[],nextAfter:null}:{ok:false,code:status===401?'UNAUTHENTICATED':'UNAVAILABLE'}});
        }
        if(u.pathname.startsWith('/license/api/qfcore/')) {calls.push(u.pathname);return route.abort();}
        if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
      }
      const root=u.origin===appOrigin?path.resolve(web):u.origin===helpOrigin?official:null;
      if(!root||request.method()!=='GET')return route.abort();
      const file=path.resolve(root,'.'+u.pathname+(u.pathname.endsWith('/')?'index.html':''));
      if(!file.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(file),contentType:type[path.extname(file)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      const p=await ctx.newPage();p.setDefaultTimeout(2800);
      await p.addInitScript(()=>{
        let online=true;
        Object.defineProperty(navigator,'onLine',{get:()=>online,configurable:true});
        window.reviewNetwork=value=>{
          online=value;
          window.dispatchEvent(new Event(value?'online':'offline'));
        };
      });
      await p.goto(appOrigin+'/#devices');
      const panel=p.locator('#qfProductDirectory'), empty=panel.locator('#qfProductEnrollmentHelp');
      const help=panel.getByRole('link',{name:'设备目录求助说明',exact:true});
      const refresh=panel.locator('#qfProductRefresh');
      await panel.getByText(/暂时无法核对设备目录/).waitFor();
      assert.equal(await empty.count(),0);
      assert.equal(await help.isVisible(),true,'directory service failure needs an in-panel help link');
      assert.equal(ctx.pages().length,1);
      await refresh.focus();
      await p.keyboard.press('Tab');
      assert.equal(await help.evaluate(el=>el===document.activeElement),true);
      await p.evaluate(()=>window.reviewNetwork(false));
      assert.equal(await help.isVisible(),false);
      assert.equal(await refresh.isDisabled(),true);
      assert.equal(await p.evaluate(()=>document.activeElement.id),'qfProductStatus');
      const acct=p.locator('#acctChip');
      if(width===1280)await acct.focus();
      await p.evaluate(()=>window.reviewNetwork(true));
      await panel.getByText(/网络已恢复，但自动核对未完成/).waitFor();
      const target=width===1280?acct:refresh;
      assert.equal(await target.evaluate(el=>el===document.activeElement),true,
        'recover keyboard focus from hidden help without stealing focus from the account menu');
      if(width===1280)await refresh.focus();
      await p.keyboard.press('Tab');
      assert.equal(await help.evaluate(el=>el===document.activeElement),true);
      const [popup]=await Promise.all([ctx.waitForEvent('page'),p.keyboard.press('Enter')]);
      await popup.waitForURL(helpOrigin+'/help/#directory-recovery',{waitUntil:'domcontentloaded'});
      const destination=popup.locator('#directory-recovery');
      assert.equal(await destination.count(),1);
      assert.match(await destination.innerText(),/目录未核对.*目录已核对但没有设备.*设备有列出/s);
      assert.equal(await destination.getByRole('link',{name:'查看求助与反馈说明'}).getAttribute('href'),'#contact');
      assert.equal(await destination.locator('form').count(),0);
      await popup.close();
      status=200;
      await refresh.press('Enter');
      await empty.getByRole('heading',{name:'准备接入第一台设备'}).waitFor();
      assert.equal(await help.isVisible(),false,'verified empty gets setup instructions, not outage help');
      status=401;
      await refresh.press('Enter');
      await panel.getByRole('button',{name:'重新检查登录'}).waitFor();
      assert.equal(await help.isVisible(),false,'expired login gets its own recovery');
      assert.equal(await empty.count(),0);
      assert.deepEqual(calls,['POST','POST','POST','POST']);
    }finally{await ctx.close();}
  });
});
