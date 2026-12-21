'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://directory-page-timeout.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('Web paging timeout preserves rows, not a promise of viewing, with keyboard retry',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [lang,width,mixed,stopWaiting] of [['zh-CN',390,false],['en',1280,false],['zh-CN',390,true],['en',390,false,true],['en',390,false,'initial'],['en',390,false,'cleared']])await t.test(lang+' '+width+'px '+(stopWaiting==='cleared'?'stop retry after hidden rows':stopWaiting==='initial'?'stop first check':stopWaiting?'stop waiting':mixed?'mixed':'offline'),async()=>{
    const page=await browser.newPage({viewport:{width,height:800}});
    page.setDefaultTimeout(4000);
    await page.clock.install();
    const calls=[], faults=[];
    let release, started;
    const hold=new Promise(r=>{release=r;});
    const pagingStarted=new Promise(r=>{started=r;});
    page.on('pageerror',e=>faults.push(e.message));
    await page.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin)return route.abort();
      if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,user:'fixture',displayName:'fixture',devices:[]}});
      if(u.pathname==='/license/api/qfcore/directory'){
        const body=req.postDataJSON();
        calls.push(body);
        if (stopWaiting==='initial' && calls.length===1) {
          started();await hold;
          return route.fulfill({json:{ok:true,schema:'qfr.product-session.v1',
            devices:[{id:'DEMO-OLD',name:'Retired result',platform:'Windows',online:true,busy:false}],nextAfter:null}})
            .catch(()=>{});
        }
        if(stopWaiting==='cleared'&&calls.length===2){
          return route.fulfill({status:503,headers:{'cache-control':'no-store'},
            json:{ok:false,code:'QFCORE_UNAVAILABLE'}});
        }
        if(stopWaiting==='cleared'&&calls.length===3){
          started();await hold;
          return route.fulfill({headers:{'cache-control':'no-store'},json:{ok:true,schema:'qfr.product-session.v1',
            devices:[{id:'DEMO-OLD',name:'Retired result',platform:'Windows',online:true,busy:false}],nextAfter:null}})
            .catch(()=>{});
        }
        if(stopWaiting!=='initial' && calls.length===2){started();await hold;return route.abort().catch(()=>{});}
        const second=Object.hasOwn(body,'after');
        const rows=Array.from({length:second?1:32},(_,i)=>({
          id:second?'DEMO-99':'DEMO-'+String(i).padStart(2,'0'),
          name:second?'Verified second page':'Fixture '+i,
          platform:'Windows',online:second||(mixed&&i===0),busy:false,
        }));
        return route.fulfill({headers:{'cache-control':'no-store'},json:{ok:true,schema:'qfr.product-session.v1',devices:rows,nextAfter:second?null:'DEMO-31'}});
      }
      if(u.pathname.startsWith('/license/api/qfcore/')){calls.push(u.pathname);return route.abort();}
      if(req.method()!=='GET')return route.abort();
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{
        const body=u.pathname==='/index.html'?
          (await fs.readFile(f,'utf8')).replace(/(<html[^>]+lang=")[^"]+"/,'$1'+lang+'"'):
          await fs.readFile(f);
        return await route.fulfill({body,contentType:types[path.extname(f)]});
      }catch{return route.fulfill({status:404,body:''});}
    });
    try {
      await page.goto(origin+'/index.html#devices');
      const next=page.locator('#qfProductNext'), status=page.locator('#qfProductStatus');
      const rows=page.locator('[data-qf-product-row]');
      const view=rows.getByRole('button',{name:/只读|read only/i});
      if(stopWaiting==='initial'){
        await Promise.race([pagingStarted,page.waitForTimeout(3000).then(()=>assert.fail('first directory check did not start'))]);
        const stop=page.getByRole('button',{name:'Stop waiting for the device directory',exact:true});
        await stop.waitFor({timeout:1200});
        assert.equal(await rows.count(),0);
        await stop.press('Enter');
        await status.getByText(/Stopped waiting for the device directory/i).waitFor();
        const retry=page.getByRole('button',{name:'Retry directory check',exact:true});
        assert.ok(await retry.evaluate(el=>document.activeElement===el));
        assert.equal(await retry.getAttribute('aria-describedby'),'qfProductStatus');
        assert.equal(await stop.isVisible(),false);
        await page.clock.fastForward(6800);
        assert.deepEqual(calls,[{}]);
        assert.equal(await rows.count(),0);
        await page.keyboard.press('Enter');
        await rows.first().waitFor();
        release();
        assert.equal(await rows.count(),32);
        assert.equal(await page.getByText('Retired result',{exact:true}).count(),0);
        assert.equal(await page.locator('#qfProductCanvas').isVisible(),false);
        assert.deepEqual(calls,[{},{}]);
        assert.deepEqual(faults,[]);
        return;
      }
      await rows.first().waitFor();
      assert.equal(await rows.count(),32);
      await next.press('Enter');
      if(stopWaiting==='cleared'){
        const retry=page.getByRole('button',{name:'Retry next page',exact:true});
        await retry.waitFor();
        assert.equal(await rows.count(),0);
        await retry.press('Enter');
        await Promise.race([pagingStarted,page.waitForTimeout(3000).then(()=>assert.fail('retry did not start'))]);
        const stop=page.getByRole('button',{name:'Stop waiting for the next page',exact:true});
        await stop.waitFor({timeout:1200});
        await page.keyboard.press('Tab');
        assert.ok(await stop.evaluate(el=>el===document.activeElement));
        await stop.dispatchEvent('keydown',{key:'Escape',isComposing:true,bubbles:true});
        assert.equal(await stop.isVisible(),true,'Escape during composition leaves the check running');
        await page.keyboard.press('Escape');
        await status.getByText(/No device list was shown.*Retry next page.*Back to first page/i).waitFor();
        assert.ok(await retry.evaluate(el=>el===document.activeElement));
        assert.equal(await rows.count(),0);
        assert.equal(await stop.isVisible(),false);
        assert.deepEqual(calls,[{},{after:'DEMO-31'},{after:'DEMO-31'}]);
        release();
        await page.keyboard.press('Enter');
        await rows.getByText('Verified second page',{exact:true}).waitFor();
        assert.equal(await page.getByText('Retired result',{exact:true}).count(),0);
        assert.deepEqual(calls,[{},{after:'DEMO-31'},{after:'DEMO-31'},{after:'DEMO-31'}]);
        assert.deepEqual(faults,[]);
        return;
      }
      await Promise.race([pagingStarted,page.waitForTimeout(3000).then(()=>assert.fail('paging did not start'))]);
      await status.getByText(/正在核对下一页|Checking the next page/i).waitFor();
      assert.equal(await next.isDisabled(),true);
      await page.waitForFunction(()=>document.activeElement===document.querySelector('#qfProductStatus'),null,{timeout:1200});
      if(mixed)await page.locator('#acctChip').focus();
      if(stopWaiting){
        const stop=page.getByRole('button',{name:'Stop waiting for the next page',exact:true});
        assert.equal(await stop.count(),1,'a pending next page must offer a keyboard stop');
        await page.keyboard.press('Tab');
        assert.ok(await stop.evaluate(el=>document.activeElement===el));
        await page.keyboard.press('Enter');
        await status.getByText(/Stopped waiting for the next page/i).waitFor();
        assert.equal(await stop.isVisible(),false);
        assert.equal(await rows.count(),32);
        assert.equal(await next.getAttribute('aria-describedby'),'qfProductStatus');
        assert.ok(await next.evaluate(el=>document.activeElement===el));
        assert.deepEqual(calls,[{},{after:'DEMO-31'}]);
        await page.clock.fastForward(6800);
        assert.match(await status.innerText(),/Stopped waiting/);
        await page.keyboard.press('Enter');
        await rows.getByText('Verified second page',{exact:true}).waitFor();
        release();
        assert.equal(await rows.count(),1);
        assert.equal(await next.getAttribute('aria-describedby'),null);
        assert.deepEqual(calls,[{},{after:'DEMO-31'},{after:'DEMO-31'}]);
        assert.deepEqual(faults,[]);
        return;
      }

      await page.clock.fastForward(6800);
      await next.waitFor();
      const expected=lang==='en'?
        'The next page timed out. Devices on the current page were kept. Select Next page to retry.':
        '下一页加载超时。已保留当前页设备，可点“下一页”重试。';
      await status.getByText(/下一页加载超时|next page timed out/i).waitFor();
      assert.equal(await status.innerText(),expected);
      assert.equal(await next.getAttribute('aria-describedby'),'qfProductStatus');
      const expectedFocus=mixed?page.locator('#acctChip'):next;
      assert.ok(await expectedFocus.evaluate(el=>document.activeElement===el));
      if(mixed)await next.focus();
      assert.equal(await rows.count(),32);
      const enabled=await view.evaluateAll(els=>els.filter(el=>!el.disabled).length);
      assert.equal(enabled,mixed?1:0);
      assert.deepEqual(calls,[{},{after:'DEMO-31'}]);
      await page.keyboard.press('Enter');
      await rows.getByText('Verified second page',{exact:true}).waitFor();
      assert.equal(await rows.count(),1);
      assert.equal(await next.getAttribute('aria-describedby'),null);
      assert.equal(await page.locator('#qfProductCanvas').isVisible(),false);
      assert.deepEqual(calls,[{},{after:'DEMO-31'},{after:'DEMO-31'}]);
      assert.deepEqual(faults,[]);
    } finally {release();await page.close();}
  });
});
