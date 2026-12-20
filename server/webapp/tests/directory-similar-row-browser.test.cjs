'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const web=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const windows=path.resolve(process.env.QFR_WINDOWS_ROOT||path.join(__dirname,'../../../windows'));
const origin='https://similar-device-review.invalid';
const type={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};
const devices=['Office PC','ＯＦＦＩＣＥ　ＰＣ','Home PC'].map((name,i)=>({
  id:'PC-'+(i+1)+(i===1?'-'+'AB2019'.repeat(10):''),name,platform:'Windows',online:true,busy:false,
}));
test('only ambiguous device rows identify which device number must be checked',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [client,legacy] of [['Web',false],['Windows',false],['Windows',true]])await t.test(client+(legacy?' no frame reader':''),async()=>{
    const p=await browser.newPage({viewport:{width:320,height:720}});
    p.setDefaultTimeout(2600);
    const calls=[];
    const accessibility=await p.context().newCDPSession(p);
    await p.addInitScript(()=>{
      window.reviewCopyWrites=0;
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{window.reviewCopyWrites++;}}});
    });
    if(client==='Windows')await p.addInitScript(({devices,legacy})=>{
      window.views=0;
      window.qfrProduct={
        list:async()=>({state:'directory',more:false,devices:devices.map(d=>({...d,slot:d.id,available:true}))}),
        ...(!legacy?{pull:async()=>({state:'ended'})}:{}),
        view:async()=>{window.views++;return {state:'ended'};},
        stop:async()=>({state:'stopped'}),onReset:()=>{},
      };
    },{devices,legacy});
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
      const status=p.locator(client==='Web'?'#qfProductStatus':'#detail');
      assert.match(await status.innerText(),/核对完整设备编号.*不能只凭名称/);
      if(legacy)assert.match(await status.innerText(),/不能连续显示远程画面/);
      for(let i=0;i<3;i++){
        const row=rows.nth(i), action=row.getByRole('button',{name:new RegExp('只读.*'+devices[i].id)});
        const note=row.locator('.qf-similar-device-note');
        assert.equal(await action.isEnabled(),!legacy);
        assert.equal(await note.count(),i<2?1:0);
        if(i<2){
          assert.match(await note.innerText(),/名称相近.*设备编号/);
          assert.ok((await action.getAttribute('aria-describedby')).split(' ').includes(await note.getAttribute('id')));
          const label='核对或复制编号：'+devices[i].name+' · 设备编号：'+devices[i].id;
          const evidence=row.locator('summary');
          assert.equal(await evidence.innerText(),'核对或复制编号');
          assert.equal(await evidence.getAttribute('aria-label'),label,'duplicate rows need separately named disclosure controls');
          const {nodes}=await accessibility.send('Accessibility.getFullAXTree');
          const actionable=nodes.filter(n=>!n.ignored && n.name?.value===label &&
            n.properties?.some(prop=>prop.name==='expanded'));
          assert.equal(actionable.length,1,'Chromium must expose this named disclosure with its expanded state');
          assert.equal(actionable[0].properties.find(prop=>prop.name==='expanded').value.value,false);
          const closeLabel='收起编号：'+devices[i].name+' · 设备编号：'+devices[i].id;
          const close=row.getByRole('button',{name:closeLabel,exact:true});
          assert.equal(await close.count(),0,'collapsed details must not expose a close control');
          await evidence.press('Enter',{timeout:1300});
          assert.equal(await close.count(),1,'there must be a keyboard close control after the verified ID field');
          assert.ok((await close.boundingBox()).height>=44);
          const id=row.getByRole('textbox',{name:'完整设备编号'});
          assert.equal(await id.inputValue(),devices[i].id);
          const help=row.locator('.qf-similar-id-help');
          assert.equal(await help.count(),1,'expanded ID must describe how to copy it safely');
          assert.match(await help.innerText(),/手动复制.*不会连接.*不要公开分享/);
          assert.equal(await id.getAttribute('aria-describedby'),await help.getAttribute('id'));
          assert.equal(await id.evaluate(e=>e.readOnly&&e.dir==='ltr'),true);
          await p.keyboard.press('Tab');
          assert.ok(await id.evaluate(el=>el===document.activeElement),'expanded verification field comes next in keyboard order');
          assert.equal(await id.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),devices[i].id);
          await p.keyboard.press('Tab');
          assert.ok(await close.evaluate(el=>el===document.activeElement),'Tab from full ID should reach Close');
          await p.keyboard.press('Enter');
          assert.equal(await id.isVisible(),false);
          assert.equal(await close.count(),0);
          assert.ok(await evidence.evaluate(el=>el===document.activeElement),'closing returns focus to the same row');
        } else assert.equal(await row.getByText('核对或复制编号',{exact:true}).count(),0);
      }
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.equal(await p.evaluate(()=>window.reviewCopyWrites),0);
      assert.deepEqual(calls,client==='Web'?['/license/api/qfcore/directory']:[]);
      if(client==='Windows')assert.equal(await p.evaluate(()=>window.views),0);
    }finally{await p.close();}
  });
});
