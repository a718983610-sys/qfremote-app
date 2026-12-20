'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://renderer-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('Windows explains a slow host receipt without risking a duplicate write',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const scenario of ['late-success','late-unconfirmed','stop-before-hint']) await t.test(scenario,async()=>{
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
    await p.clock.install();
    await p.addInitScript(()=>{
      window.calls={list:0,view:0,stop:0,input:0,lookup:0};
      window.controls=[];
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
          if(action==='availability')return {state:'ready',actions:['key','paste']};
          window.calls.input++;
          window.controls.push(action);
          if(window.calls.input===1)return new Promise(resolve=>{window.acknowledge=state=>resolve({state});});
          return {state:'applied'};
        },
      };
    });

    try {
      await p.goto(origin+'/product-desktop.html');
      const errors=[];
      p.on('pageerror',e=>errors.push(e.message));
      const row=p.getByRole('button',{name:/只读查看 演示电脑/});
      const input=p.getByRole('textbox',{name:'远端文字输入'});
      const canvas=p.locator('canvas'), status=p.locator('#status');
      await row.press('Enter');
      const send=p.getByRole('button',{name:'发送文字'});
      await input.fill('演示草稿');
      const paste=p.getByRole('button',{name:'粘贴到电脑'});
      await send.press('Enter');
      await p.waitForFunction(()=>typeof window.acknowledge==='function');
      const stop=p.getByRole('button',{name:'停止查看'});
      if(scenario==='stop-before-hint'){
        await stop.press('Enter');
        await status.getByText('已停止查看',{exact:true}).waitFor();
        await p.clock.fastForward(5100);
        await p.evaluate(()=>window.acknowledge('applied'));
        assert.equal(await p.getByText(/仍未收到宿主回执/).count(),0);
        assert.equal(await canvas.isVisible(),false);
        assert.deepEqual(await p.evaluate(()=>window.controls),['key']);
        return;
      }
      await p.clock.fastForward(5100);
      assert.equal(await p.getByText(/仍未收到宿主回执/).isVisible(),true,
        'waiting UI gives no safe next step after a slow host reply');
      assert.equal(await send.getAttribute('aria-disabled'),'true');
      assert.equal(await paste.getAttribute('aria-disabled'),'true');
      await paste.focus();
      await p.keyboard.press('Enter');
      assert.deepEqual(await p.evaluate(()=>window.controls),['key']);
      const success=scenario==='late-success';
      await p.evaluate(value=>window.acknowledge(value),success?'applied':'unavailable');
      await p.getByText(success?'宿主已确认':'宿主未确认',{exact:true}).waitFor();
      assert.equal(await input.inputValue(),success?'':'演示草稿');
      assert.equal(await send.getAttribute('aria-disabled'),null);
      assert.equal(await paste.getAttribute('aria-disabled'),null);
      assert.deepEqual(errors,[]);
      await p.getByRole('button',{name:'停止查看'}).press('Enter');
      await status.getByText('已停止查看',{exact:true}).waitFor();
      assert.equal(await canvas.isVisible(),false);
    }finally{await p.close();}
  });
});
