'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'), origin='https://qfr-api-help-review.invalid';
const types={'.html':'text/html','.css':'text/css','.js':'application/javascript','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};

test('readers can distinguish the API preview without leaving first-device help',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [width,javaScriptEnabled] of [[320,false],[390,true],[1280,true]])await t.test(width+' JS='+javaScriptEnabled,async()=>{
    const p=await browser.newPage({viewport:{width,height:720},javaScriptEnabled,reducedMotion:'reduce'});
    const unexpected=[];
    await p.route('**/*',async r=>{
      const req=r.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET'){unexpected.push(u.href);return r.abort();}
      const f=path.resolve(root,'.'+(u.pathname.endsWith('/')?u.pathname+'index.html':u.pathname));
      if(!f.startsWith(root+path.sep)||!types[path.extname(f)])return r.abort();
      try{return await r.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return r.fulfill({status:404,body:''});}
    });
    try{
      const entry=origin+'/help/';
      await p.goto(entry+'#qfcore-guide');
      await p.waitForFunction(()=>document.activeElement.id==='qfcore-guide');
      const initial=p.locator('#qfcore-guide');
      const opener=initial.getByRole('link',{name:'区分 API 预览说明与设备专属说明书',exact:true});
      assert.equal(await opener.count(),1,'first-device help needs a route to the API preview boundary');
      assert.ok((await opener.boundingBox()).height>=44);
      await opener.press('Enter');
      await p.waitForURL(entry+'#api-manual-preview');
      await p.waitForFunction(()=>document.activeElement.id==='api-manual-preview');
      const preview=p.locator('#api-manual-preview');
      assert.match(await preview.innerText(),/不含账号标识、设备编号或密钥.*尚未开放.*不是正式 API 设备专属说明书/s);
      assert.equal(await preview.locator('form,button,input,a[download]').count(),0);
      const back=preview.getByRole('link',{name:'返回首台设备接入说明',exact:true});
      assert.equal(await back.count(),1);
      await p.keyboard.press('Tab');
      assert.ok(await back.evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Enter');
      await p.waitForURL(entry+'#qfcore-guide-api-preview');
      await p.waitForFunction(()=>document.activeElement.id==='qfcore-guide-api-preview');
      assert.ok(await opener.evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Tab');
      assert.ok(await initial.getByRole('link',{name:'返回设备目录排查',exact:true}).evaluate(el=>el===document.activeElement));
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      assert.deepEqual(unexpected,[]);
    }finally{await p.close();}
  });
});
