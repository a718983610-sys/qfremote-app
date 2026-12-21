'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://device-guide-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('device guide reports a download request without claiming that the file was saved',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [language,mode] of [['zh-CN','request'],['en','request'],['zh-CN','unavailable']]) await t.test(language+' '+mode,async()=>{
    const p=await browser.newPage({viewport:{width:390,height:760},acceptDownloads:true});
    p.setDefaultTimeout(3200);
    const calls=[];
    const faults=[];
    p.on('pageerror',error=>faults.push(error.message));
    if(mode==='unavailable')await p.addInitScript(()=>{
      const original=URL.createObjectURL;
      URL.createObjectURL=function(blob){
        if(blob.type.startsWith('text/markdown'))throw new Error('Local fixture: browser did not prepare the file');
        return original.call(this,blob);
      };
    });
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin)return route.abort();
      if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture-account',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture-account',devices:[]}});
      if(u.pathname==='/license/api/qfcore/directory'){
        calls.push('directory');
        return route.fulfill({headers:{'cache-control':'no-store'},json:{ok:true,schema:'qfr.product-session.v1',devices:[
          {id:'DEMO-01',name:'fixture-device-name',platform:'Windows',online:true,busy:false}],nextAfter:null}});
      }
      if(req.method()!=='GET'){calls.push(u.pathname);return route.abort();}
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{
        const body=u.pathname==='/index.html'?(await fs.readFile(f,'utf8')).replace(/(<html[^>]+lang=")[^"]+"/,'$1'+language+'"'):await fs.readFile(f);
        return await route.fulfill({body,contentType:types[path.extname(f)]});
      }catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await p.goto(origin+'/index.html#devices');
      const guide=p.getByRole('button',{name:/^(下载设备说明|Download device guide)/});
      await guide.waitFor();
      const result=p.locator('#qfProductGuideDownloadStatus');
      assert.equal(await result.count(),1,'device guide needs feedback independent of the directory result');
      assert.equal(await result.getAttribute('role'),'status');
      const pending=mode==='request'?p.waitForEvent('download'):null;
      await guide.press('Enter');
      if(pending){
        const file=await pending;
        assert.equal(file.suggestedFilename(),'QFRemote-设备目录核对说明.md');
        const content=await fs.readFile(await file.path(),'utf8');
        assert.match(content,/DEMO-01/);
        assert.doesNotMatch(content,/fixture-device-name|fixture-account/);
        assert.match(await result.innerText(),language==='en'?/Download requested.*browser.s downloads/i:/已发起下载.*浏览器下载记录/);
      }else{
        assert.match(await result.innerText(),/暂未能发起下载.*重试/);
      }
      assert.ok(await guide.evaluate(el=>el===document.activeElement));
      assert.doesNotMatch(await result.innerText(),/DEMO-01|fixture-device-name|fixture-account/);
      assert.match(await p.locator('#qfProductStatus').innerText(),/当前未连接|No remote session is connected/);
      assert.deepEqual(calls,['directory']);
      assert.deepEqual(faults,[]);
      await p.locator('#qfProductRefresh').press('Enter');
      await guide.waitFor();
      assert.equal(await result.textContent(),'');
    }finally{await p.close();}
  });
});
