'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://directory-return.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};
test('Web keyboard return names the outcome without starting another view',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const outcome of ['cancel','unavailable'])await t.test(outcome,async()=>{
    const p=await browser.newPage({viewport:{width:390,height:700}});
    p.setDefaultTimeout(3500);
    const calls=[];
    let release;
    const held=new Promise(resolve=>{release=resolve;});
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin)return route.abort();
      if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
      if(u.pathname==='/license/api/qfcore/directory'){
        calls.push('directory');
        return route.fulfill({headers:{'cache-control':'no-store'},json:{ok:true,schema:'qfr.product-session.v1',devices:[
          {id:'TEST-01',name:'演示设备',platform:'Windows',online:true,busy:false}],nextAfter:null}});
      }
      if(u.pathname.startsWith('/license/api/qfcore/')){
        calls.push(u.pathname);
        await held;
        return route.fulfill({status:503,json:{ok:false,code:'UNAVAILABLE'}}).catch(()=>{});
      }
      if(req.method()!=='GET')return route.abort();
      const file=path.resolve(root,'.'+u.pathname);
      if(!file.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(file),contentType:types[path.extname(file)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await p.goto(origin+'/index.html#devices');
      const view=p.getByRole('button',{name:/只读.*演示设备/});
      const status=p.locator('#qfProductStatus'), cancel=p.locator('#qfProductStop');
      await view.press('Enter');
      await cancel.waitFor();
      await p.waitForFunction(()=>document.activeElement===document.querySelector('#qfProductStop'));
      if(outcome==='cancel')await cancel.press('Enter');else release();
      await status.getByText(outcome==='cancel'?/已取消查看/:/没有打开画面|未收到实时首帧/).waitFor();
      assert.equal(await view.evaluate(el=>el===document.activeElement),true);
      const described=(await view.getAttribute('aria-describedby')).split(' ');
      assert.ok(described.includes('qfProductStatus'));
      assert.ok(described.some(id=>id.startsWith('qf-device-presence-')));
      assert.equal(await p.locator('#qfProductCanvas').isVisible(),false);
      assert.equal(await calls.filter(x=>x!=='directory').length,1);
      await p.locator('#qfProductRefresh').press('Enter');
      await view.waitFor();
      assert.ok(!(await view.getAttribute('aria-describedby')).includes('qfProductStatus'));
      assert.equal(await calls.filter(x=>x!=='directory').length,1);
    }finally{release();await p.close();}
  });
});
