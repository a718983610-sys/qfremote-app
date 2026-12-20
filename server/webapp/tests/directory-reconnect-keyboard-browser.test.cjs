'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://directory-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('keyboard recovery after disconnect remains in the directory only when it owned focus',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [scenario,width] of [['row',390],['pending',1280],['moved',390],['other',1280]])
    await t.test(scenario+' '+width+'px',async()=>{
      const p=await browser.newPage({viewport:{width,height:820}});
      p.setDefaultTimeout(4500);
      const calls=[];
      let releasePending;
      const pending=new Promise(resolve=>releasePending=resolve);
      await p.addInitScript(()=>{
        let online=true;
        Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>online});
        window.changeReviewNetwork=value=>{
          online=value;
          window.dispatchEvent(new Event(value?'online':'offline'));
        };
      });
      await p.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin)return route.abort();
        if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
        if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
        if(u.pathname==='/license/api/qfcore/directory'){
          calls.push(u.pathname);
          const n=calls.length;
          if(n===2&&scenario==='pending')await pending;
          const oldPage=n===2&&scenario==='pending';
          const devices=Array.from({length:oldPage?1:32},(_,i)=>({
            id:oldPage?'DEMO-99':'DEMO-'+String(i).padStart(2,'0'),
            name:oldPage?'旧分页设备':i===0?'演示电脑':'设备 '+i,
            platform:'Windows',online:true,busy:false
          }));
          return route.fulfill({headers:{'cache-control':'no-store'},
            json:{ok:true,schema:'qfr.product-session.v1',devices,nextAfter:oldPage?null:'DEMO-31'}}).catch(e=>{if(n!==2||scenario!=='pending')throw e;});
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
        await row.first().waitFor();
        await (scenario==='pending'?next:scenario==='other'?independent:row.first().locator('button:enabled').last()).focus();
        if(scenario==='pending'){
          await p.keyboard.press('Enter');
          await p.getByText(/正在核对下一页/).waitFor();
          await p.waitForFunction(()=>document.activeElement===document.body);
        }
        await p.evaluate(()=>window.changeReviewNetwork(false));
        await p.getByText(/画面和旧目录已清除/).waitFor();
        assert.equal(await row.count(),0);
        if(scenario==='moved')await independent.focus();
        await p.evaluate(()=>window.changeReviewNetwork(true));
        await row.getByText('演示电脑',{exact:true}).waitFor();
        releasePending();
        const expected=(scenario==='other'||scenario==='moved')?independent:refresh;
        assert.equal(await expected.evaluate(el=>el===document.activeElement),true,'directory retry focus lost or unrelated focus stolen');
        assert.equal(await p.getByText('旧分页设备',{exact:true}).count(),0);
        assert.equal(await p.locator('#qfProductCanvas').isVisible(),false);
        assert.deepEqual(calls,Array(scenario==='pending'?3:2).fill('/license/api/qfcore/directory'));
      }finally{releasePending();await p.close();}
    });
});
