'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WINDOWS_ROOT||path.join(__dirname,'..'));
const origin='https://renderer-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('Windows manual refresh stays keyboard reachable when restoring a minimized window',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const scenario of ['directory-row','view-input','focus-moved','window-clear','window-clear-focus-moved','window-clear-hidden','first-stop','first-focus-moved','first-unowned']) await t.test(scenario,async()=>{
    const p=await browser.newPage({viewport:{width:740,height:720}});
    p.setDefaultTimeout(3100);
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET')return route.abort();
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    const first=scenario.startsWith('first-');
    await p.addInitScript(first=>{
      let hidden=false;
      Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>hidden?'hidden':'visible'});
      window.fixtureWindowVisibility=value=>{hidden=value;};
      window.calls={list:0,view:0,stop:0,input:0};
      window.qfrProduct={
        onReset:fn=>{window.nativeWindowReset=fn;},
        list:async()=>{
          const count=++window.calls.list;
          if(first&&count===1) {
            await new Promise(resolve=>{window.finishFirstDirectory=resolve;});
            return {state:'directory',more:false,devices:[{name:'旧回执设备',id:'OLD-DEMO',slot:'old',platform:'Windows',available:true,online:true,busy:false}]};
          }
          return {state:'directory',more:false,devices:[{
            name:'演示电脑',id:'DEMO-01',slot:'demo',platform:'Windows',available:true,online:true,busy:false
          }]};
        },
        view:async()=>{
          window.calls.view++;
          return {state:'frame',width:2,height:2,pixels:new Uint8Array(16).fill(255),id:'DEMO-01',turn:'fixture'};
        },
        pull:()=>new Promise(resolve=>{window.finishView=state=>resolve({state});}),
        stop:async()=>{window.calls.stop++;return {state:'stopped'};},
        touch:async action=>{
          if(action==='availability')return {state:'ready',actions:['key','copy']};
          window.calls.input++;
          return {state:'unavailable'};
        },
      };
    },first);

    try {
      await p.goto(origin+'/product-desktop.html');
      const row=p.getByRole('button',{name:/只读查看 演示电脑/});
      const input=p.getByRole('textbox',{name:'远端文字输入'});
      const canvas=p.locator('canvas'), heading=p.locator('h1'), refresh=p.locator('#refresh');
      const status=p.locator('#status');
      if(first){
        const stop=p.getByRole('button',{name:'停止等待设备核对',exact:true});
        await stop.waitFor();
        await p.waitForFunction(()=>typeof window.finishFirstDirectory==='function');
        if(scenario!=='first-unowned') await stop.focus();
        await p.evaluate(()=>{window.fixtureWindowVisibility(true);window.nativeWindowReset('hidden');});
        await status.getByText('设备核对已中断',{exact:true}).waitFor({timeout:1000});
        assert.equal(await stop.isVisible(),false);
        if(scenario==='first-focus-moved')await heading.evaluate(el=>{el.tabIndex=-1;el.focus();});
        await p.evaluate(()=>{window.fixtureWindowVisibility(false);window.nativeWindowReset('refresh');window.finishFirstDirectory();});
        assert.equal(await status.textContent(),'设备核对已中断');
        assert.match(await p.locator('#detail').textContent(),/不代表设备已删除或解绑/);
        const expected=scenario==='first-stop'?refresh:scenario==='first-unowned'?p.locator('body'):heading;
        assert.ok(await expected.evaluate(el=>el===document.activeElement));
        assert.equal(await p.locator('#devices li').count(),0);
        assert.equal(await canvas.isVisible(),false);
        assert.deepEqual(await p.evaluate(()=>window.calls),{list:1,view:0,stop:0,input:0});
        if(expected!==refresh)await refresh.focus();
        await p.keyboard.press('Enter');
        await row.waitFor();
        assert.deepEqual(await p.evaluate(()=>window.calls),{list:2,view:0,stop:0,input:0});
        return;
      }
      let draft=null;
      if(scenario==='view-input'){
        await row.press('Enter');
        await input.waitFor();
        await input.fill('本机未发送草稿');
        draft=await input.elementHandle();
      }else await row.focus();
      if(scenario==='window-clear-focus-moved')await heading.evaluate(el=>{el.tabIndex=-1;el.focus();});
      if(scenario==='window-clear-hidden')await p.evaluate(()=>window.fixtureWindowVisibility(true));
      const cleared=scenario.startsWith('window-clear');
      await p.evaluate(reason=>window.nativeWindowReset(reason),cleared?'unavailable':'hidden');
      await status.getByText(cleared?'暂时无法核验账号与设备':'画面已清除',{exact:true}).waitFor();
      assert.equal(await row.count(),0);
      assert.equal(await canvas.isVisible(),false);
      if(draft)assert.equal(await draft.evaluate(el=>el.value),'');
      if(scenario==='window-clear-hidden'){
        await p.waitForFunction(()=>document.activeElement===document.body);
        await p.evaluate(()=>{window.fixtureWindowVisibility(false);window.nativeWindowReset('unavailable');});
      }else if(!cleared){
        await p.waitForFunction(()=>document.activeElement===document.body);
        if(scenario==='focus-moved')await heading.evaluate(el=>{el.tabIndex=-1;el.focus();});
        await p.evaluate(()=>window.nativeWindowReset('refresh'));
      }
      const moved=scenario.endsWith('focus-moved');
      const expected=moved?heading:refresh;
      assert.equal(await expected.evaluate(el=>el===document.activeElement),true,
        'native window restore lost the manual refresh focus or stole unrelated focus');
      const view=scenario==='view-input'?1:0;
      assert.deepEqual(await p.evaluate(()=>window.calls),{list:1,view,stop:0,input:0});
      if(moved)await refresh.focus();
      await p.keyboard.press('Enter');
      await row.waitFor();
      assert.deepEqual(await p.evaluate(()=>window.calls),{list:2,view,stop:0,input:0});
    }finally{await p.close();}
  });
});
