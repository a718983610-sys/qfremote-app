'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://renderer-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('optional Windows controls fail without closing the verified view or claiming success',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const scenario of ['availability-rejected','send-rejected','send-acknowledged']) await t.test(scenario,async()=>{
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
      window.calls={list:0,view:0,stop:0,input:0,lookup:0};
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
          if(action==='availability'){
            window.calls.lookup++;
            if(scenario==='availability-rejected')throw Error('test: optional controls unavailable');
            return {state:'ready',actions:['key']};
          }
          window.calls.input++;
          if(scenario==='send-rejected')throw Error('test: no host acknowledgement');
          return {state:'applied'};
        },
      };
    },scenario);

    try {
      await p.goto(origin+'/product-desktop.html');
      const errors=[];
      p.on('pageerror',e=>errors.push(e.message));
      const row=p.getByRole('button',{name:/只读查看 演示电脑/});
      const input=p.getByRole('textbox',{name:'远端文字输入'});
      const canvas=p.locator('canvas'), status=p.locator('#status');
      await row.press('Enter');
      await p.waitForFunction(()=>window.calls.lookup>0);
      if(scenario==='availability-rejected'){
        await status.getByText(/正在只读查看|未能打开只读画面/).waitFor();
        assert.equal(await canvas.isVisible(),true,'failure of optional control closed the verified read-only view');
        assert.equal(await status.innerText(),'正在只读查看');
        assert.equal(await input.count(),0);
        assert.equal(await p.evaluate(()=>window.calls.stop),0);
      }else{
        await input.fill('测试夹具文本');
        await p.getByRole('button',{name:'发送文字'}).press('Enter');
        await p.waitForFunction(()=>window.calls.input===1);
        const sent=scenario==='send-acknowledged';
        await p.getByText(sent?'宿主已确认':'宿主未确认',{exact:true}).waitFor({timeout:1100});
        assert.equal(await input.inputValue(),sent?'':'测试夹具文本');
        assert.equal(await canvas.isVisible(),true);
        assert.equal(await p.evaluate(()=>window.calls.input),1,'no automatic resend');
      }
      assert.deepEqual(errors,[]);
      await p.getByRole('button',{name:'停止查看'}).press('Enter');
      await status.getByText('已停止查看',{exact:true}).waitFor();
      assert.equal(await canvas.isVisible(),false);
    }finally{await p.close();}
  });
});
