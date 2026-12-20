'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://directory-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('an account directory denial is not misdescribed as a single device or an empty list',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [language,width] of [['zh-CN',390],['en',1280]])
    await t.test(language+' '+width+'px',async()=>{
      const p=await browser.newPage({viewport:{width,height:820}});
      p.setDefaultTimeout(4500);
      const calls=[];
      await p.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin)return route.abort();
        if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
        if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
        if(u.pathname==='/license/api/qfcore/directory'){
          calls.push(req.postDataJSON());
          const denied=calls.length===2;
          return route.fulfill({status:denied?403:200,headers:{'cache-control':'no-store'},
            json:denied?{ok:false,code:'ACCESS_DENIED'}:{ok:true,schema:'qfr.product-session.v1',nextAfter:null,
              devices:[{id:'DEMO-1',name:'演示电脑',platform:'Windows',online:true,busy:false}]}});

        }
        if(u.pathname.startsWith('/license/api/qfcore/')){calls.push(u.pathname);return route.abort();}
        if(req.method()!=='GET')return route.abort();
        const f=path.resolve(root,'.'+u.pathname);
        if(!f.startsWith(root+path.sep))return route.abort();
        try{
          const body=u.pathname==='/index.html'?
            (await fs.readFile(f,'utf8')).replace(/(<html[^>]+lang=")[^"]+"/,'$1'+language+'"'):
            await fs.readFile(f);
          return await route.fulfill({body,contentType:types[path.extname(f)]});
        }
        catch{return route.fulfill({status:404,body:''});}
      });
      const panel=p.locator('#qfProductDirectory');
      const row=panel.locator('[data-qf-product-row]');
      const refresh=panel.locator('#qfProductRefresh'), status=panel.locator('#qfProductStatus');
      try{
        const english=language==='en';
        await p.goto(origin+'/index.html#devices');
        await row.getByText('演示电脑',{exact:true}).waitFor();
        await refresh.press('Enter');
        await status.getByText(english?/This account cannot read/:/当前账号不能读取/).waitFor();
        assert.match(await status.innerText(),english?/device directory/:/设备目录/);
        assert.doesNotMatch(await status.innerText(),english?/that device/:/此设备信息/);
        assert.equal(await row.count(),0);
        assert.equal(await panel.locator('#qfProductEnrollmentHelp').count(),0);
        assert.equal(await panel.getByRole('link',{name:/设备目录求助说明|Help with the device directory/}).count(),0);
        assert.equal(await panel.locator('#qfProductCanvas').isVisible(),false);
        assert.equal(await refresh.evaluate(el=>el===document.activeElement),true);
        assert.deepEqual(calls,[{},{}]);
        await p.keyboard.press('Enter');
        await row.getByText('演示电脑',{exact:true}).waitFor();
        assert.deepEqual(calls,[{},{},{}]);
      }finally{await p.close();}
    });
});
