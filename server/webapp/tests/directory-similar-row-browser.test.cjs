'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const web=path.resolve(__dirname,'..'), windows=path.resolve(web,'../../windows');
const origin='https://similar-device-review.invalid';
const type={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};
const devices=['Office PC','ＯＦＦＩＣＥ　ＰＣ','Home PC'].map((name,i)=>({
  id:'PC-'+(i+1)+(i===1?'-'+'AB2019'.repeat(10):''),name,platform:'Windows',online:true,busy:false,
}));
test('only ambiguous device rows identify which device number must be checked',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const client of ['Web','Windows'])await t.test(client,async()=>{
    const p=await browser.newPage({viewport:{width:320,height:720}});
    p.setDefaultTimeout(2600);
    const calls=[];
    if(client==='Windows')await p.addInitScript(devices=>{
      window.views=0;
      window.qfrProduct={
        list:async()=>({state:'directory',more:false,devices:devices.map(d=>({...d,slot:d.id,available:true}))}),
        pull:async()=>({state:'ended'}),
        view:async()=>{window.views++;return {state:'ended'};},
        stop:async()=>({state:'stopped'}),onReset:()=>{},
      };
    },devices);
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin)return route.abort();
      if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
      if(u.pathname==='/license/api/qfcore/directory'){
        calls.push(u.pathname);
        return route.fulfill({headers:{'cache-control':'no-store'},json:{ok:true,schema:'qfr.product-session.v1',devices,nextAfter:null}});
      }
      if(u.pathname.startsWith('/license/api/qfcore/')){calls.push(u.pathname);return route.abort();}
      if(req.method()!=='GET')return route.abort();
      const root=client==='Web'?web:windows;
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:type[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try {
      await p.goto(origin+(client==='Web'?'/index.html#devices':'/product-desktop.html'));
      const rows=p.locator(client==='Web'?'[data-qf-product-row]':'#devices>li');
      await rows.last().waitFor();
      assert.equal(await rows.count(),3);
      for(let i=0;i<3;i++){
        const row=rows.nth(i), action=row.getByRole('button',{name:new RegExp('只读.*'+devices[i].id)});
        const note=row.locator('.qf-similar-device-note');
        assert.equal(await action.isEnabled(),true);
        assert.equal(await note.count(),i<2?1:0);
        if(i<2){
          assert.match(await note.innerText(),/名称相近.*设备编号/);
          assert.ok((await action.getAttribute('aria-describedby')).split(' ').includes(await note.getAttribute('id')));
          const evidence=row.getByText('核对或复制编号',{exact:true});
          await evidence.press('Enter',{timeout:1300});
          const id=row.getByRole('textbox',{name:'完整设备编号'});
          assert.equal(await id.inputValue(),devices[i].id);
          assert.equal(await id.evaluate(e=>e.readOnly&&e.dir==='ltr'),true);
          await id.focus();
          assert.equal(await id.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),devices[i].id);
          await evidence.press('Enter');
        } else assert.equal(await row.getByText('核对或复制编号',{exact:true}).count(),0);
      }
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.deepEqual(calls,client==='Web'?['/license/api/qfcore/directory']:[]);
      if(client==='Windows')assert.equal(await p.evaluate(()=>window.views),0);
    }finally{await p.close();}
  });
});
