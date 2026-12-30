'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const web=path.resolve(__dirname,'..');
const origin='https://api-ordinary-preview.invalid';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('generic API preview remains readable when the browser cannot save a file',async t=>{
  const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>b.close());
  for(const [signedIn,width] of [[false,320],[true,390]])await t.test(signedIn?'signed-in':'guest',async()=>{
    const p=await b.newPage({viewport:{width,height:780},acceptDownloads:true});
    p.setDefaultTimeout(2500);
    const actions=[],errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.addInitScript(()=>{
      const original=URL.createObjectURL.bind(URL);
      window.blockPreviewDownload=true;
      window.manualClipboardCalls=0;
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{window.manualClipboardCalls++;}}});
      URL.createObjectURL=blob=>{
        if(window.blockPreviewDownload&&blob?.type.startsWith('text/markdown'))throw new Error('preview download unavailable');
        return original(blob);
      };
    });
    await p.route('**/*',async r=>{
      const req=r.request(),u=new URL(req.url());
      // Signed-in key management reads this account's empty inventory on load.
      // No devices are linked, so generation must stay unavailable. The preview
      // itself must not issue a key, request a personal guide or touch the bridge.
      if(signedIn&&u.origin===origin&&req.method()==='GET'){
        if(u.pathname==='/api/lea/v1/keys')return r.fulfill({json:{ok:true,keys:[],devices:[]}});
        if(u.pathname==='/api/lea/v1/permissions')return r.fulfill({json:{ok:true,settings:{master:true,items:{screen:true,input:true,clipboard:true,files:true,audio:true,system:true}}}});
      }
      if(u.origin!==origin||req.method()!=='GET'||u.pathname.startsWith('/api/lea/')||u.pathname.startsWith('/license/api/qfcore/')){
        actions.push(req.method()+' '+u.pathname);return r.abort();
      }
      if(u.pathname==='/license/api/me'){
        if(!signedIn)return r.fulfill({status:401,json:{ok:false,code:'SIGN_IN_REQUIRED'}});
        return r.fulfill({json:{ok:true,username:'fixture-person',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      }
      if(u.pathname==='/home/api/stats')return r.fulfill({json:{ok:true,user:'fixture-person',devices:[]}});
      const f=path.resolve(web,'.'+u.pathname);
      if(!f.startsWith(web+path.sep)||!mime[path.extname(f)])return r.fulfill({status:404,body:''});
      try{return await r.fulfill({body:await fs.readFile(f),contentType:mime[path.extname(f)]});}
      catch{return r.fulfill({status:404,body:''});}
    });
    try{
      await p.goto(origin+'/index.html'+(signedIn?'#apikeys':''));
      if(signedIn)assert.equal(await p.getByRole('button',{name:'生成 API 密钥',exact:true}).isDisabled(),true);
      const download=p.getByText('下载 API 说明书（预览）',{exact:true});
      const status=p.locator('[data-api-manual-result]');
      const local=p.locator('[data-api-preview-local]');
      const summary=local.locator('summary');
      const text=p.getByRole('textbox',{name:'API 通用预览正文',exact:true});
      await download.press('Enter');
      await status.getByText(/未能发起下载.*可在本页阅读/).waitFor();
      assert.ok(await download.evaluate(el=>el===document.activeElement));
      assert.equal(await local.isVisible(),true);
      assert.equal(await text.isVisible(),false);
      await summary.press('Enter');
      assert.ok((await summary.boundingBox()).height>=44);
      await p.keyboard.press('Tab');
      const manual=await text.inputValue();
      assert.deepEqual(await text.evaluate(el=>[el===document.activeElement,el.readOnly,el.value.slice(el.selectionStart,el.selectionEnd)]),[true,true,manual]);
      assert.match(manual,/通用预览.*不含账号标识和设备 ID.*正式 API 桥接尚未开放/s);
      assert.doesNotMatch(manual,/fixture-person/);
      await p.keyboard.press('Tab');
      const close=local.getByRole('button',{name:'收起 API 预览正文',exact:true});
      assert.ok(await close.evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Enter');
      assert.equal(await text.isVisible(),false);
      assert.ok(await summary.evaluate(el=>el===document.activeElement));
      await p.evaluate(()=>{window.blockPreviewDownload=false;});
      const [receipt]=await Promise.all([p.waitForEvent('download'),download.press('Enter')]);
      assert.equal(receipt.suggestedFilename(),'QFRemote-API预览说明书.md');
      assert.equal(await fs.readFile(await receipt.path(),'utf8'),manual);
      assert.equal(await p.evaluate(()=>window.manualClipboardCalls),0);
      assert.equal(p.context().pages().length,1);
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.deepEqual(actions,[]);
      assert.deepEqual(errors,[]);
    }finally{await p.close();}
  });
});
