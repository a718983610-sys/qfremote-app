'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QF_WINDOWS_ROOT||path.join(__dirname,'..'));
const origin='https://renderer-compatibility.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('incomplete native bridge leaves an ordinary user on the unconnected help state',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const mode of ['missing-reset','missing-list','missing-stop','missing-view','registration-failure'])
    await t.test(mode,async()=>{
      const p=await browser.newPage({viewport:{width:420,height:480}});
      p.setDefaultTimeout(1800);
      const faults=[],external=[];
      p.on('pageerror',e=>faults.push(e.message));
      await p.addInitScript(mode=>{
        window.calls={list:0,stop:0,view:0,reset:0};
        window.qfrProduct={
          list:async()=>{window.calls.list++;return {state:'directory',more:false,devices:[]};},
          stop:async()=>{window.calls.stop++;return {state:'stopped'};},
          view:async()=>{window.calls.view++;return {state:'unavailable'};},
          onReset:()=>{window.calls.reset++;if(mode==='registration-failure')throw Error('fixture IPC registration unavailable');},
        };
        const missing={'missing-reset':'onReset','missing-list':'list','missing-stop':'stop','missing-view':'view'}[mode];
        if(missing)delete window.qfrProduct[missing];
      },mode);
      await p.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin||req.method()!=='GET'){external.push(u.pathname);return route.abort();}
        const f=path.resolve(root,'.'+u.pathname);
        if(!f.startsWith(root+path.sep))return route.abort();
        try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
        catch{return route.fulfill({status:404,body:''});}
      });
      try{
        await p.goto(origin+'/product-desktop.html');
        assert.deepEqual(faults,[],'missing or failed bridge registration must not crash the renderer');
        await p.getByRole('status').getByText('当前版本无法核验设备',{exact:true}).waitFor();
        assert.match(await p.locator('#detail').innerText(),/本次没有连接设备/);
        const address=p.getByRole('textbox',{name:'官网帮助地址'});
        assert.equal(await address.inputValue(),'https://qfremote.top/help/#contact');
        await p.keyboard.press('Tab');
        assert.equal(await address.evaluate(el=>el===document.activeElement),true);
        assert.equal(await p.locator('#refresh').isDisabled(),true);
        assert.equal(await p.locator('canvas').isVisible(),false);
        await p.evaluate(()=>{
          window.dispatchEvent(new Event('offline'));
          window.dispatchEvent(new Event('online'));
        });
        const seen=await p.evaluate(()=>window.calls);
        assert.deepEqual(seen,{list:0,stop:0,view:0,reset:mode==='registration-failure'?1:0});
        assert.deepEqual(faults,[]);
        assert.deepEqual(external,[]);
      }finally{await p.close();}
    });
});
