'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://profile-editor.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('ordinary profile: close beside the editor without losing draft or keyboard position',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const width of [390,1280]) await t.test(width+'px',async()=>{
    const page=await browser.newPage({viewport:{width,height:800}});
    page.setDefaultTimeout(3500);
    const writes=[], errors=[];
    page.on('pageerror',e=>errors.push(String(e)));
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url()),p=url.pathname;
      if(url.origin!==origin)return route.abort();
      if(request.method()!=='GET'){
        if(p!=='/points/api/heartbeat')writes.push(p);
        return route.fulfill({status:405,json:{ok:false}});
      }
      if(p==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,webBy:'paid',decision:{allow:true,code:'OK'}}});
      if(p==='/home/api/stats')return route.fulfill({json:{ok:true,user:'fixture',displayName:'普通用户夹具',devices:[],isAdmin:false}});
      if(p==='/license/api/transfers')return route.fulfill({json:{ok:true,incoming:[]}});
      const file=path.resolve(root,'.'+p);
      if(!file.startsWith(root+path.sep)||!types[path.extname(file)])return route.fulfill({status:404,body:''});
      try{return await route.fulfill({body:await fs.readFile(file),contentType:types[path.extname(file)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await page.goto(origin+'/index.html#home');
      await page.locator('#homeSec').waitFor();
      await page.waitForFunction(()=>S.license?.username==='fixture'&&S.stats?.user==='fixture');
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await page.evaluate(()=>{location.hash='#profile';});
      const toggle=page.locator('#pf-edit'), editor=page.locator('#pfEditorPanel'), nick=editor.locator('#pfNick');
      const close=editor.getByRole('button',{name:'收起编辑（保留未保存内容）',exact:true});
      await toggle.waitFor();
      assert.equal(await editor.isVisible(),false);
      await toggle.press('Enter');
      assert.equal(await toggle.getAttribute('aria-expanded'),'true');
      assert.ok(await nick.evaluate(el=>document.activeElement===el));
      await nick.fill('本轮未提交');
      // Actual keyboard traversal reaches the new action after the avatar controls.
      await editor.locator('#pf-avatar-del').focus();
      await page.keyboard.press('Tab');
      await close.waitFor();
      assert.ok(await close.evaluate(el=>document.activeElement===el));
      await page.keyboard.press('Space');
      assert.equal(await editor.isVisible(),false);
      assert.equal(await toggle.getAttribute('aria-expanded'),'false');
      assert.ok(await toggle.evaluate(el=>document.activeElement===el));
      await page.keyboard.press('Enter');
      assert.equal(await nick.inputValue(),'本轮未提交');
      assert.ok(await nick.evaluate(el=>document.activeElement===el));
      await close.click();
      assert.equal(await editor.isVisible(),false);
      assert.ok(await toggle.evaluate(el=>document.activeElement===el));
      // Top toggle still works in both directions.
      await page.keyboard.press('Enter');
      await toggle.press('Space');
      assert.equal(await editor.isVisible(),false);
      assert.ok(await toggle.evaluate(el=>document.activeElement===el));
      assert.deepEqual(writes,[]);
      assert.deepEqual(errors,[]);
    }finally{await page.close();}
  });
});
