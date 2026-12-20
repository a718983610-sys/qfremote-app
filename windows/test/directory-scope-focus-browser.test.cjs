'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://renderer-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('revoking Windows input returns focus only from a control that disappears',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const scenario of ['input','canvas','copy-removed','copy-retained','heading']) await t.test(scenario,async()=>{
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
    await p.addInitScript(()=>{
      window.calls={view:0,stop:0,input:0};
      window.scope=['key','copy'];
      window.qfrProduct={
        onReset:()=>{},
        list:async()=>({state:'directory',more:false,devices:[{
          name:'演示电脑',id:'DEMO-01',slot:'demo',platform:'Windows',available:true,online:true,busy:false
        }]}),
        view:async()=>{
          window.calls.view++;
          return {state:'frame',width:2,height:2,pixels:new Uint8Array(16).fill(255),id:'DEMO-01',turn:'fixture'};
        },
        pull:()=>new Promise(()=>{}),
        stop:async()=>{window.calls.stop++;return {state:'stopped'};},
        touch:async action=>{
          if(action==='availability')return {state:'ready',actions:window.scope};
          window.calls.input++;
          return {state:'unavailable'};
        },
      };
    });

    try {
      await p.goto(origin+'/product-desktop.html');
      await p.getByRole('button',{name:/只读查看 演示电脑/}).press('Enter');
      const input=p.getByRole('textbox',{name:'远端文字输入'});
      const copy=p.getByRole('button',{name:'复制电脑文本'});
      const stop=p.getByRole('button',{name:'停止查看'});
      const canvas=p.locator('canvas'), heading=p.locator('h1');
      await input.waitFor();
      await input.fill('仅在本机的未发送草稿');
      const draft=await input.elementHandle();
      if(scenario==='input')await input.focus();
      if(scenario==='canvas')await canvas.focus();
      if(scenario.startsWith('copy-'))await copy.focus();
      if(scenario==='heading')await heading.evaluate(el=>{el.tabIndex=-1;el.focus();});
      await p.evaluate(keepCopy=>{window.scope=keepCopy?['copy']:[];},scenario==='copy-retained');
      await input.waitFor({state:'detached'});
      assert.equal(await draft.evaluate(el=>el.value),'','revoked draft retained local text');
      assert.equal(await canvas.isVisible(),true);
      const expected=scenario==='heading'?heading:scenario==='copy-retained'?copy:stop;
      assert.equal(await expected.evaluate(el=>el===document.activeElement),true,
        'focus should move only from a control that lost permission');
      assert.deepEqual(await p.evaluate(()=>window.calls),{view:1,stop:0,input:0});
      await stop.focus();
      await p.keyboard.press('Enter');
      await p.locator('#status').getByText('已停止查看',{exact:true}).waitFor();
      assert.equal(await p.locator('#refresh').evaluate(el=>el===document.activeElement),true);
      assert.deepEqual(await p.evaluate(()=>window.calls),{view:1,stop:1,input:0});
    }finally{await p.close();}
  });
});
