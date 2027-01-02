'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium}=require('playwright');
const web=process.env.QFR_WEB_ROOT||path.join(__dirname,'..'), official=path.resolve(__dirname,'../../../website/official');
const appOrigin='https://client-review.invalid', helpOrigin='https://qfremote.top';
const type={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.json':'application/json','.css':'text/css','.png':'image/png','.svg':'image/svg+xml'};
test('verified empty directory reaches real local official help without offering enrollment',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const width of [390,1280])await t.test(width+'px',async()=>{
    const ctx=await browser.newContext({viewport:{width,height:820},reducedMotion:'reduce'});
    let available=true;
    const calls=[];
    await ctx.route('**/*',async route=>{
      const request=route.request(), u=new URL(request.url());
      if(u.origin===appOrigin){
        if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
        if(request.method()==='GET'&&u.pathname==='/api/lea/v1/keys')return route.fulfill({json:{ok:true,keys:[]}});
        if(request.method()==='GET'&&u.pathname==='/api/lea/v1/permissions')return route.fulfill({json:{ok:true,generation:0,settings:{master:true,items:{screen:true,input:true,clipboard:true,files:true,audio:true,system:true}}}});
        if(u.pathname==='/license/api/qfcore/directory'){
          calls.push(request.method());
          return route.fulfill({status:available?200:503,headers:{'cache-control':'no-store'},
            json:available?{ok:true,schema:'qfr.product-session.v1',devices:[],nextAfter:null}:{ok:false,code:'UNAVAILABLE'}});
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
      await p.goto(appOrigin+'/#devices');
      const panel=p.locator('#qfProductDirectory'), empty=panel.locator('#qfProductEnrollmentHelp');
      await empty.getByRole('heading',{name:'准备接入第一台设备'}).waitFor();
      const directory=p.getByRole('region',{name:'我的设备',exact:true});
      assert.equal(await directory.count(),1);
      assert.equal(await panel.getByRole('list',{name:'已核对的设备'}).count(),0);
      const recheck=empty.locator('#qfProductExistingDeviceHelp');
      const refresh=panel.getByRole('button',{name:'重新核对我的设备',exact:true});
      assert.equal(await recheck.count(),1,'verified empty view needs a separate path for an already enrolled computer');
      assert.match(await recheck.innerText(),/已在电脑端登记.*同一账号.*重新核对我的设备.*不会绑定.*不会开启/s);
      assert.equal(await refresh.getAttribute('aria-describedby'),'qfProductExistingDeviceHelp');
      assert.equal(await recheck.evaluate(el=>el.nextElementSibling?.tagName),'H2');
      assert.equal(await recheck.locator('a,button,form,input').count(),0);
      assert.equal(await empty.getByRole('listitem').count(),3,'the setup steps retain their own list');
      assert.match(await empty.innerText(),/自助登记暂未开放/);
      assert.match(await empty.innerText(),/开放后的计划.*不需要站长审批/s);
      assert.match(await empty.innerText(),/用户自行选择.*授权|用户自行选择.*权限/);
      assert.equal(await empty.locator('form').count(),0);
      const link=empty.getByRole('link',{name:'查看官方接入指南'});
      const [popup]=await Promise.all([ctx.waitForEvent('page'),link.press('Enter')]);
      await popup.waitForURL(helpOrigin+'/help/#qfcore-guide',{waitUntil:'domcontentloaded'});
      assert.equal(new URL(popup.url()).hash,'#qfcore-guide');
      const guide=popup.locator('#qfcore-guide');
      assert.equal(await guide.count(),1,'web-client help destination is a missing fragment');
      assert.equal(await guide.getByRole('heading',{name:'首台设备接入与权限'}).isVisible(),true);
      assert.match(await guide.innerText(),/自助登记暂未开放/);
      assert.match(await guide.innerText(),/不会绑定/);
      assert.match(await guide.innerText(),/AI 桥接尚未开放/);
      assert.match(await guide.innerText(),/正常登记无需站长审批/);
      assert.match(await guide.innerText(),/权限由设备拥有者自行选择/);
      const existing=guide.locator('#qfcore-guide-existing-device');
      assert.equal(await existing.count(),1,'official help must spell out each non-Android recheck button');
      assert.match(await existing.innerText(),/已在电脑端登记.*同一账号.*网页.*重新核对我的设备.*Windows.*iPhone.*iPad.*重新核对设备/s);
      assert.match(await existing.innerText(),/不会登记.*不会开启/);
      assert.equal(await existing.locator('a,button,form,input').count(),0);
      const android=guide.locator('#qfcore-guide-android-reauth');
      assert.equal(await android.count(),1,'official first-device help must distinguish Android preview recheck');
      assert.match(await android.innerText(),/已在电脑端登记.*Android 预览.*退出并返回登录.*重新登录以查看设备/s);
      assert.match(await android.innerText(),/只是查看说明，不必退出/);
      assert.equal(await android.locator('a,button,form,input').count(),0);

      const outcomes=guide.locator('#qfcore-guide-recheck-outcomes');
      assert.equal(await outcomes.count(),1,'the next step depends on whether the directory was checked');
      const items=outcomes.locator('dd');
      assert.equal(await items.count(),4);
      assert.match(await items.nth(0).innerText(),/核对成功.*仍为空.*电脑端.*不要重复登记/s);
      assert.match(await items.nth(1).innerText(),/先核对当前账号和原账号.*不要重复绑定.*不代表原账号已撤销授权/s);
      assert.match(await items.nth(2).innerText(),/未核对.*不等于.*没有设备.*设备目录排查/s);
      assert.match(await items.nth(3).innerText(),/相似.*设备编号.*不要只凭名称/);
      assert.equal(await outcomes.locator('form,button,input,a[href^="http"]').count(),0);
      assert.equal(await guide.locator('form,button').count(),0);
      assert.ok(await popup.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if(width===390&&process.env.QF_FIRST_GUIDE_SHOT)await guide.screenshot({path:process.env.QF_FIRST_GUIDE_SHOT});
      await popup.close();
      assert.equal(new URL(p.url()).hash,'#devices');
      assert.equal(await p.getByRole('link',{name:'查看求助与反馈说明',exact:true}).getAttribute('href'),helpOrigin+'/help/#contact');
      available=false;
      await panel.locator('#qfProductRefresh').press('Enter');
      await panel.getByText(/暂时无法核对设备目录/).waitFor();
      assert.equal((await panel.locator('#qfProductRefresh').getAttribute('aria-describedby')||'').includes('qfProductExistingDeviceHelp'),false);
      assert.equal(await empty.count(),0,'failed lookup is not a verified empty directory');
      assert.equal(await directory.count(),1,'the directory landmark must not be renamed by a failure');
      assert.deepEqual(calls,['POST','POST']);
      await p.goto(appOrigin+'/#apikeys');
      await p.getByRole('heading',{name:'API 密钥',exact:true}).waitFor();
      assert.equal(await p.locator('#ak-perms').isVisible(),true);
      assert.equal(await p.locator('#ak-gen').isEnabled(),true);
      assert.equal(await p.locator('#ak-pw').count(),0);
    }finally{await ctx.close();}
  });
});
