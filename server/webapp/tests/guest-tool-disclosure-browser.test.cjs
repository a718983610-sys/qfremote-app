'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://ordinary-guest-disclosures.invalid';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('ordinary guest tool switch announces only the visible disclosure',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const width of [320,1280])await t.test(width+'px',async()=>{
    const p=await browser.newPage({viewport:{width,height:730}});
    const write=[],external=[],errors=[];
    let supportSessions=0;
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',async r=>{
      const u=new URL(r.request().url());
      if(u.origin!==origin){external.push(u.href);return r.abort();}
      if(u.pathname==='/support/api/session'&&r.request().method()==='POST'){
        supportSessions++;
        return r.fulfill({status:503,json:{ok:false}});
      }
      if(r.request().method()!=='GET'){write.push(u.pathname);return r.abort();}
      if(u.pathname==='/license/api/me')return r.fulfill({status:401,json:{ok:false,code:'SIGN_IN_REQUIRED'}});
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep)||!mime[path.extname(f)])return r.fulfill({status:404});
      try{return await r.fulfill({body:await fs.readFile(f),contentType:mime[path.extname(f)]});}
      catch{return r.fulfill({status:404});}
    });
    try{
      await p.goto(origin+'/index.html');
      const controls=p.locator('#authRoot button[data-act]');
      await p.getByRole('button',{name:'查询密钥',exact:true}).waitFor();
      const expanded=()=>controls.evaluateAll(nodes=>nodes.filter(n=>n.getAttribute('aria-expanded')==='true').map(n=>n.dataset.act));
      for(const trigger of await controls.all()){
        assert.equal(await trigger.getAttribute('aria-controls'),'authTools');
        assert.equal(await trigger.getAttribute('aria-expanded'),'false');
      }
      const status=p.getByRole('button',{name:'查询密钥',exact:true});
      const rebind=p.getByRole('button',{name:'申诉换绑设备',exact:true});
      const purchase=p.getByRole('button',{name:'购买密钥',exact:true});
      await status.press('Enter');
      assert.deepEqual(await expanded(),['go-status']);
      assert.equal(await p.evaluate(()=>document.activeElement.id),'sq-user');
      await rebind.press('Enter');
      assert.deepEqual(await expanded(),['go-rebind']);
      assert.equal(await p.locator('#sq-form').count(),0);
      await p.getByRole('button',{name:'关闭换绑申诉',exact:true}).press('Enter');
      assert.deepEqual(await expanded(),[]);
      assert.equal(await rebind.evaluate(el=>el===document.activeElement),true);
      await purchase.press('Enter');
      assert.deepEqual(await expanded(),['go-purchase']);
      assert.equal(await p.evaluate(()=>document.activeElement.id),'guest-plan-title');
      const plan=p.locator('#guest-plan-list button[data-plan]').first();
      await plan.press('Enter');
      const toLogin=p.locator('#guest-plan-list button[data-act="guest-login"]:visible');
      await toLogin.focus();
      for(const fixture of [{ctrlKey:true},{altKey:true},{metaKey:true},{shiftKey:true},{isComposing:true}]){
        const allowed=await toLogin.evaluate((el,fixture)=>el.dispatchEvent(new KeyboardEvent('keydown',{
          key:'Escape',bubbles:true,cancelable:true,...fixture,
        })),fixture);
        assert.equal(allowed,true,'modified/composing Escape should remain available');
        assert.equal(await plan.getAttribute('aria-expanded'),'true');
      }
      await p.keyboard.press('Escape');
      assert.equal(await plan.getAttribute('aria-expanded'),'false');
      assert.deepEqual(await expanded(),['go-purchase']);
      assert.equal(await plan.evaluate(el=>el===document.activeElement),true);
      await p.keyboard.press('Escape');
      assert.deepEqual(await expanded(),[]);
      assert.equal(await purchase.evaluate(el=>el===document.activeElement),true);
      await purchase.press('Enter');
      await p.getByRole('button',{name:'关闭套餐预览',exact:true}).press('Enter');
      assert.deepEqual(await expanded(),[]);
      const support=p.locator('#authRoot [data-act="go-support"]');
      await support.press('Enter');
      assert.deepEqual(await expanded(),['go-support']);
      await p.getByText(/客服暂未连接/).waitFor();
      await p.getByRole('button',{name:'关闭客服',exact:true}).press('Enter');
      assert.deepEqual(await expanded(),[]);
      assert.equal(await support.evaluate(el=>el===document.activeElement),true);
      assert.equal(supportSessions,1);
      assert.deepEqual(write,[]);
      assert.deepEqual(external,[]);
      assert.deepEqual(errors,[]);
    }finally{await p.close();}
  });
});
