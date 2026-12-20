'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.resolve(process.env.QF_WEB_ROOT || path.join(__dirname,'..'));
const origin = 'https://login-review.invalid';
const types = {'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.json':'application/json','.css':'text/css','.png':'image/png','.svg':'image/svg+xml'};

test('failed login returns keyboard focus only when disabling submit removed it',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const width of [320,1280]) await t.test(width+'px',async()=>{
    const page=await browser.newPage({viewport:{width,height:760}});
    page.setDefaultTimeout(2200);
    let settle;
    let posts=0;
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url());
      if(u.origin!==origin)return route.abort();
      if(u.pathname==='/qf-login'&&route.request().method()==='POST'){
        posts++;
        await new Promise(res=>{settle=res;});
        return route.fulfill({status:401,json:{ok:false}});
      }
      if(u.pathname.startsWith('/license/')||u.pathname.startsWith('/api/'))return route.fulfill({status:401,json:{ok:false}});
      if(route.request().method()!=='GET')return route.abort();
      const file=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':u.pathname));
      if(!file.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(file),contentType:types[path.extname(file)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await page.goto(origin+'/');
      const user=page.locator('#li-user'),password=page.locator('#li-pass'),submit=page.locator('#li-btn');
      const register=page.getByRole('link',{name:'注册新账号',exact:true});
      await user.fill('Example100');
      await password.fill('fixture-password');
      for(const action of ['submit','other','field']){
        const req=page.waitForRequest(r=>r.url()===origin+'/qf-login'&&r.method()==='POST');
        await (action==='field'?password:submit).press('Enter');
        await req;
        await page.waitForFunction(()=>document.getElementById('li-btn').disabled);
        if(action==='other')await register.focus();
        for(let i=0;!settle&&i<25;i++)await new Promise(r=>setTimeout(r,20));
        assert.ok(settle);
        settle();settle=null;
        await page.locator('#li-err').filter({hasText:'账号或密码'}).waitFor();
        const expected=action==='submit'?submit:action==='field'?password:register;
        assert.equal(await expected.evaluate(el=>el===document.activeElement),true,action+' incorrectly lost keyboard focus');
        assert.equal(await submit.isEnabled(),true);
        assert.equal(await page.locator('#shellRoot').isHidden(),true);
        if(action==='submit'&&width===320&&process.env.QF_LOGIN_FOCUS_SHOT)
          await page.screenshot({path:process.env.QF_LOGIN_FOCUS_SHOT});
      }
      assert.equal(posts,3);
    }finally{if(settle)settle();await page.close();}
  });
});
