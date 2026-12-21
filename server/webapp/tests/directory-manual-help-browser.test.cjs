'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=process.env.QFR_WEB_ROOT ? path.resolve(process.env.QFR_WEB_ROOT) : path.resolve(__dirname,'..');
const origin='https://directory-manual-help.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('Web devices exposes the right manual official address without opening a popup',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [lang,width] of [['zh-CN',320],['en',1280]]) await t.test(lang+' '+width+'px',async()=>{
    const page=await browser.newPage({viewport:{width,height:640}});
    page.setDefaultTimeout(2600);
    let mode='outage';
    const calls=[], external=[], faults=[];
    page.on('pageerror',e=>faults.push(e.message));
    await page.addInitScript(()=>{
      let online=true;
      Object.defineProperty(navigator,'onLine',{get:()=>online,configurable:true});
      window.reviewNetwork=value=>{online=value;window.dispatchEvent(new Event(value?'online':'offline'));};
    });
    await page.context().route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin){external.push(u.href);return route.abort();}
      if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,user:'fixture',displayName:'fixture',devices:[]}});
      if(u.pathname==='/license/api/qfcore/directory'){
        calls.push(mode);
        return route.fulfill({status:mode==='outage'?503:200,headers:{'cache-control':'no-store'},
          json:mode==='outage'?{ok:false,code:'UNAVAILABLE'}:
            {ok:true,schema:'qfr.product-session.v1',devices:mode==='empty'?[]:
              [{id:'DEMO-1',name:'Fixture device',platform:'Windows',online:true,busy:false}],nextAfter:null}});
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
    try{
      await page.goto(origin+'/index.html#devices');
      const panel=page.locator('#qfProductDirectory'),refresh=panel.locator('#qfProductRefresh');
      const outage=panel.locator('#qfProductOutageManualHelp'), setup=panel.locator('#qfProductSetupManualHelp');
      const choose=async (details,link,url)=>{
        const field=details.getByRole('textbox').first();
        const summary=details.locator('summary');
        await details.waitFor();
        assert.equal(await field.isVisible(),false);
        await summary.press('Enter');
        assert.equal(await field.isVisible(),true);
        await page.keyboard.press('Tab');
        assert.ok(await field.evaluate(el=>document.activeElement===el));
        assert.ok(await field.evaluate(el=>el.readOnly));
        const picked=await field.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd));
        assert.equal(picked,url);
        assert.equal(await link.getAttribute('href'),url);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      };
      const dismissAddress=async(details,title)=>{
        const label=lang==='en'?'Hide address: '+title:'收起地址：'+title;
        const dismiss=details.getByRole('button',{name:label,exact:true});
        assert.equal(await dismiss.count(),1,'the manual address needs a keyboard close action');
        assert.ok((await dismiss.boundingBox()).height>=44);
        await page.keyboard.press('Tab');
        assert.ok(await dismiss.evaluate(el=>el===document.activeElement));
        const before=calls.slice();
        await page.keyboard.press('Enter');
        assert.equal(await details.getByRole('textbox').count(),0);
        assert.equal(await dismiss.count(),0);
        assert.ok(await details.locator('summary').evaluate(el=>el===document.activeElement));
        assert.deepEqual(calls,before);
      };
      const help=panel.getByRole('link',{name:lang==='en'?'Help with the device directory':'设备目录求助说明'});
      const retryName=lang==='en'?'Retry directory check':'重试核对目录';
      const expectRetry=async()=>{
        assert.equal(await refresh.textContent(),retryName);
        assert.equal(await refresh.getAttribute('aria-describedby'),'qfProductStatus');
        const status=await panel.locator('#qfProductStatus').textContent();
        assert.ok(status.includes(retryName),status);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      };
      await help.waitFor();
      await expectRetry();
      assert.equal(await setup.count(),0);
      await choose(outage,help,'https://qfremote.top/help/#directory-recovery');
      const triageName=lang==='en'?'What to check after reconnecting':'查看断网恢复排查';
      const triage=outage.getByRole('link',{name:triageName,exact:true});
      assert.equal(await triage.count(),1,'network triage needs its own help link');
      const triageURL='https://qfremote.top/help/#network-recovery';
      assert.equal(await triage.getAttribute('href'),triageURL);
      assert.equal(await triage.getAttribute('target'),'_blank');
      assert.match(await triage.getAttribute('rel'),/noreferrer/);
      await page.keyboard.press('Tab');
      assert.ok(await triage.evaluate(el=>el===document.activeElement));
      await page.keyboard.press('Tab');
      const triageAddress=outage.locator('#qfProductNetworkHelpAddress');
      assert.deepEqual(await triageAddress.evaluate(el=>[
        el===document.activeElement,el.readOnly,el.value.slice(el.selectionStart,el.selectionEnd)
      ]),[true,true,triageURL]);
      await dismissAddress(outage,lang==='en'?'Show the official address':'手动查看官网地址');
      await choose(outage,help,'https://qfremote.top/help/#directory-recovery');
      const goBack=outage.getByRole('button',{name:lang==='en'?'Back to directory status':'回到设备核对状态',exact:true});
      assert.equal(await goBack.count(),1,'manual directory help needs a direct return to the status');
      assert.ok((await goBack.boundingBox()).height>=44);
      const beforeReturn=calls.slice();
      await goBack.press('Enter');
      assert.equal(await page.evaluate(()=>document.activeElement.id),'qfProductStatus');
      assert.deepEqual(calls,beforeReturn);
      assert.equal(await outage.locator('summary').evaluate(el=>el.parentElement.open),false);
      await choose(outage,help,'https://qfremote.top/help/#directory-recovery');
      await page.evaluate(()=>window.reviewNetwork(false));
      assert.equal(await outage.isVisible(),false);
      assert.equal(await refresh.getAttribute('aria-describedby'),null);
      assert.equal(await page.evaluate(()=>document.activeElement.id),'qfProductStatus');
      const offline=panel.locator('#qfProductOfflineManualHelp'), offlineSummary=offline.locator('summary');
      await offlineSummary.press('Enter');
      await page.keyboard.press('Tab');
      assert.ok(await offline.getByRole('textbox').evaluate(el=>el===document.activeElement&&el.readOnly));
      await dismissAddress(offline,lang==='en'?'Show the network recovery guide address':'手动查看断网排查地址');
      await page.evaluate(()=>window.reviewNetwork(true));
      await help.waitFor();
      await page.waitForFunction(()=>document.activeElement===document.querySelector("#qfProductRefresh"));
      assert.equal(await outage.locator('input').first().isVisible(),false);
      await expectRetry();
      // Losing and regaining connectivity in one event turn still returns to Retry.
      await choose(outage,help,'https://qfremote.top/help/#directory-recovery');
      await page.evaluate(()=>{window.reviewNetwork(false);window.reviewNetwork(true);});
      await help.waitFor();
      await page.waitForFunction(()=>document.activeElement.id==='qfProductRefresh');
      await expectRetry();

      // Moving elsewhere while offline takes priority over the automatic recovery.
      await choose(outage,help,'https://qfremote.top/help/#directory-recovery');
      await page.evaluate(()=>{
        window.reviewNetwork(false);
        const elsewhere=document.createElement('button');
        elsewhere.id='fixture-elsewhere';
        elsewhere.textContent='Elsewhere';
        document.body.append(elsewhere);
        elsewhere.focus();
        window.reviewNetwork(true);
      });
      await help.waitFor();
      assert.equal(await page.evaluate(()=>document.activeElement.id),'fixture-elsewhere');
      await expectRetry();
      mode='empty';
      await refresh.press('Enter');
      const guide=panel.getByRole('link',{name:lang==='en'?'Open the official setup guide':'查看官方接入指南'});
      await choose(setup,guide,'https://qfremote.top/help/#qfcore-guide');
      await dismissAddress(setup,lang==='en'?'Show the official address':'手动查看官网地址');
      assert.equal(await refresh.getAttribute('aria-describedby'),'qfProductExistingDeviceHelp');
      assert.equal(await refresh.textContent(),lang==='en'?'Check my devices again':'重新核对我的设备');
      const existing=panel.locator('#qfProductExistingDeviceHelp');
      assert.match(await existing.textContent(),lang==='en'
        ? /Already enrolled.*same account.*Check my devices again.*does not bind.*or open a remote session/
        : /已在电脑端登记.*同一账号.*重新核对我的设备.*不会绑定.*不会开启/);
      assert.equal(await outage.isVisible(),false);
      mode='ready';
      await refresh.press('Enter');
      await panel.getByText('Fixture device',{exact:true}).waitFor();
      assert.equal(await setup.count(),0);
      assert.equal(await panel.locator('#qfProductExistingDeviceHelp').count(),0);
      assert.equal(await refresh.getAttribute('aria-describedby'),null);
      assert.equal(await outage.isVisible(),false);
      assert.equal(page.context().pages().length,1);
      assert.deepEqual(calls,['outage','outage','outage','outage','empty','ready']);
      assert.deepEqual(external,[]);
      assert.deepEqual(faults,[]);
    }finally{await page.close();}
  });
});
