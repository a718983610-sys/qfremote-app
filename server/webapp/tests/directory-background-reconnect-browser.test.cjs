'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://directory-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('Web reconnecting in the background leaves a keyboard-accessible manual refresh',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [scenario,width] of [['restore',390],['moved',1280],['flap',390]])
    await t.test(scenario+' '+width+'px',async()=>{
      const p=await browser.newPage({viewport:{width,height:820}});
      p.setDefaultTimeout(4500);
      const calls=[];
      await p.addInitScript(()=>{
        let online=true, visible='visible';
        Object.defineProperty(navigator,'onLine',{get:()=>online,configurable:true});
        Object.defineProperty(document,'visibilityState',{get:()=>visible,configurable:true});
        window.networkForReview=on=>{
          online=on;
          window.dispatchEvent(new Event(on?'online':'offline'));
        };
        window.visibilityForReview=value=>{
          visible=value;
          document.dispatchEvent(new Event('visibilitychange'));
        };
      });
      await p.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin)return route.abort();
        if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
        if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
        if(u.pathname==='/license/api/qfcore/directory'){
          calls.push(req.postDataJSON());
          return route.fulfill({headers:{'cache-control':'no-store'},
            json:{ok:true,schema:'qfr.product-session.v1',devices:[{
              id:'DEMO-1',name:'演示电脑',platform:'Windows',online:true,busy:false
            }],nextAfter:null}});
        }
        if(u.pathname.startsWith('/license/api/qfcore/')){calls.push(u.pathname);return route.abort();}
        if(req.method()!=='GET')return route.abort();
        const f=path.resolve(root,'.'+u.pathname);
        if(!f.startsWith(root+path.sep))return route.abort();
        try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
        catch{return route.fulfill({status:404,body:''});}
      });
      const row=p.locator('[data-qf-product-row]');
      const refresh=p.locator('#qfProductRefresh');
      const independent=p.locator('#acctChip');
      try{
        await p.goto(origin+'/index.html#devices');
        await row.getByRole('button',{name:/查看实时画面/}).focus();
        await p.evaluate(()=>window.networkForReview(false));
        await p.getByText(/网络已断开，画面和旧目录已清除/).waitFor();
        const connectivity=p.locator('#qfProductStatus');
        assert.match(await connectivity.innerText(),/不代表设备已被删除或解绑.*不会自动恢复旧画面/s);
        assert.equal(await row.count(),0);
        assert.deepEqual(calls,[{}], 'disconnect should not open or retry a session');

        assert.equal(await connectivity.evaluate(el=>el===document.activeElement),true);
        await p.evaluate(()=>{
          window.visibilityForReview('hidden');
          window.networkForReview(true);
        });
        await p.getByText(/网络已恢复。回到此页/).waitFor();
        assert.match(await p.locator('#qfProductStatus').innerText(),/远程服务仍未核对/);
        assert.match(await connectivity.innerText(),/远程服务仍未核对，不会自动连接/);
        assert.equal(await refresh.evaluate(el=>el===document.activeElement),false);
        if(scenario==='flap')await p.evaluate(()=>{
          window.networkForReview(false);
          window.networkForReview(true);
        });
        if(scenario==='moved')await independent.focus();
        await p.evaluate(()=>window.visibilityForReview('visible'));
        const expected=scenario==='moved'?independent:refresh;
        assert.equal(await expected.evaluate(el=>el===document.activeElement),true,
          'returning to the visible directory lost the retry focus or stole unrelated focus');
        assert.equal(await row.count(),0);
        assert.equal(await p.locator('#qfProductCanvas').isVisible(),false);
        assert.deepEqual(calls,[{}]);
        if(scenario==='moved')await refresh.focus();
        await p.keyboard.press('Enter');
        await row.getByText('演示电脑',{exact:true}).waitFor();
        assert.deepEqual(calls,[{},{}]);
      }finally{await p.close();}
    });
});
