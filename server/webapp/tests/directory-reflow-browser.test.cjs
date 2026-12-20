'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const web=path.resolve(__dirname,'..');
const windows=path.resolve(web,'../../windows');
const origin='https://device-reflow.invalid';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json','.png':'image/png'};
const name='QFRemoteDesktop'.repeat(8), id='DEV-'+'AB1234567890'.repeat(7);
const device={name,id,platform:'Windows',online:true,busy:false};

test('long device labels and directory actions fit small windows',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [client,width] of [['web',280],['web',320],['web',390],['web',600],['web',785],['windows',320],['windows',481],['windows',621]]) await t.test(client+' '+width,async()=>{
    const p=await browser.newPage({viewport:{width,height:800},reducedMotion:'reduce'});
    const q=[];
    p.setDefaultTimeout(2500);
    if(client==='windows')await p.addInitScript(d=>{
      window.qfrProduct={
        list:async()=>({state:'directory',more:false,devices:[{...d,slot:'fixture',available:true}]}),
        pull:async()=>({state:'ended'}),
        view:async()=>{throw Error('unexpected view request');},stop:async()=>({state:'stopped'}),onReset:()=>{},
      };
    },device);
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin)return route.abort();
      if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
      if(u.pathname==='/license/api/qfcore/directory'){
        q.push('directory');
        return route.fulfill({headers:{'cache-control':'no-store'},json:{ok:true,schema:'qfr.product-session.v1',devices:[device],nextAfter:null}});
      }
      if(u.pathname.startsWith('/license/api/qfcore/')){q.push(u.pathname);return route.abort();}
      if(req.method()!=='GET')return route.abort();
      const root=client==='web'?web:windows;
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:mime[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await p.goto(origin+(client==='web'?'/index.html#devices':'/product-desktop.html'));
      const row=p.locator(client==='web'?'[data-qf-product-row]':'#devices>li');
      await row.waitFor();
      const m=await row.evaluate(el=>{
        const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,height:r.height,top:r.top,bottom:r.bottom};};
        return {
          doc:document.documentElement.scrollWidth,row:rect(el),
          title:rect(el.querySelector('.devtx,.device')),
          id:el.querySelector('.qf-device-id,code').textContent,
          status:rect(el.querySelector('.pill,.state')),
          buttons:[...el.querySelectorAll('button')].map(rect),
        };
      });
      assert.equal(m.id,id);
      assert.ok(m.doc<=width,JSON.stringify(m));
      assert.ok(m.title.width>=Math.min(130,m.row.width-32), 'device label squeezed: '+JSON.stringify(m));
      if(client==='web'&&width<=320){
        assert.ok(m.title.width>=m.row.width-2, 'status badge takes width away from the device name and ID: '+JSON.stringify(m));
        assert.ok(m.status.top>=m.title.bottom-.5, 'status must sit below the complete device identifier');
      }
      for(const button of m.buttons){
        assert.ok(button.height>=44,'touch target clipped: '+JSON.stringify(m));
        assert.ok(button.left>=m.row.left-.5&&button.right<=m.row.right+.5,'action overflows the device row: '+JSON.stringify(m));
      }
      for(const button of await row.getByRole('button').all()){
        await button.scrollIntoViewIfNeeded();
        assert.equal(await button.evaluate(el=>{
          const {left,top,width,height}=el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(left+width/2,top+height/2));
        }),true,'a fixed overlay hides the action after scrolling');
      }
      if(process.env.QFR_REFLOW_SHOTS)await row.screenshot({path:path.join(process.env.QFR_REFLOW_SHOTS,client+'-'+width+'.png')});
      assert.deepEqual(q,client==='web'?['directory']:[]);
    }finally{await p.close();}
  });
});
