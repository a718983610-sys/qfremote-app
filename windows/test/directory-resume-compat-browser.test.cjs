'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://renderer-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('a Windows bridge without Resume provides an honest manual refresh path',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const scenario of ['missing-resume','focus-moved','supported-resume']) await t.test(scenario,async()=>{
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
      window.calls={list:0,view:0,stop:0,input:0,resume:0};
      window.qfrProduct={
        onReset:fn=>{window.nativeWindowReset=fn;},
        list:async()=>{
          window.calls.list++;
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
      if(scenario==='supported-resume')window.qfrProduct.resume=async()=>{
        window.calls.resume++;
        return {state:'ended'};
      };
    },scenario);

    try {
      await p.goto(origin+'/product-desktop.html');
      const row=p.getByRole('button',{name:/只读查看 演示电脑/});
      const input=p.getByRole('textbox',{name:'远端文字输入'});
      const canvas=p.locator('canvas'), heading=p.locator('h1'), refresh=p.locator('#refresh');
      const status=p.locator('#status');
      await row.press('Enter');
      await input.waitFor();
      await input.fill('尚未发送的本机草稿');
      const draft=await input.elementHandle();
      await p.evaluate(()=>window.nativeWindowReset('hidden'));
      await status.getByText('画面已清除',{exact:true}).waitFor();
      await p.waitForFunction(()=>document.activeElement===document.body);
      if(scenario==='focus-moved')await heading.evaluate(el=>{el.tabIndex=-1;el.focus();});
      if(scenario!=='supported-resume'){
        await p.evaluate(()=>{
          window.waitingFlash=false;
          new MutationObserver(()=>{
            if(document.querySelector('#status').textContent==='正在等待首帧')window.waitingFlash=true;
          }).observe(document.querySelector('#status'),{childList:true,characterData:true,subtree:true});
        });
      }
      await p.evaluate(()=>window.nativeWindowReset('resume'));
      if(scenario==='supported-resume'){
        // The resumed attempt ended without a first frame; the earlier
        // frame was explicitly cleared when the window was hidden.
        await status.getByText('查看在首帧前已结束',{exact:true}).waitFor();
        assert.match(await p.locator('#detail').textContent(),/没有显示远程画面.*不会自动重试/);
        assert.deepEqual(await p.evaluate(()=>window.calls),{list:1,view:1,stop:0,input:0,resume:1});
      }else{
        assert.match(await status.innerText(),/当前版本无法自动恢复查看/);
        assert.equal(await p.getByRole('button',{name:'取消查看'}).isVisible(),false);
        assert.equal(await p.evaluate(()=>window.waitingFlash),false);
        const expected=scenario==='focus-moved'?heading:refresh;
        assert.equal(await expected.evaluate(el=>el===document.activeElement),true);
        assert.deepEqual(await p.evaluate(()=>window.calls),{list:1,view:1,stop:1,input:0,resume:0});
        if(scenario==='focus-moved')await refresh.focus();
        await p.keyboard.press('Enter');
        await row.waitFor();
        assert.deepEqual(await p.evaluate(()=>window.calls),{list:2,view:1,stop:1,input:0,resume:0});
      }
      assert.equal(await canvas.isVisible(),false);
      assert.equal(await draft.evaluate(el=>el.value),'');
    }finally{await p.close();}
  });
});
