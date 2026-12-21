'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WINDOWS_ROOT||path.join(__dirname,'..'));
const origin='https://ordinary-page-timeout.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('pagination distinguishes retained rows from an unconfirmed directory',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const mode of ['offline-or-busy','offline-same-name','empty-page','mixed','missing-frame-interface','not-confirmed','focus-moved','offline-pending','no-bridge-reply','manual-stop','escape-stop']) await t.test(mode,async()=>{
    const page=await browser.newPage({viewport:{width:mode==='empty-page'?320:420,height:620}});
    page.setDefaultTimeout(2300);
    if(mode==='no-bridge-reply')await page.clock.install();
    const errors=[],external=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(mode=>{
      const calls=window.calls={list:0,next:0,view:0,stop:0};
      let online=true;
      Object.defineProperty(navigator,'onLine',{get:()=>online,configurable:true});
      window.fixtureNetwork=value=>{online=value;window.dispatchEvent(new Event(value?'online':'offline'));};
      const a={name:'演示甲',id:'DEMO-A',slot:'A',available:true,online:true,busy:false,platform:'Windows'};
      const b={...a,name:'演示乙',id:'DEMO-B',slot:'B'};
      const c={...a,name:'下一页演示',id:'DEMO-C',slot:'C'};
      const rows=mode==='offline-same-name'?
        [{...a,online:false},{...b,name:a.name,busy:true}]:mode==='empty-page'?[]:mode==='offline-or-busy'?
        [{...a,online:false},{...b,busy:true}]:[a,{...b,online:false}];
      window.qfrProduct={
        list:async()=>{calls.list++;return {state:'directory',more:true,devices:rows};},
        next:async()=>{
          calls.next++;
          if(calls.next===1)await new Promise(resolve=>{window.finishPage=resolve;});
          if(mode==='no-bridge-reply'||mode==='manual-stop'||mode==='escape-stop')return {state:'directory',more:false,devices:[c]};
          return calls.next===1?{state:mode==='not-confirmed'?'unavailable':'directory-timeout'}:{state:'directory',more:false,devices:[c]};
        },
        view:async()=>{calls.view++;return {state:'unavailable'};},
        stop:async()=>{calls.stop++;return {state:'stopped'};},
        onReset:()=>{},
      };
      if(mode!=='missing-frame-interface')window.qfrProduct.pull=async()=>({state:'ended'});
    },mode);
    await page.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET'){external.push(u.pathname);return route.abort();}
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await page.goto(origin+'/product-desktop.html');
      const next=page.locator('#next'), detail=page.locator('#detail');
      await next.waitFor();
      const sameNameId=page.locator('#devices li').first().locator('summary');
      if(mode==='offline-same-name'){
        await sameNameId.press('Enter');
        assert.equal(await page.locator('#devices details[open] input').inputValue(),'DEMO-A');
      }
      await next.press('Enter');
      const status=page.locator('#status');
      await status.getByText('正在核对下一页',{exact:true}).waitFor();
      assert.equal(await next.isDisabled(),true);
      assert.match(await detail.innerText(),/保留当前设备列表.*核对编号.*暂不能打开画面/);
      const stopWaiting=page.getByRole('button',{name:'停止等待下一页',exact:true});
      if(mode!=='manual-stop')assert.equal(await stopWaiting.isVisible(),true);

      assert.ok(await status.evaluate(el=>el===document.activeElement),'waiting next page must keep a location for keyboard users');
      const independent=page.locator('h1');
      if(mode==='focus-moved')await independent.evaluate(el=>{el.tabIndex=-1;el.focus();});
      if(mode==='offline-pending'){
        await page.evaluate(()=>window.fixtureNetwork(false));
        await status.getByText('网络已断开',{exact:true}).waitFor();
        await page.evaluate(()=>window.finishPage());
        await page.evaluate(()=>window.fixtureNetwork(true));
        await status.getByText('网络已恢复',{exact:true}).waitFor();
        assert.ok(await page.locator('#refresh').evaluate(el=>el===document.activeElement));
        assert.deepEqual(await page.evaluate(()=>window.calls),{list:1,next:1,view:0,stop:1});
        assert.deepEqual(errors,[]);
        assert.deepEqual(external,[]);
        return;
      }
      if(mode==='manual-stop'||mode==='escape-stop'){
        if(mode==='escape-stop'){
          await independent.evaluate(el=>{el.tabIndex=-1;el.focus();});
          await page.keyboard.press('Escape');
          assert.equal(await status.textContent(),'正在核对下一页');
          await status.focus();
          await status.dispatchEvent('keydown',{key:'Escape',isComposing:true,bubbles:true});
          assert.equal(await status.textContent(),'正在核对下一页');
          await page.keyboard.press('Escape');
        } else await stopWaiting.press('Enter');
        await status.getByText('已停止等待下一页',{exact:true}).waitFor();
        assert.match(await detail.innerText(),/未能确认目录进度.*从第一页.*不会自动连接/);
        const refresh=page.getByRole('button',{name:'刷新设备',exact:true});
        assert.ok(await refresh.evaluate(el=>el===document.activeElement));
        assert.equal(await next.isHidden(),true);
        assert.equal(await page.locator('#devices li').count(),0);
        assert.deepEqual(await page.evaluate(()=>window.calls),{list:1,next:1,view:0,stop:0});
        await page.keyboard.press('Enter');
        await page.getByText('演示甲',{exact:true}).waitFor();
        await page.evaluate(async()=>{window.finishPage();await Promise.resolve();});
        assert.equal(await page.getByText('下一页演示',{exact:true}).count(),0);
        assert.deepEqual(await page.evaluate(()=>window.calls),{list:2,next:1,view:0,stop:0});
        assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
        return;
      }
      if(mode==='no-bridge-reply'){
        await page.clock.fastForward(12500);
        await status.getByText('等待下一页超时',{exact:true}).waitFor();
        assert.match(await detail.innerText(),/未能确认目录进度.*从第一页/);
        const refresh=page.locator('#refresh');
        assert.ok(await refresh.evaluate(el=>el===document.activeElement));
        assert.equal(await next.isHidden(),true);
        assert.equal(await page.locator('#devices li').count(),0);
        await page.keyboard.press('Enter');
        await page.getByText('演示甲',{exact:true}).waitFor();
        await page.evaluate(async()=>{window.finishPage();await Promise.resolve();});
        assert.equal(await page.getByText('下一页演示',{exact:true}).count(),0);
        assert.equal(await page.locator('canvas').isVisible(),false);
        assert.deepEqual(await page.evaluate(()=>window.calls),{list:2,next:1,view:0,stop:0});
        assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
        return;
      }
      await page.evaluate(()=>window.finishPage());
      if(mode==='not-confirmed'){
        await page.locator('#status').getByText('未能核验下一页设备',{exact:true}).waitFor();
        assert.match(await detail.innerText(),/设备暂不显示，不代表已被删除或解绑.*刷新设备.*第一页/s);
        const refresh=page.getByRole('button',{name:'刷新设备',exact:true});
        assert.equal(await refresh.getAttribute('aria-describedby'),'detail');
        assert.ok(await refresh.evaluate(el=>document.activeElement===el));
        assert.equal(await page.locator('#devices li').count(),0);
        assert.equal(await next.isVisible(),false);
        assert.deepEqual(await page.evaluate(()=>window.calls),{list:1,next:1,view:0,stop:0});
        await page.keyboard.press('Enter');
        await page.getByText('演示甲',{exact:true}).waitFor();
        assert.deepEqual(await page.evaluate(()=>window.calls),{list:2,next:1,view:0,stop:0});
        assert.equal(await refresh.getAttribute('aria-describedby'),null);
        assert.deepEqual(errors,[]);
        assert.deepEqual(external,[]);
        return;
      }
      await page.locator('#status').getByText('下一页加载超时',{exact:true}).waitFor();
      const text=await detail.innerText();
      assert.equal(text, ['mixed','focus-moved'].includes(mode)?
        '当前页已可查看的设备仍可选择。可点“下一页”重试。':
        '当前页没有可查看的设备。可点“下一页”重试。');
      assert.equal(await next.getAttribute('aria-describedby'),'detail');
      assert.ok(await (mode==='focus-moved'?independent:next).evaluate(el=>document.activeElement===el));
      if(mode==='focus-moved')await next.focus();
      assert.equal(await page.locator('#devices').getByRole('button',{name:/^只读查看/}).evaluateAll(buttons=>buttons.filter(button=>!button.disabled).length),['mixed','focus-moved'].includes(mode)?1:0);
      if(mode==='offline-same-name'){
        await page.getByRole('button',{name:/收起编号.*DEMO-A/}).press('Enter');
        assert.equal(await sameNameId.evaluate(el=>document.activeElement===el && !el.parentElement.open),true);
        await next.focus();
      }
      assert.equal(await page.locator('#devices li').count(),mode==='empty-page'?0:2);
      assert.deepEqual(await page.evaluate(()=>window.calls),{list:1,next:1,view:0,stop:0});
      await page.keyboard.press('Enter');
      await page.getByText('下一页演示',{exact:true}).waitFor();
      assert.equal(await next.isVisible(),false);
      assert.equal(await next.getAttribute('aria-describedby'),null);
      assert.equal(await page.locator('canvas').isVisible(),false);
      assert.deepEqual(await page.evaluate(()=>window.calls),{list:1,next:2,view:0,stop:0});
      assert.deepEqual(errors,[]);
      assert.deepEqual(external,[]);
    }finally{await page.close();}
  });
});
