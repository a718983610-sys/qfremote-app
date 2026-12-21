'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://ordinary-registration-focus.invalid';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('guest registration keeps the keyboard on the relevant next step',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const mode of ['success','created-without-trial','rate-limit','business-rejection','trial-pending','unknown-contradictory','unknown-pending-no-proof','unknown-timeout','unknown-server','unknown-receipt','focus-stays','leave-pending'])await t.test(mode,async()=>{
    const p=await browser.newPage({viewport:{width:320,height:710}});
    p.setDefaultTimeout(2400);
    let release,posts=0;
    if (mode==='leave-pending') await p.addInitScript(()=>{
      localStorage.setItem('qf-console-login-prefs',JSON.stringify({rem:false,saveCred:true}));
      localStorage.setItem('qf-console-cred',JSON.stringify({u:'Previous200'}));
    });
    const writes=[],errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',async r=>{
      const u=new URL(r.request().url()),method=r.request().method();
      if(u.origin!==origin){writes.push(u.origin);return r.abort();}
      if(u.pathname==='/api/register'&&method==='POST'){
        posts++;
        await new Promise(resolve=>{release=resolve;});
        if(mode==='success'||mode==='leave-pending')return r.fulfill({status:200,json:{ok:true,accountCreated:true,trialActivated:true}});
        if(mode==='created-without-trial')return r.fulfill({status:200,json:{ok:true,accountCreated:true,trialActivated:false}});
        if(mode==='business-rejection')return r.fulfill({status:200,json:{ok:false,code:'PASSWORD_INVALID',msg:'密码不符合要求，请修改后重试。'}});
        if(mode==='trial-pending')return r.fulfill({status:200,json:{ok:false,accountCreated:true,code:'TRIAL_UNCONFIRMED'}});
        if(mode==='unknown-contradictory')return r.fulfill({status:200,json:{ok:true,accountCreated:false,trialActivated:true}});
        if(mode==='unknown-pending-no-proof')return r.fulfill({status:200,json:{ok:false,code:'TRIAL_UNCONFIRMED',msg:'账号状态待核对。'}});
        if(mode==='unknown-timeout')return r.fulfill({status:408,json:{ok:false}});
        if(mode==='unknown-server')return r.fulfill({status:503,json:{ok:false}});
        if(mode==='unknown-receipt')return r.fulfill({status:200,json:{}});
        return r.fulfill({status:429,json:{ok:false}});
      }
      if(method!=='GET'){writes.push(method+' '+u.pathname);return r.abort();}
      if(u.pathname==='/license/api/me')return r.fulfill({status:401,json:{ok:false,code:'SIGN_IN_REQUIRED'}});
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep)||!mime[path.extname(f)])return r.fulfill({status:404});
      try{return await r.fulfill({body:await fs.readFile(f),contentType:mime[path.extname(f)]});}
      catch{return r.fulfill({status:404});}
    });
    try{
      await p.goto(origin+'/index.html');
      await p.getByRole('link',{name:'注册新账号',exact:true}).press('Enter');
      await p.locator('#rg-user').fill('Example100');
      await p.locator('#rg-pass').fill('test-input-1');
      await p.locator('#rg-pass2').fill('test-input-1');
      if(mode==='success'){
        const help=p.getByRole('link',{name:'查看账号恢复说明',exact:true});
        assert.equal(await help.count(),1);
        assert.equal(await help.getAttribute('target'),'_blank');
        assert.match(await help.getAttribute('rel'),/noreferrer/);
        const manual=p.locator('#auth-public-addresses');
        const summary=manual.locator('summary');
        const address=manual.getByRole('textbox',{name:'官网账号恢复说明地址',exact:true});
        assert.equal(await address.isVisible(),false);
        await summary.press('Enter');
        await p.keyboard.press('Tab');
        assert.ok(await address.evaluate(el=>el===document.activeElement&&el.readOnly&&!el.form));
        assert.equal(await address.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),await help.getAttribute('href'));
        assert.match(await p.locator('.auth > .psub').innerText(),/仅限 Windows 和 Android/);
        assert.equal(await p.locator('#rg-agree').isChecked(),false);
        assert.equal(await p.locator('#rg-user').inputValue(),'Example100');
        assert.equal(await p.locator('#rg-pass').inputValue(),'test-input-1');
        assert.equal(posts,0);
        assert.equal(p.context().pages().length,1);
        const close=manual.getByRole('button',{name:'收起官网帮助地址',exact:true});
        assert.equal(await close.count(),1,'registration help must close without submitting the form');
        await p.keyboard.press('Tab');
        assert.ok(await close.evaluate(el=>el===document.activeElement&&!el.form));
        await p.keyboard.press('Enter');
        assert.equal(await address.isVisible(),false);
        assert.ok(await summary.evaluate(el=>el===document.activeElement));
        assert.equal(await p.locator('#rg-user').inputValue(),'Example100');
        assert.equal(await p.locator('#rg-pass').inputValue(),'test-input-1');
        assert.equal(posts,0);
      }
      await p.locator('#rg-agree').check();
      const submit=p.locator('#rg-btn');
      await submit.press('Enter');
      await p.waitForFunction(()=>document.getElementById('rg-btn').disabled);
      const back=p.getByRole('link',{name:'返回登录',exact:true});
      if(mode==='focus-stays')await back.focus();
      if(mode==='leave-pending'){
        await back.press('Enter');
        const active=p.locator('#li-user');
        assert.equal(await active.inputValue(),'Example100','use the submitted account, not the remembered account');
        assert.equal(await p.locator('#li-pass').inputValue(),'');
        assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem('qf-console-cred'))),{u:'Previous200'});
      }
      for(let i=0;i<22&&!release;i++)await new Promise(resolve=>setTimeout(resolve,15));
      assert.ok(release);
      release(); release=null;
      if(mode==='success'||mode==='created-without-trial'){
        const username=p.locator('#li-user');
        await username.waitFor();
        assert.equal(await username.inputValue(),'Example100');
        assert.equal(await p.locator('#li-pass').inputValue(),'');
        assert.equal(await username.evaluate(el=>document.activeElement===el),true,mode+' should focus the confirmed account');
      }else if(mode==='business-rejection'){
        await p.locator('#rg-err').filter({hasText:'密码不符合要求，请修改后重试。'}).waitFor();
        assert.equal(await submit.isEnabled(),true);
        assert.equal(await submit.evaluate(el=>document.activeElement===el),true);
        assert.equal(await p.locator('#rg-pass').inputValue(),'test-input-1');
      }else if(mode==='trial-pending'){
        await p.getByText(/账号已创建，试用权益尚未确认/).waitFor();
        assert.equal(await p.locator('#li-user').inputValue(),'Example100');
        assert.equal(await p.locator('#li-pass').inputValue(),'');
      }else if(mode.startsWith('unknown-')){
        const next=p.getByRole('link',{name:'返回登录',exact:true});
        await p.getByText(/注册结果未确认/).waitFor();
        assert.equal(await next.evaluate(el=>document.activeElement===el),true);
        assert.equal(await submit.isDisabled(),true,'unconfirmed outcome must not permit a second registration');
        assert.equal(await p.locator('#rg-pass').inputValue(),'');
        assert.equal(await p.locator('#rg-pass2').inputValue(),'');
        await p.locator('#regForm').evaluate(form=>form.requestSubmit());
        await next.press('Enter');
        await p.getByText(/注册结果未确认/).waitFor();
        assert.equal(await p.locator('#li-user').inputValue(),'Example100');
        assert.equal(await p.locator('#li-pass').inputValue(),'');
      }else if(mode==='leave-pending'){
        await p.getByText(/注册请求已提交，结果尚未确认/).waitFor();
        const active=p.locator('#li-user');
        assert.equal(await active.evaluate(el=>document.activeElement===el),true);
        assert.equal(await active.inputValue(),'Example100');
        assert.equal(await p.locator('#li-pass').inputValue(),'');
      }else{
        await p.locator('#rg-err').filter({hasText:'注册请求太频繁'}).waitFor();
        const target=mode==='focus-stays'?back:submit;
        assert.equal(await target.evaluate(el=>document.activeElement===el),true,mode);
        assert.equal(await p.locator('#rg-user').inputValue(),'Example100');
      }
      assert.equal(posts,1);
      assert.deepEqual(writes,[]);
      assert.deepEqual(errors,[]);
    }finally{release?.();await p.close();}
  });
});
