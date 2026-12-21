'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WINDOWS_ROOT||path.join(__dirname,'..'));
const origin='https://renderer-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('a Windows view returns keyboard users from removed input to manual retry',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const scenario of ['no-frame','ended-before-frame','ended','failure','escape','offline','focus-moved']) await t.test(scenario,async()=>{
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
    await p.addInitScript(scenario=>{
      window.calls={list:0,view:0,stop:0,input:0};
      let online=true;
      Object.defineProperty(navigator,'onLine',{get:()=>online,configurable:true});
      window.reviewNetwork=value=>{
        online=value;
        window.dispatchEvent(new Event(value?'online':'offline'));
      };
      window.qfrProduct={
        onReset:()=>{},
        list:async()=>{
          window.calls.list++;
          return {state:'directory',more:false,devices:[{
            name:'演示电脑',id:'DEMO-01',slot:'demo',platform:'Windows',available:true,online:true,busy:false
          }]};
        },
        view:async()=>{
          window.calls.view++;
          if(scenario==='no-frame')return {state:'unavailable'};
          if(scenario==='ended-before-frame')return {state:'ended'};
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
    },scenario);

    try {
      await p.goto(origin+'/product-desktop.html');
      await p.getByRole('button',{name:/只读查看 演示电脑/}).press('Enter');
      const input=p.getByRole('textbox',{name:'远端文字输入'});
      const canvas=p.locator('canvas'), heading=p.locator('h1'), refresh=p.locator('#refresh');
      const status=p.locator('#status');
      if(scenario==='no-frame'||scenario==='ended-before-frame'){
        const ended=scenario==='ended-before-frame';
        await status.getByText(ended?'查看在首帧前已结束':'未能打开只读画面',{exact:true}).waitFor();
        assert.match(await p.locator('#detail').innerText(),/没有显示远程画面.*不会自动重试.*「刷新设备」.*手动重新选择/s);
        assert.equal(await p.locator('#view-wait-note').isVisible(),false);
        assert.equal(await canvas.isVisible(),false);
        assert.equal(await input.count(),0);
        assert.ok(await refresh.evaluate(el=>el===document.activeElement));
        assert.deepEqual(await p.evaluate(()=>window.calls),{list:1,view:1,stop:0,input:0});
        await p.keyboard.press('Enter');
        await p.getByRole('button',{name:/只读查看 演示电脑/}).waitFor();
        assert.deepEqual(await p.evaluate(()=>window.calls),{list:2,view:1,stop:0,input:0});
        return;
      }
      await input.waitFor();
      assert.equal(await p.locator('#view-wait-note').isVisible(),false);
      assert.ok(!(await p.locator('#stop').getAttribute('aria-describedby')).includes('view-wait-note'));
      await input.fill('本机测试草稿');
      const draft=await input.elementHandle();
      await p.waitForFunction(()=>typeof window.finishView==='function');
      if(scenario==='focus-moved')await heading.evaluate(el=>{el.tabIndex=-1;el.focus();});
      if(scenario==='escape'){
        await p.keyboard.press('Escape');
        await status.getByText('已停止查看',{exact:true}).waitFor();
        assert.match(await p.locator('#detail').innerText(),/不会撤销设备授权/);
      }else if(scenario==='offline'){
        await p.evaluate(()=>window.reviewNetwork(false));
        await status.getByText('网络已断开',{exact:true}).waitFor();
        assert.equal(await refresh.isDisabled(),true);
        await p.waitForFunction(()=>document.activeElement===document.body);
        await p.evaluate(()=>window.reviewNetwork(true));
        await status.getByText('网络已恢复',{exact:true}).waitFor();
      }else{
        await p.evaluate(state=>window.finishView(state),scenario==='ended'?'ended':'unavailable');
        await status.getByText(scenario==='ended'?'本次查看已结束':'远程画面已关闭',{exact:true}).waitFor();
        if(scenario==='ended'){
          assert.match(await p.locator('#detail').innerText(),/本机已清除画面.*不会自动重试.*「刷新设备」.*手动重新选择/s);
        }else{
          assert.match(await p.locator('#detail').innerText(),/本机已清除画面.*不会自动重试.*「刷新设备」.*手动重新选择/s);
          assert.doesNotMatch(await p.locator('#detail').innerText(),/没有显示远程画面/);
        }
      }
      await input.waitFor({state:'detached'});
      assert.equal(await draft.evaluate(el=>el.value),'');
      assert.equal(await canvas.isVisible(),false);
      const stop=scenario==='escape'||scenario==='offline'?1:0;
      assert.deepEqual(await p.evaluate(()=>window.calls),{list:1,view:1,stop,input:0});
      const expected=scenario==='focus-moved'?heading:refresh;
      assert.equal(await expected.evaluate(el=>el===document.activeElement),true,
        'manual retry focus lost, or unrelated focus was stolen');
      assert.equal(await refresh.getAttribute('aria-describedby'), 'status detail');
      if(scenario==='focus-moved')await refresh.focus();
      await p.keyboard.press('Enter');
      await p.getByRole('button',{name:/只读查看 演示电脑/}).waitFor();
      assert.equal(await refresh.getAttribute('aria-describedby'),null);
      assert.deepEqual(await p.evaluate(()=>window.calls),{list:2,view:1,stop,input:0});
    }finally{await p.close();}
  });
});
