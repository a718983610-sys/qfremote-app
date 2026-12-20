'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://ordinary-page-jump.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('directory keyboard jump reaches just the paging button without opening a device',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const scenario of ['long-narrow','long-wide','end','unsupported','empty-with-next']) await t.test(scenario,async()=>{
    const page=await browser.newPage({viewport:{width:scenario==='long-narrow'?320:960,height:480}});
    page.setDefaultTimeout(1800);
    const seen=[],faults=[];
    page.on('pageerror',e=>faults.push(e.message));
    await page.addInitScript(scenario=>{
      let online=true;
      Object.defineProperty(navigator,'onLine',{get:()=>online,configurable:true});
      window.reviewNetwork=value=>{online=value;window.dispatchEvent(new Event(value?'online':'offline'));};
      window.calls={list:0,next:0,view:0,stop:0};
      const rows=Array.from({length:32},(_,i)=>({
        id:'DEMO-'+String(i).padStart(2,'0'),name:'演示电脑 '+i,slot:'slot-'+i,
        platform:'Windows',available:true,online:true,busy:false,
      }));
      window.qfrProduct={
        list:async()=>{calls.list++;return {state:'directory',more:scenario!=='end',devices:scenario==='empty-with-next'?[]:rows};},
        view:async()=>{calls.view++;return {state:'unavailable'};},
        pull:async()=>({state:'ended'}),
        stop:async()=>{calls.stop++;return {state:'stopped'};},
        onReset:()=>{},
      };
      if(scenario!=='unsupported')qfrProduct.next=async()=>{
        calls.next++;
        if(scenario==='long-wide'&&calls.next===1)return {state:'directory-timeout'};
        return {state:'directory',more:false,devices:[{...rows[0],name:'已核对的下一页'}]};
      };
    },scenario);
    await page.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET'){seen.push(u.href);return route.abort();}
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try {
      await page.goto(origin+'/product-desktop.html');
      const jump=page.locator('#jump-to-next'),next=page.locator('#next'),refresh=page.locator('#refresh');
      await page.waitForFunction(()=>!document.getElementById('refresh').disabled);
      assert.equal(await jump.count(),1);
      if(scenario.startsWith('long')){
        assert.equal(await jump.evaluate(el=>el.hidden),false);
        await page.keyboard.press('Tab');
        assert.ok(await refresh.evaluate(el=>document.activeElement===el));
        await page.keyboard.press('Tab');
        assert.ok(await jump.evaluate(el=>document.activeElement===el));
        const box=await jump.boundingBox();
        assert.ok(box.width>=44&&box.height>=44);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        // Activating the shortcut only moves focus; a separate Enter requests a page.
        await page.keyboard.press('Enter');
        assert.ok(await next.evaluate(el=>document.activeElement===el));
        assert.deepEqual(await page.evaluate(()=>calls),{list:1,next:0,view:0,stop:0});
        assert.equal(await page.locator('#devices li').count(),32);
        assert.equal(await page.locator('canvas').isVisible(),false);
        if(scenario==='long-narrow'){
          await refresh.focus();await page.keyboard.press('Tab');
          await page.evaluate(()=>window.reviewNetwork(false));
          assert.equal(await jump.isVisible(),false);
          await page.evaluate(()=>window.reviewNetwork(true));
          await page.locator('#status').getByText('网络已恢复',{exact:true}).waitFor();
          assert.ok(await refresh.evaluate(el=>document.activeElement===el));
          assert.deepEqual(await page.evaluate(()=>calls),{list:1,next:0,view:0,stop:1});
        }else{
          await page.keyboard.press('Enter');
          await page.locator('#status').getByText('下一页加载超时',{exact:true}).waitFor();
          assert.equal(await jump.evaluate(el=>el.hidden),false);
          assert.ok(await next.evaluate(el=>document.activeElement===el));
          await page.keyboard.press('Enter');
          await page.getByText('已核对的下一页',{exact:true}).waitFor();
          assert.equal(await jump.isVisible(),false);
          assert.deepEqual(await page.evaluate(()=>calls),{list:1,next:2,view:0,stop:0});
          const back=page.locator('#directory-top');
          await back.press('Enter',{timeout:1400});
          assert.ok(await refresh.evaluate(el=>document.activeElement===el));
          assert.deepEqual(await page.evaluate(()=>calls),{list:1,next:2,view:0,stop:0});
        }
      }else{
        assert.equal(await jump.isVisible(),false);
        assert.equal(await next.isVisible(),scenario==='empty-with-next');
        assert.deepEqual(await page.evaluate(()=>calls),{list:1,next:0,view:0,stop:0});
      }
      assert.deepEqual(faults,[]);
      assert.deepEqual(seen,[]);
    } finally {await page.close();}
  });
});
