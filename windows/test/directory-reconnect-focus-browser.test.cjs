'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QF_WIN_ROOT || path.join(__dirname,'..'));
const origin='https://directory-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('read-only directory restores keyboard recovery without starting a connection',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [entry,width,move] of [['row',420,false],['next',960,false],['pending',420,false],['pending',960,true]])
    await t.test(entry+' '+width+'px user moves='+move,async()=>{
      const p=await browser.newPage({viewport:{width,height:720},reducedMotion:'reduce'});
      p.setDefaultTimeout(2200);
      await p.route('**/*',async route=>{
        const u=new URL(route.request().url());
        if(u.origin!==origin||route.request().method()!=='GET')return route.abort();
        const file=path.resolve(root,'.'+u.pathname);
        if(!file.startsWith(root+path.sep))return route.abort();
        try{return await route.fulfill({body:await fs.readFile(file),contentType:types[path.extname(file)]});}
        catch{return route.fulfill({status:404,body:''});}
      });
      await p.addInitScript(()=>{
        let connected=true;
        Object.defineProperty(navigator,'onLine',{get:()=>connected,configurable:true});
        window.simulateNetwork=value=>{
          connected=value;window.dispatchEvent(new Event(value?'online':'offline'));
        };
        const counts=window.counts={lists:0,nexts:0,views:0,stops:0};
        const fixture={state:'directory',more:true,devices:[{name:'演示电脑',id:'demo-1',platform:'Windows',slot:'slot-1',available:true,online:true,busy:false}]};
        window.qfrProduct={
          list:async()=>{counts.lists++; return fixture;},
          next:()=>{counts.nexts++;return new Promise(resolve=>{window.finishDirectory=()=>resolve(fixture);});},
          view:async()=>{counts.views++;return {state:'unavailable'};},
          pull:async()=>({state:'ended'}),
          stop:async()=>{counts.stops++;return {state:'stopped'};},
          onReset:()=>{},
        };
      });
      try{
        await p.goto(origin+'/product-desktop.html');
        const row=p.getByRole('button',{name:/只读查看 演示电脑/}),next=p.locator('#next'),refresh=p.locator('#refresh'),heading=p.locator('h1');
        await row.waitFor();
        await (entry==='row'?row:next).focus();
        if(entry==='pending'){
          await p.keyboard.press('Enter');
          await p.waitForFunction(()=>window.counts.nexts===1);
        }
        await p.evaluate(()=>window.simulateNetwork(false));
        assert.equal(await refresh.isDisabled(),true);
        assert.match(await p.locator('#detail').innerText(),/设备目录暂不显示，不代表设备已删除或解绑/);
        assert.equal(await row.count(),0);
        assert.equal(await p.locator('#status').evaluate(el=>el===document.activeElement),true,
          'disconnect must put lost directory focus on the offline status');
        assert.deepEqual(await p.evaluate(()=>window.counts),{lists:1,nexts:entry==='pending'?1:0,views:0,stops:1});
        if(move)await heading.evaluate(el=>{el.tabIndex=-1;el.focus();});
        await p.evaluate(()=>{window.simulateNetwork(true);window.finishDirectory?.();});
        await p.locator('#status').filter({hasText:'网络已恢复'}).waitFor();
        assert.match(await p.locator('#detail').innerText(),/远程服务仍未核对.*「刷新设备」.*不会自动连接或恢复旧画面/s);
        const expected=move?heading:refresh;
        assert.equal(await expected.evaluate(el=>el===document.activeElement),true,'lost retry focus or stole focus after reconnect');
        assert.equal(await row.count(),0,'late page must not repopulate the old listing');
        assert.deepEqual(await p.evaluate(()=>window.counts),{lists:1,nexts:entry==='pending'?1:0,views:0,stops:1});
        if(entry==='pending'&&!move&&process.env.QF_DIRECTORY_RECONNECT_SHOT)
          await p.screenshot({path:process.env.QF_DIRECTORY_RECONNECT_SHOT});
        if(move)await refresh.focus();
        await p.keyboard.press('Enter');
        await row.waitFor();
        assert.equal(await p.evaluate(()=>window.counts.views),0);
        assert.equal(await p.evaluate(()=>window.counts.lists),2);
      }finally{await p.close();}
    });
});
