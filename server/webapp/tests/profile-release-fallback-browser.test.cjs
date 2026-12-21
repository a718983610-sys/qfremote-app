'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT || path.join(__dirname,'..'));
const origin='https://profile-release-review.invalid';
const recordFile=path.join(__dirname,'../../meshcentral/public/release.json');
const pendingFile=path.join(__dirname,'../../../website/official/release-3.0.0.template.json');
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('ordinary users retain an official release reference when local readback is unavailable or partial',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const published=JSON.parse(await fs.readFile(recordFile,'utf8'));
  const pendingTemplate=JSON.parse(await fs.readFile(pendingFile,'utf8'));
  const {_pending,...unmarkedTemplate}=pendingTemplate;
  const staleBinding={...published,version:'9.9.9',android:{...published.android,url:'https://fixture.invalid/dl/QFRemote-v2.4.4.apk'}};
  for(const [width,moveFocus] of [[390,false],[1280,true]]) await t.test(width+'px',async()=>{
    const page=await browser.newPage({viewport:{width,height:800}});
    page.setDefaultTimeout(2600);
    const calls=[],outside=[],writes=[],faults=[];
    await page.addInitScript(()=>{
      window.releaseReviewClipboard=0;
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{window.releaseReviewClipboard++;}}});
    });
    let release,started;
    const hold=new Promise(r=>{release=r;});
    const thirdStarted=new Promise(r=>{started=r;});
    page.on('pageerror',e=>faults.push(e.message));
    await page.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url()),p=u.pathname;
      if(u.origin!==origin){outside.push(p);return route.abort();}
      if(req.method()!=='GET'){
        if(p!=='/points/api/heartbeat')writes.push(p);
        return route.fulfill({status:405,json:{ok:false}});
      }
      if(p==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,webBy:'paid',decision:{allow:true,code:'OK'}}});
      if(p==='/home/api/stats')return route.fulfill({json:{ok:true,user:'fixture',displayName:'普通用户夹具',devices:[],isAdmin:false}});
      if(p==='/license/api/transfers')return route.fulfill({json:{ok:true,incoming:[]}});
      if(p==='/release.json'){
        calls.push(req.method());
        if(calls.length===1)return route.fulfill({status:503,json:{version:'8.8.8',android:{version:'8.8.8'}}});
        if(calls.length===2)return route.fulfill({json:{_pending:true,version:'3.0.0',android:{version:'3.0.0'}}});
        if(calls.length===3)return route.fulfill({json:unmarkedTemplate});
        if(calls.length===4)return route.fulfill({json:staleBinding});
        if(calls.length===5)return route.fulfill({json:{...published,android:{...published.android,version:'2.4.5-rc.1'}}});
        started();await hold;
        return route.fulfill({json:published}).catch(()=>{});
      }
      const f=path.resolve(root,'.'+p);
      if(!f.startsWith(root+path.sep)||!types[path.extname(f)])return route.fulfill({status:404,body:''});
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await page.goto(origin+'/index.html#home');
      await page.locator('#homeSec').waitFor();
      await page.waitForFunction(()=>S.license?.username==='fixture'&&S.stats?.user==='fixture');
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await page.evaluate(()=>{location.hash='#profile';});
      const button=page.locator('#pf-release-check'), status=page.locator('#pf-release-status');
      const link=page.locator('#pf-release-official');
      await button.waitFor();
      assert.deepEqual(calls,[]);
      assert.equal(await link.isVisible(),false);
      const refresh=page.getByRole('link',{name:'网页没更新？查看刷新排查',exact:true});
      assert.equal(await refresh.getAttribute('href',{timeout:1300}),'https://qfremote.top/download/#upgrade-web');
      assert.match(await refresh.getAttribute('rel'),/noreferrer/);
      const guide=page.getByRole('link',{name:'查看清理网页数据前的须知',exact:true});
      assert.equal(await guide.getAttribute('href',{timeout:1300}),'https://qfremote.top/download/#before-uninstall-web');
      assert.match(await guide.getAttribute('rel'),/noreferrer/);
      const currentBuild=page.getByRole('button',{name:'选取当前网页构建',exact:true});
      assert.equal(await currentBuild.count(),1,'update help needs a nearby actual-build shortcut');
      assert.equal(await currentBuild.getAttribute('aria-expanded'),'false');
      assert.equal(await currentBuild.getAttribute('aria-controls'),'pf-web-build-picker');
      assert.ok((await currentBuild.boundingBox()).height>=44);
      if(process.env.QFR_BUILD_JUMP_SHOT&&width===390){
        await currentBuild.focus();
        await currentBuild.screenshot({path:process.env.QFR_BUILD_JUMP_SHOT});
      }
      const href=page.url(), historySize=await page.evaluate(()=>history.length);
      await currentBuild.press('Enter');
      const buildValue=page.locator('#pf-web-build-value');
      const primarySelect=page.locator('#pf-web-build-select');
      const assets=JSON.parse(await fs.readFile(path.join(root,'ASSETS.json'),'utf8')).files;
      const build=assets['app.js'].match(/^app-([a-f0-9]{8})\.js$/)[1];
      assert.deepEqual(await buildValue.evaluate(el=>[document.activeElement===el,el.readOnly,
        el.value.slice(el.selectionStart,el.selectionEnd)]),[true,true,build]);
      assert.equal(await currentBuild.getAttribute('aria-expanded'),'true');
      assert.equal(await primarySelect.getAttribute('aria-expanded'),'true');
      if(moveFocus)await page.locator('#pf-web-build-close').press('Enter');
      else await page.keyboard.press('Escape');
      assert.ok(await currentBuild.evaluate(el=>el===document.activeElement));
      assert.equal(await currentBuild.getAttribute('aria-expanded'),'false');
      assert.equal(await primarySelect.getAttribute('aria-expanded'),'false');
      assert.equal(await buildValue.isVisible(),false);
      assert.equal(await page.evaluate(()=>window.releaseReviewClipboard),0);
      assert.equal(page.url(),href);
      assert.equal(await page.evaluate(()=>history.length),historySize);
      const manual=page.locator('#pf-release-addresses');
      const summary=manual.locator('summary');
      const releaseAddress=manual.getByRole('textbox',{name:'官网发布说明地址'});
      const refreshAddress=manual.getByRole('textbox',{name:'网页刷新排查地址'});
      const cleanupAddress=manual.getByRole('textbox',{name:'清理网页数据前的说明地址'});
      assert.equal(await summary.count(),1);
      assert.equal(await releaseAddress.isVisible(),false);
      assert.equal(await cleanupAddress.isVisible(),false);
      await summary.press('Enter');
      assert.ok((await summary.boundingBox()).height>=44);
      for(const [field,url] of [[releaseAddress,'https://qfremote.top/download/'],[refreshAddress,await refresh.getAttribute('href')],[cleanupAddress,await guide.getAttribute('href')]]){
        await page.keyboard.press('Tab');
        assert.equal(await field.evaluate(el=>el.readOnly&&el===document.activeElement),true);
        assert.equal(await field.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),url);
        assert.ok((await field.boundingBox()).height>=44);
      }
      assert.match(await manual.innerText(),/不会清除.*数据/);
      await summary.press('Enter');
      assert.equal(await cleanupAddress.isVisible(),false);
      assert.equal(page.context().pages().length,1);
      assert.deepEqual(calls,[]);
      await button.press('Enter');
      await status.getByText(/暂时无法确认/).waitFor();
      await link.waitFor();
      assert.equal(await link.getAttribute('href'),'https://qfremote.top/download/');
      assert.equal(await link.getAttribute('target'),'_blank');
      assert.match(await link.getAttribute('rel'),/\bnoopener\b/);
      assert.doesNotMatch(await status.innerText(),/8\.8\.8|已是最新/);
      await page.keyboard.press('Tab');
      assert.ok(await link.evaluate(el=>document.activeElement===el));
      await button.press('Enter');
      await status.getByText(/暂时无法确认软件发布版本/).waitFor({timeout:1600});
      assert.doesNotMatch(await status.innerText(),/3\.0\.0/);
      assert.equal(await link.isVisible(),true);
      for(const version of [/3\.0\.0/,/9\.9\.9/]){
        await button.press('Enter');
        await status.getByText(/暂时无法确认软件发布版本/).waitFor();
        assert.doesNotMatch(await status.innerText(),version);
        assert.ok(await link.isVisible());
      }
      await button.press('Enter');
      await status.getByText(/Android：未确认/).waitFor();
      assert.doesNotMatch(await status.innerText(),/rc\.1/);
      assert.equal(await link.isVisible(),true);
      assert.match(await status.innerText(),/不是本机安装版本/);
      await button.press('Enter');
      await Promise.race([thirdStarted,page.waitForTimeout(1800).then(()=>assert.fail('third request did not start'))]);
      if(moveFocus) await summary.press('Enter');
      const target=moveFocus?cleanupAddress:link;
      await target.focus();
      release();
      await status.getByText(/Android：2\.4\.4/).waitFor();
      assert.equal(await link.isVisible(),false);
      assert.equal(await guide.isVisible(),true);
      const focusTarget=moveFocus?target:button;
      await page.waitForFunction(selector=>document.activeElement===document.querySelector(selector),moveFocus?'#pf-release-cleanup-address':'#pf-release-check');
      assert.ok(await focusTarget.evaluate(el=>document.activeElement===el));
      assert.deepEqual(calls,Array(6).fill('GET'));
      assert.deepEqual(outside,[]);
      assert.deepEqual(writes,[]);
      assert.deepEqual(faults,[]);
    }finally{release();await page.close();}
  });
});
