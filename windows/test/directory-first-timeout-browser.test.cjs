'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WINDOWS_ROOT||path.join(__dirname,'..'));
const origin='https://windows-first-directory.invalid';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};
const empty={state:'directory',more:false,devices:[]};

test('ordinary Windows user can retry a stalled first directory without accepting an old result',async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
 t.after(()=>browser.close());
 for(const [keyboard,cancel,waitFocus] of [[false,false],[true,false],[false,true],[true,true],[false,false,true]])
 await t.test((keyboard?'keyboard retry':'cold launch')+(cancel?' / stop waiting':waitFocus?' / timeout with stop focused':''),async()=>{
  const page=await browser.newPage({viewport:{width:420,height:700}});
  const network=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.clock.install();
  await page.addInitScript(({keyboard,empty})=>{
    window.calls={list:0,view:0,stop:0};
    window.qfrProduct={
      list:async()=>{
        const call=++window.calls.list;
        if(call===(keyboard?2:1))await new Promise(resolve=>{window.finishOldDirectory=resolve;});
        if(call===(keyboard?2:1))return {state:'directory',more:false,devices:[{
          name:'旧回执设备',id:'OLD-DEMO',slot:'old',available:true,online:true,busy:false,platform:'Windows'
        }]};
        return empty;
      },
      view:async()=>{window.calls.view++;return {state:'unavailable'};},
      stop:async()=>{window.calls.stop++;return {state:'stopped'};},
      onReset:()=>{},
    };
  },{keyboard,empty});
  await page.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin!==origin||req.method()!=='GET'){network.push(u.pathname);return route.abort();}
    const f=path.resolve(root,'.'+u.pathname);
    if(!f.startsWith(root+path.sep))return route.abort();
    try{return await route.fulfill({body:await fs.readFile(f),contentType:mime[path.extname(f)]});}
    catch{return route.fulfill({status:404,body:''});}
  });
  try {
    await page.goto(origin+'/product-desktop.html');
    const refresh=page.locator('#refresh'), status=page.locator('#status');
    if(keyboard){
      await status.getByText('暂无可查看的设备',{exact:true}).waitFor();
      await refresh.press('Enter');
    }
    await page.waitForFunction(()=>typeof window.finishOldDirectory==='function');
    assert.equal(await refresh.isDisabled(),true);
    if(keyboard)assert.equal(await status.evaluate(el=>el===document.activeElement),true);
    if(cancel){
      const cancelWait=page.getByRole('button',{name:'停止等待设备核对',exact:true});
      await cancelWait.waitFor({timeout:1200});
      await cancelWait.press('Enter');
      await status.getByText('已停止等待设备核对',{exact:true}).waitFor({timeout:1200});
      assert.equal(await cancelWait.isVisible(),false);
      assert.ok(await refresh.evaluate(el=>el===document.activeElement));
      await page.clock.fastForward(12500);
      assert.match(await status.textContent(),/已停止等待/);
      assert.equal(await page.evaluate(()=>window.calls.list),keyboard?2:1);
    }else{
      if(waitFocus)await page.getByRole('button',{name:'停止等待设备核对',exact:true}).focus();
      await page.clock.fastForward(12500);
      await status.getByText('首次核对设备超时',{exact:true}).waitFor({timeout:1200});
      if(keyboard||waitFocus)assert.equal(await refresh.evaluate(el=>el===document.activeElement),true);
    }
    assert.match(await page.locator('#detail').textContent(),/不代表设备已删除或解绑/);
    assert.equal(await refresh.isDisabled(),false);
    assert.equal(await page.locator('canvas').isHidden(),true);
    assert.equal(await page.locator('#devices li').count(),0);
    await refresh.press('Enter');
    await status.getByText('暂无可查看的设备',{exact:true}).waitFor();
    await page.evaluate(()=>window.finishOldDirectory());
    assert.equal(await page.locator('#devices li').count(),0);
    assert.deepEqual(await page.evaluate(()=>window.calls),{list:keyboard?3:2,view:0,stop:0});
    assert.deepEqual(errors,[]);assert.deepEqual(network,[]);
  }finally{await page.close();}
 });
});
