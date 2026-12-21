'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const origin='https://directory-expiry.invalid';
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('expired directory clears rows and preserves keyboard ownership',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const scenario of ['keyboard refresh','moved to account','background initial check']) await t.test(scenario,async()=>{
    const p=await browser.newPage({viewport:{width:scenario==='moved to account'?390:1280,height:820}});
    p.setDefaultTimeout(3200);
    const requests=[];
    let release;
    const held=new Promise(resolve=>{release=resolve;});
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin)return route.abort();
      if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
      if(u.pathname==='/license/api/qfcore/directory'){
        requests.push(req.method()+' directory');
        if(requests.length===1&&scenario!=='background initial check')return route.fulfill({headers:{'cache-control':'no-store'},json:{ok:true,schema:'qfr.product-session.v1',devices:[{id:'DEMO-1',name:'演示电脑',platform:'Windows',online:true,busy:false},{id:'DEMO-2',name:'备用电脑',platform:'Windows',online:false,busy:false}],nextAfter:null}});
        await held;
        return route.fulfill({status:401,headers:{'cache-control':'no-store'},json:{ok:false,code:'UNAUTHENTICATED'}});
      }
      if(u.pathname.startsWith('/license/api/qfcore/')){requests.push(u.pathname);return route.abort();}
      if(req.method()!=='GET')return route.abort();
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await p.goto(origin+'/index.html#devices');
      const panel=p.locator('#qfProductDirectory'), status=panel.locator('#qfProductStatus');
      const rows=panel.locator('[data-qf-product-row]');
      const refresh=panel.locator('#qfProductRefresh'), account=p.locator('#acctChip');
      const active=el=>el===document.activeElement;
      if(scenario!=='background initial check'){
        await rows.first().waitFor();
        const verified = panel.getByRole('list',{name:'已核对的设备'});
        assert.equal(await verified.count(),1,'assistive technology has no named device list');
        const items=verified.getByRole('listitem');
        assert.equal(await items.count(),2);
        assert.match(await items.nth(0).innerText(),/演示电脑.*DEMO-1/s);
        assert.match(await items.nth(1).innerText(),/备用电脑.*DEMO-2.*离线/s);
        await refresh.press('Enter');
      }
      await status.getByText(/正在核对设备目录/).waitFor();
      if(scenario==='moved to account')await account.focus();
      release();
      await status.getByText(/登录状态已失效/).waitFor();
      assert.match(await status.innerText(),/登录核对通过前，此页不会显示设备目录；这不代表设备已被删除或解绑/);
      const retry=panel.getByRole('button',{name:'重新检查登录'});
      assert.equal(await retry.isVisible(),true);
      assert.equal(await refresh.isVisible(),false);
      assert.equal(await rows.count(),0);
      assert.equal(await panel.getByRole('list',{name:'已核对的设备'}).count(),0,'expired rows cannot remain a named list');
      assert.equal(await panel.locator('#qfProductCanvas').isVisible(),false);
      if(scenario==='keyboard refresh'){
        assert.equal(await status.evaluate(active),true,'keyboard refresh needs the expiry announcement');
        await p.keyboard.press('Tab');
        assert.equal(await retry.evaluate(active),true);
      }else if(scenario==='moved to account'){
        assert.equal(await account.evaluate(active),true,'expired directory stole previously moved account focus');
      }else{
        assert.equal(await p.evaluate(()=>document.activeElement===document.body),true,'automatic directory lookup moved keyboard focus');
      }
      assert.deepEqual(requests,Array(scenario==='background initial check'?1:2).fill('POST directory'));
    }finally{release();await p.close();}
  });
});

test('a late QFCore directory result cannot replace the current account directory',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const outcome of ['old response succeeds','old response fails'])await t.test(outcome,async()=>{
    const p=await browser.newPage({viewport:{width:390,height:820}});
    p.setDefaultTimeout(3500);
    let account='fixture-old', release, observed=0;
    const holdOld=new Promise(resolve=>{release=resolve;});
    const requested=[];
    const rowsFor=(id,name)=>({ok:true,schema:'qfr.product-session.v1',
      devices:[{id,name,platform:'Windows',online:true,busy:false}],nextAfter:null});
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin)return route.abort();
      if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:account,
        hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:account,devices:[]}});
      if(u.pathname==='/license/api/qfcore/directory'){
        requested.push(account);
        if(account==='fixture-old'){
          await holdOld;
          try {
            if(outcome==='old response fails')await route.abort();
            else await route.fulfill({headers:{'cache-control':'no-store'},json:rowsFor('DEMO-OLD','原账号电脑')});
          }catch{ /* the browser can already have cancelled the old request */ }
          finally{observed++;}
          return;
        }
        return route.fulfill({headers:{'cache-control':'no-store'},json:rowsFor('DEMO-NEW','当前账号电脑')});
      }
      if(req.method()!=='GET')return route.abort();
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try {
      await p.goto(origin+'/index.html#devices');
      const panel=p.locator('#qfProductDirectory');
      await panel.locator('#qfProductStatus').getByText(/正在核对设备目录/).waitFor();
      assert.deepEqual(requested,['fixture-old']);
      account='fixture-new';
      assert.ok(await p.evaluate(()=>checkSessionInner(true)));
      await panel.getByText('当前账号电脑',{exact:true}).waitFor();
      release();
      for(let tries=0;observed===0&&tries<25;tries++)await p.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));
      assert.equal(observed,1,'the retired request fixture settled');
      assert.deepEqual(requested,['fixture-old','fixture-new']);
      assert.equal(await panel.getByText('原账号电脑',{exact:true}).count(),0);
      assert.equal(await panel.getByText('当前账号电脑',{exact:true}).count(),1);
      assert.equal(await panel.locator('#qfProductCanvas').isVisible(),false);
    }finally{release();await p.close();}
  });
});
