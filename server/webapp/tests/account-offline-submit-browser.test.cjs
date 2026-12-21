'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://ordinary-account-recovery.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('ordinary account forms do not send an offline action or imply an uncertain register failed',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const mode of ['login','login-service-error','login-rate-limit','login-timeout','register','register-unconfirmed'])await t.test(mode,async()=>{
    const p=await browser.newPage({viewport:{width:320,height:710}});
    p.setDefaultTimeout(2250);
    const writes=[], other=[], errors=[];
    let online=true;
    p.on('pageerror',e=>errors.push(e.message));
    await p.addInitScript(()=>{
      let connected=true;
      Object.defineProperty(navigator,'onLine',{get:()=>connected,configurable:true});
      window.setReviewOnline=value=>{
        connected=value;
        window.dispatchEvent(new Event(value?'online':'offline'));
      };
    });
    await p.route('**/*',async r=>{
      const req=r.request(), u=new URL(req.url());
      if(u.origin!==origin){other.push('external');return r.abort();}
      if(req.method()==='POST'&&['/api/register','/qf-login'].includes(u.pathname)){
        writes.push({url:u.pathname,online});
        if(!online)return r.abort('internetdisconnected');
        if(u.pathname==='/api/register'&&mode==='register-unconfirmed')
          return r.fulfill({status:503,json:{ok:false,msg:'服务暂时忙，请重试。'}});
        if(u.pathname==='/api/register')
          return r.fulfill({json:{ok:true,accountCreated:true,trialActivated:true}});
        if(mode==='login-rate-limit')return r.fulfill({status:429,body:'retry later'});
        if(mode==='login-timeout')return r.fulfill({status:408,body:'request timeout'});
        if(mode==='login-service-error')return r.fulfill({status:503,body:'service unavailable'});
        return r.fulfill({status:401,body:'not authenticated'});
      }
      if(req.method()!=='GET'){other.push(u.pathname);return r.abort();}
      if(u.pathname==='/license/api/me')
        return r.fulfill({status:401,json:{ok:false,code:'SIGN_IN_REQUIRED'}});
      const file=path.resolve(root,'.'+u.pathname);
      if(!file.startsWith(root+path.sep)||!types[path.extname(file)])return r.fulfill({status:404});
      try{return await r.fulfill({body:await fs.readFile(file),contentType:types[path.extname(file)]});}
      catch{return r.fulfill({status:404});}
    });
    try{
      await p.goto(origin+'/index.html');
      const register=mode.startsWith('register');
      if(register)await p.getByRole('link',{name:'注册新账号',exact:true}).press('Enter');
      const prefix=register?'rg':'li';
      const user=p.locator('#'+prefix+'-user'), pass=p.locator('#'+prefix+'-pass');
      const button=p.locator('#'+prefix+'-btn'), error=p.locator('#'+prefix+'-err');
      await user.fill('Example100');await pass.fill('fixture-only-123');
      if(register){
        await p.locator('#rg-pass2').fill('fixture-only-123');
        await p.locator('#rg-agree').check();
      }
      if(mode==='register-unconfirmed'){
        await button.press('Enter');
        await error.filter({hasText:/注册结果未确认.*先返回登录.*不要重复注册/}).waitFor();
        const back=p.getByRole('link',{name:'返回登录',exact:true});
        assert.equal(await back.evaluate(el=>el===document.activeElement),true);
        assert.deepEqual(writes,[{url:'/api/register',online:true}]);
      }else{
        online=false;
        await p.evaluate(()=>window.setReviewOnline(false));
        await button.press('Enter');
        await error.filter({hasText:/网络未连接.*未发送.*恢复网络后.*手动/}).waitFor();
        assert.deepEqual(writes,[]);
        assert.equal(await button.evaluate(el=>el===document.activeElement&&!el.disabled),true);
        assert.equal(await user.inputValue(),'Example100');
        assert.equal(await pass.inputValue(),'fixture-only-123');
        if(register)assert.equal(await p.locator('#rg-agree').isChecked(),true);
        online=true;
        await p.evaluate(()=>window.setReviewOnline(true));
        assert.deepEqual(writes,[]);
        await p.locator('#'+prefix+'-status').filter({hasText:/网络已恢复.*手动/}).waitFor();
        assert.equal(await error.isVisible(),false);
        assert.equal(await button.evaluate(el=>el===document.activeElement),true);
        assert.equal(await pass.inputValue(),'fixture-only-123');
        await button.press('Enter');
        if(register){
          await p.getByText('注册成功，请使用新账号登录。',{exact:true}).waitFor();
          assert.equal(await p.locator('#li-pass').inputValue(),'');
        }else if(['login-service-error','login-rate-limit','login-timeout'].includes(mode)){
          const message={'login-service-error':'登录服务暂时不可用','login-rate-limit':'登录请求太频繁','login-timeout':'登录请求超时'}[mode];
          await error.filter({hasText:message}).waitFor();
          assert.doesNotMatch(await error.textContent(),/账号或密码不正确/);
          assert.equal(await pass.inputValue(),'fixture-only-123');
          assert.ok(await button.evaluate(el=>!el.disabled&&el===document.activeElement));
        }else await error.filter({hasText:'账号或密码不正确'}).waitFor();
        assert.deepEqual(writes,[{url:register?'/api/register':'/qf-login',online:true}]);
      }
      assert.deepEqual(other,[]);
      assert.deepEqual(errors,[]);
    }finally{await p.close();}
  });
});
