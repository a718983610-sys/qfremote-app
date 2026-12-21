'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://independent-sign-in.invalid';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.json':'application/json'};

test('ordinary signed-out visitor in the independent package cannot land on the old credential form',async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
 t.after(()=>browser.close());
 for (const [width,status,hash,action] of [
  [390,401,'devices'],[1280,503,'register'],[390,200,'devices'],
  [390,0,'devices','button'],[390,0,'devices','escape-check'],[1280,0,'devices','escape-stop'],
  [390,-1,'devices','timeout'],[390,401,'devices','offline-manual']
 ])await t.test(width+' / '+(action||status),async()=>{
  const page=await browser.newPage({viewport:{width,height:780}});
  const methods=[],faults=[],statusChecks=[];
  let release, firstReply;
  if(status===-1)await page.clock.install();
  if(status<=0)firstReply=new Promise(resolve=>{release=resolve;});
  await page.addInitScript(()=>localStorage.setItem('qf-console-cache',JSON.stringify({
    user:'fixture-prior-user',displayName:'fixture-prior-user',at:Date.now()
  })));
  if(action==='offline-manual')await page.addInitScript(()=>{
    let online=false;
    Object.defineProperty(navigator,'onLine',{get:()=>online,configurable:true});
    window.restoreFixtureNetwork=()=>{online=true;window.dispatchEvent(new Event('online'));};
  });
  page.on('pageerror',e=>faults.push(e.message));
  await page.route('**/*',async route=>{
   const request=route.request(),u=new URL(request.url());
   if(u.origin===origin&&u.pathname==='/license/api/qfcore/signin-status'&&request.method()==='POST'){
    statusChecks.push(request.postData());
    const firstHeld=status<=0&&statusChecks.length===1;
    if(firstHeld)await firstReply;
    const reply=firstHeld?200:status<=0?401:status;
    return route.fulfill({status:reply,headers:{'cache-control':'no-store'},json:{
      ok:reply===200,code:reply===200?'SIGNED_IN_VERIFIED':reply===401?'UNAUTHENTICATED':'QFCORE_UNAVAILABLE'
    }}).catch(error=>{if(!firstHeld)throw error;});
   }
   if(u.origin!==origin||request.method()!=='GET'||(/^\/(?:license|home|api|qf-login|console-engine)(?:\/|$)/).test(u.pathname)){
    methods.push(request.method()+':'+u.pathname);return route.abort();
   }
   if(u.pathname==='/'){
    let html=await fs.readFile(path.join(root,'index.html'),'utf8');
    if(process.env.QFR_WEB_ROOT)assert.ok(html.includes('data-qfr-login-authority="external-unwired"'),'staged candidate must emit the marker');
    else if(!html.includes('data-qfr-login-authority='))html=html.replace('data-qfr-readonly-view="view-v1"','data-qfr-readonly-view="view-v1" data-qfr-login-authority="external-unwired"');
    return route.fulfill({body:html,contentType:mime['.html']});
   }
   const file=path.resolve(root,'.'+u.pathname);
   if(!file.startsWith(root+path.sep))return route.abort();
   try{return route.fulfill({body:await fs.readFile(file),contentType:mime[path.extname(file)]});}
   catch{return route.fulfill({status:404,body:''});}
  });
  try{
   await page.goto(origin+'/?from=fixture#'+hash);
   await page.getByRole('heading',{name:'暂时无法登录'}).waitFor({timeout:2500});
   assert.match(await page.locator('#authRoot [role=status]').first().textContent(),/独立候选未接入登录服务/);
   assert.equal(await page.locator('#loginForm,#regForm,input[type=password]').count(),0);
   assert.ok(await page.locator('#shellRoot').isHidden());
   const guide=page.getByRole('link',{name:'查看登录服务排查说明',exact:true});
   assert.equal(await guide.getAttribute('href'),'https://qfremote.top/help/#login-service-unavailable');
   assert.deepEqual(statusChecks,[],'cold boot must not contact a legacy account service or silently probe');
   if(status===401){
    // Model a stale view callback calling a shared account helper. These
    // empty test arguments never contain credentials; every route is local.
    const retried=await page.evaluate(async()=>{
      Views.login(document.getElementById('authRoot'));
      const hasLogin=Boolean(document.getElementById('loginForm'));
      Views.register(document.getElementById('authRoot'));
      const hasRegistration=Boolean(document.getElementById('regForm'));
      const session=await checkSessionInner(true);
      const inserted=await doLogin('', '', false);
      showShell();
      return {hasLogin,hasRegistration,session,loggedIn:inserted.ok};
    });
    assert.deepEqual(retried,{hasLogin:false,hasRegistration:false,session:false,loggedIn:false});
    assert.ok(await page.locator('#shellRoot').isHidden());
    assert.deepEqual(methods,[],'shared helpers must not request the compatibility service');
   }
   const check=page.getByRole('button',{name:'重新检查登录'});
   const message=page.locator('#authRoot [role=status]').first();
   if(action==='offline-manual'){
    await check.press('Enter');
    await message.filter({hasText:'网络未连接'}).waitFor({timeout:1200});
    assert.deepEqual(statusChecks,[],'offline recheck must not send a status request');
    assert.ok(await check.evaluate(el=>el===document.activeElement));
    assert.ok(await page.getByRole('button',{name:'停止等待登录核验'}).isHidden());
    await page.evaluate(()=>window.restoreFixtureNetwork());
    assert.deepEqual(statusChecks,[],'reconnecting does not start a check');
   }
   await check.press('Enter');
   if(status<=0){
    await page.waitForFunction(() => document.querySelector('#qf-recheck-sign-in')?.getAttribute('aria-disabled') === 'true');
    const cancel=page.getByRole('button',{name:'停止等待登录核验',exact:true});
    if(action==='escape-check'){
      const summary=page.locator('#auth-public-addresses summary');
      await summary.press('Enter');
      const address=page.getByRole('textbox',{name:'官网登录服务排查地址',exact:true});
      await address.press('Escape');
      assert.ok(await cancel.isVisible(),'Escape outside the controls must not stop the check');
      assert.ok(await address.evaluate(el=>document.activeElement===el));
      await check.press('Escape');
    }else{
      await cancel.focus({timeout:1200});
      if(action==='button')await page.keyboard.press('Enter');
      else if(action==='escape-stop')await page.keyboard.press('Escape');
      else await page.clock.fastForward(5100);
    }
    await message.filter({hasText:status===0?'已停止等待登录核验':'核验现有会话超时'}).waitFor({timeout:1200});
    assert.ok(await cancel.isHidden());
    assert.ok(await check.evaluate(el=>document.activeElement===el));
    assert.deepEqual(statusChecks,['{}'],'cancel must not submit another request');
    await page.keyboard.press('Enter');
    await message.filter({hasText:'没有可核验的现有会话'}).waitFor({timeout:2500});
    release();
    assert.ok(await page.locator('#shellRoot').isHidden());
    assert.equal(await message.filter({hasText:'没有可核验的现有会话'}).count(),1);
   } else await message.filter({hasText:status===200?'已核验现有会话':status===401?'没有可核验的现有会话':'暂时无法核验现有会话'}).waitFor({timeout:2500});
   assert.deepEqual(statusChecks,status<=0?['{}','{}']:['{}'],'a click may only query the existing QFCore session');
   const boundary=page.locator('#auth-independent-boundary');
   assert.equal(await boundary.count(),1);
   assert.match(await boundary.innerText(),/不接收账号或密码.*不能在这里登录或注册.*不会打开控制台/);
   assert.equal(await boundary.getAttribute('role'),null,'persistent explanation is not a second live region');
   assert.equal(await check.evaluate(el=>document.activeElement===el),true);
   assert.ok(await page.locator('#shellRoot').isHidden());
   assert.equal(await page.getByText('fixture-prior-user',{exact:true}).count(),0);
   assert.equal(new URL(page.url()).search,'?from=fixture');
   assert.equal(await page.locator('#loginForm,#regForm,input[type=password]').count(),0);
   assert.deepEqual(methods,[]);assert.deepEqual(faults,[]);
  }finally{release?.();await page.close();}
 });
});
