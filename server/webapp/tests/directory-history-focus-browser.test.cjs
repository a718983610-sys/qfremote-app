'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://directory-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('returning to a cached directory restores manual retry focus after interrupted directory checks',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [scenario,width] of [['pending',390],['moved',1280],['nonpersisted',390],
    ['first-stop',390],['first-moved',1280],['first-unowned',390]])
    await t.test(scenario+' '+width+'px',async()=>{
      const p=await browser.newPage({viewport:{width,height:820}});
      p.setDefaultTimeout(4500);
      const calls=[];
      const first=scenario.startsWith('first-');
      const delayedCall=first?1:2;
      let releasePending;
      const pending=new Promise(resolve=>releasePending=resolve);
      await p.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin)return route.abort();
        if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
        if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
        if(u.pathname==='/license/api/qfcore/directory'){
          calls.push(req.postDataJSON());
          const n=calls.length;
          if(n===delayedCall)await pending;
          const oldPage=n===delayedCall;
          const devices=Array.from({length:oldPage?1:32},(_,i)=>({
            id:oldPage?'DEMO-99':'DEMO-'+String(i).padStart(2,'0'),
            name:oldPage?'旧分页设备':i===0?'演示电脑':'设备 '+i,
            platform:'Windows',online:true,busy:false
          }));
          return route.fulfill({headers:{'cache-control':'no-store'},
            json:{ok:true,schema:'qfr.product-session.v1',devices,nextAfter:oldPage?null:'DEMO-31'}}).catch(e=>{if(n!==delayedCall)throw e;});
        }
        if(u.pathname.startsWith('/license/api/qfcore/')){calls.push(u.pathname);return route.abort();}
        if(req.method()!=='GET')return route.abort();
        const f=path.resolve(root,'.'+u.pathname);
        if(!f.startsWith(root+path.sep))return route.abort();
        try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
        catch{return route.fulfill({status:404,body:''});}
      });
      const row=p.locator('[data-qf-product-row]');
      const refresh=p.locator('#qfProductRefresh'),next=p.locator('#qfProductNext');
      const independent=p.locator('#acctChip');
      try{
        await p.goto(origin+'/index.html#devices');
        if(first){
          const stop=p.getByRole('button',{name:'停止等待设备目录',exact:true});
          await stop.waitFor();
          await p.waitForFunction(()=>document.querySelector('#qfProductStatus')?.textContent.includes('正在核对设备目录'));
          if(scenario!=='first-unowned')await stop.focus();
          await p.waitForRequest(req=>new URL(req.url()).pathname==='/license/api/qfcore/directory',{timeout:500}).catch(()=>{
            assert.equal(calls.length,1,'the first directory request must be in flight');
          });
        }else{
          await row.first().waitFor();
          await next.press('Enter');
          await p.getByText(/正在核对下一页/).waitFor();
          await p.waitForFunction(()=>document.activeElement===document.querySelector('#qfProductStatus'));
        }
        const persisted=scenario!=='nonpersisted';
        await p.evaluate(persisted=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted})),persisted);
        await p.getByText(first?/未完成的设备目录核对已取消/:/未完成的翻页已取消/).waitFor({timeout:1600});
        assert.equal(await row.count(),0);
        if(scenario==='moved'||scenario==='first-moved')await independent.focus();
        await p.evaluate(persisted=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted})),persisted);
        releasePending();
        const expected=scenario.endsWith('moved')?independent :
          ['pending','first-stop'].includes(scenario)?refresh :
          scenario==='first-unowned'?p.locator('body'):p.locator('#qfProductStatus');
        assert.equal(await expected.evaluate(el=>el===document.activeElement),true,
          'cached navigation lost retry focus or stole unrelated focus');
        assert.equal(await row.count(),0);
        assert.equal(await p.locator('#qfProductCanvas').isVisible(),false);
        assert.deepEqual(calls,first?[{}]:[{}, {after:'DEMO-31'}]);
        if(expected!==refresh)await refresh.focus();
        await p.keyboard.press('Enter');
        await row.getByText('演示电脑',{exact:true}).waitFor();
        assert.deepEqual(calls,first?[{},{}]:[{}, {after:'DEMO-31'}, {}]);
      }finally{releasePending();await p.close();}
    });
});
