'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const site=path.resolve(__dirname,'..');
const origin='https://qfr-public-review.invalid';
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'application/javascript','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon'};
test('a visitor can distinguish release, preview, and current four-platform entry points',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [width,javaScriptEnabled] of [[390,true],[1280,true],[390,false]])await t.test(width+' JS='+javaScriptEnabled,async()=>{
    const p=await browser.newPage({viewport:{width,height:820},javaScriptEnabled,reducedMotion:'reduce'});
    p.setDefaultTimeout(2800);
    const external=[];
    await p.route('**/*',async route=>{
      const u=new URL(route.request().url());
      if(u.origin!==origin){external.push(u.href);return route.abort();}
      const f=path.resolve(site,'.'+u.pathname+(u.pathname.endsWith('/')?'index.html':''));
      if(!f.startsWith(site+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      for(const [route,count] of [['/',0],['/features/',0],['/download/',0],['/3.0/',0]]){
        await p.goto(origin+route);
        const placeholders=p.locator('figure[data-slot]');
        assert.equal(await placeholders.count(),count);
        assert.equal(await placeholders.locator('img, picture, video, canvas').count(),0,route);
        assert.equal(await placeholders.locator('figcaption').filter({hasText:'待新版实拍'}).count(),count,route);
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
      await p.goto(origin+'/');
      const preview=p.getByRole('main').getByRole('link',{name:'查看 3.0 预览（未发布）',exact:true});
      assert.equal(await preview.isVisible(),true);
      await preview.click();
      await p.waitForURL(origin+'/3.0/');
      assert.equal(await p.locator('#topic-preview-summary').isVisible(),true);
      const previewSummary=await p.locator('meta[name="description"]').getAttribute('content');
      assert.match(previewSummary,/Windows、Android、网页和 iPhone\/iPad.*3\.0.*未正式发布/s);
      assert.match(await p.locator('#topic-preview-summary').innerText(),/尚未正式发布/);
      assert.doesNotMatch(await p.locator('main .lead').innerText(),/装完即用/);
      const entries=p.locator('#topic-download');
      for(const id of ['windows','android','apple','web']) {
        const card=entries.locator('#preview-release-'+id);
        assert.equal(await card.isVisible(),true);
        assert.match(await card.innerText(),/未开放|未发布/);
        assert.equal(await card.locator('a[href$=".exe"],a[href$=".apk"],a[href$=".ipa"]').count(),0);
      }
      assert.equal(await p.locator('#preview-release-apple img').count(),0);
      assert.equal(await p.locator('#preview-release-web a[href="https://app.qfremote.top"]').count(),0);
      await entries.getByRole('link',{name:'查看 2.4.4 正式版下载',exact:true}).click();
      await p.waitForURL(origin+'/download/');
      assert.match(await p.locator('#download-release-boundary').innerText(),/2\.4\.4.*3\.0 尚未发布/s);
      const downloadSummary=await p.locator('meta[name="description"]').getAttribute('content');
      assert.match(downloadSummary,/Windows.*Android.*2\.4\.4.*iPhone\/iPad 暂无下载.*3\.0 未发布/s);
      assert.deepEqual(await p.locator('main a[href*="/dl/"]').evaluateAll(a=>a.map(e=>new URL(e.href).pathname)),[
        '/dl/QFRemote-Setup-v2.4.4.exe','/dl/QFRemote-v2.4.4.apk',
      ]);
      assert.equal(await p.locator('#apple a[href$=".ipa"]').count(),0);
      assert.equal(await p.locator('#web-access a[href="https://app.qfremote.top"]').count(),1);
      const nav=p.getByRole('navigation',{name:'按平台查看下载与使用状态',exact:true});
      for(const [name,target] of [
        ['Windows · 正式版 2.4.4','#windows'],
        ['Android · 正式版 2.4.4','#android'],
        ['iPhone / iPad · 暂无下载','#apple'],
        ['网页 · 现有控制台','#web-access'],
      ]){
        const control=nav.getByRole('link',{name,exact:true});
        await control.waitFor({state:'visible',timeout:900});
        assert.ok((await control.boundingBox()).height>=44);
        assert.equal(await control.getAttribute('href'),target);
        await control.press('Enter');
        await p.waitForURL(origin+'/download/'+target);
        await p.waitForFunction(id=>document.activeElement.id===id,target.slice(1));
      }
      const appleCard=p.locator('#apple');
      const appleWeb=appleCard.getByRole('link',{name:'先看网页版使用条件',exact:true});
      assert.equal(await appleWeb.count(),1,'Apple visitors without a package need a clear browser option');
      assert.ok((await appleWeb.boundingBox()).height>=44);
      assert.match(await appleCard.innerText(),/没有可下载的正式历史版本/);
      await appleWeb.press('Enter');
      await p.waitForURL(origin+'/download/#web-access');
      await p.waitForFunction(()=>document.activeElement.id==='web-access');
      assert.match(await p.locator('#web-access').innerText(),/无需安装包.*免费试用不包含网页版远程控制.*有效授权/s);
      assert.equal(await appleCard.locator('a[href*="/dl/"],a[href$=".ipa"]').count(),0);
      assert.equal(await nav.locator('a[href^="https:"],a[href*="/dl/"]').count(),0);
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await p.goto(origin+'/pricing/#pricing-pro');
      const pro=p.locator('#pricing-pro');
      assert.match(await pro.innerText(),/3\.0 Pro 未开放购买.*2000 积分兑 7 天 Pro.*当前不开放兑换/s);
      assert.equal(await pro.locator('form,a[href^="https:"]').count(),0);
      await p.goto(origin+'/help/#account-closure');
      const closure=p.locator('#account-closure');
      const status=closure.getByRole('link',{name:'查看注销状态说明（仅说明）',exact:true});
      assert.equal(await status.count(),1,'a visitor can jump straight to the status explanations');
      await status.press('Enter');
      await p.waitForURL(origin+'/help/#account-closure-progress');
      await p.waitForFunction(()=>document.activeElement.id==='account-closure-progress');
      assert.match(await p.locator('#account-closure-progress').innerText(),/同一笔申请/);
      assert.equal(await closure.locator('form,input,textarea,button[type="submit"]').count(),0);
      await p.keyboard.press('Tab');
      const closureBack=closure.getByRole('link',{name:'返回注销状态说明入口',exact:true});
      assert.ok(await closureBack.evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Enter');
      await p.waitForURL(origin+'/help/#account-closure-progress-link');
      await p.waitForFunction(()=>document.activeElement.id==='account-closure-progress-link');
      await p.goto(origin+'/help/#contact');
      const feedback=p.locator('#contact');
      assert.match(await feedback.innerText(),/官网反馈表单暂未开放/);
      assert.equal(await feedback.locator('form,a[href^="mailto:"]').count(),0);
      await p.goto(origin+'/help/#login-service-unavailable');
      const service=p.locator('#login-service-unavailable');
      assert.equal(await service.isVisible(),true);
      await p.waitForFunction(()=>document.activeElement.id==='login-service-unavailable');
      assert.match(await service.innerText(),/服务不可用不等于密码错误.*不必重新注册/s);
      assert.equal(await service.locator('form,input').count(),0);
      await p.goto(origin+'/help/#account-recovery');
      const recovery=p.locator('#account-recovery');
      assert.equal(await recovery.getByRole('heading',{name:'账号恢复说明'}).isVisible(),true);
      assert.match(await recovery.innerText(),/服务不可用不等于密码错误/);
      assert.match(await recovery.innerText(),/3\.0 的自助找回尚未正式开放/);
      assert.equal(await recovery.locator('form,input,a[href^="mailto:"]').count(),0);
      const releaseLink=recovery.getByRole('link',{name:'查看正式版与预览状态',exact:true});
      await releaseLink.press('Enter');
      await p.waitForURL(origin+'/download/#download-release-boundary');
      await p.waitForFunction(()=>document.activeElement.id==='download-release-boundary');
      const boundaryForAccount=p.locator('#download-release-boundary');
      const accountBack=boundaryForAccount.getByRole('link',{name:'返回账号恢复说明',exact:true});
      assert.equal(await accountBack.count(),1,'release comparison needs a return to its account-help opener');
      assert.ok((await accountBack.boundingBox()).height>=44);
      for(let i=0;i<3;i++)await p.keyboard.press('Tab');
      assert.ok(await accountBack.evaluate(el=>document.activeElement===el));
      await p.keyboard.press('Enter');
      await p.waitForURL(origin+'/help/#account-recovery-release');
      await p.waitForFunction(()=>document.activeElement.id==='account-recovery-release');
      assert.ok(await releaseLink.evaluate(el=>document.activeElement===el));
      await p.keyboard.press('Tab');
      assert.ok(await recovery.getByRole('link',{name:'查看账户注销说明',exact:true}).evaluate(el=>document.activeElement===el));
      assert.equal(await recovery.locator('form,input').count(),0);
      await recovery.getByRole('link',{name:'查看账号受限与申诉说明'}).click();
      await p.waitForURL(origin+'/help/#account-appeal-steps');
      assert.equal(await p.locator('#account-appeal-steps').isVisible(),true);
      await p.goto(origin+'/help/#qfcore-guide');
      await p.getByRole('link',{name:'了解停止查看与撤销授权',exact:true}).click();
      await p.waitForURL(origin+'/help/#stop-or-revoke');
      const permission=p.locator('#stop-or-revoke');
      assert.match(await permission.innerText(),/不会撤销设备授权.*不是设备已下线的确认/s);
      assert.equal(await permission.locator('form,button,input').count(),0);
      await p.goto(origin+'/help/');
      const label='查看正式版与 3.0 预览状态';
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      if(javaScriptEnabled){
        const guide=p.locator('#faq-topic-results').getByRole('link',{name:label,exact:true});
        for(const query of ['正式版','3.0 预览','release preview']){
          await search.fill(query);
          await guide.waitFor({state:'visible'});
        }
        // When both FAQ and guides match, Enter deliberately prioritizes FAQ questions.
        await search.press('Enter');
        assert.ok(await guide.evaluate(el=>document.activeElement===el));
        await p.keyboard.press('Enter');
      }else{
        assert.equal(await search.isVisible(),false);
        const guide=p.locator('#public-release-help').getByRole('link',{name:label,exact:true});
        assert.equal(await guide.isVisible(),true);
        await guide.press('Enter');
      }
      await p.waitForURL(origin+'/download/#download-release-boundary');
      const boundary=p.locator('#download-release-boundary');
      await p.waitForFunction(()=>document.activeElement.id==='download-release-boundary');
      assert.match(await boundary.innerText(),/3\.0 尚未发布.*Windows 和 Android.*2\.4\.4.*苹果端暂无下载.*网页入口打开现有控制台/s);
      assert.equal(await boundary.locator('a[href*="/dl/"]').count(),0);
      await p.keyboard.press('Tab');
      assert.ok(await boundary.getByRole('link',{name:'查看 3.0 发布状态',exact:true}).evaluate(el=>document.activeElement===el));
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if(javaScriptEnabled){
        await p.goBack({waitUntil:'load'});
        await p.waitForURL(origin+'/help/');
        await p.waitForFunction(()=>document.querySelector('#faq-search').value==='release preview');
        assert.equal(await p.locator('#faq-topic-results').getByRole('link',{name:label,exact:true}).isVisible(),true);
      }
      assert.deepEqual(external,[]);
    }finally{await p.close();}
  });
});
