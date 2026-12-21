'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const site=path.resolve(__dirname,'..');
const origin='https://qfr-public-review.invalid';
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'application/javascript','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon'};
test('ordinary visitors can find the right update path for all four platforms',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [width,javaScriptEnabled] of [[390,true],[1280,true],[390,false]])await t.test(width+' JS='+javaScriptEnabled,async()=>{
    const p=await browser.newPage({viewport:{width,height:820},javaScriptEnabled,colorScheme:width<640?'dark':'light',reducedMotion:'reduce'});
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
      await p.goto(origin+'/download/');
      const install=p.locator('#install-steps');
      const startingPoint=install.getByRole('navigation',{name:'按使用状态选择下一步'});
      assert.equal(await startingPoint.count(),1);
      for(const [name,hash] of [
        ['已有客户端：先看更新排查','#upgrade-platforms'],
        ['iPhone / iPad：查看发布状态','#apple'],
        ['网页：无需安装','#web-access'],
      ]){
        await p.goto(origin+'/download/#install-steps');
        const link=startingPoint.getByRole('link',{name,exact:true});
        assert.ok((await link.boundingBox()).height>=44);
        await link.press('Enter');
        await p.waitForURL(origin+'/download/'+hash);
        assert.ok(await p.locator(hash).evaluate(el=>el===document.activeElement));
      }
      for(const [panel,platform] of [
        ['#install-platform-panel-0','windows'],
        ['#install-platform-panel-1','android'],
        ['#apple-install-guide','apple'],
      ]){
        await p.goto(origin+'/download/'+panel);
        const route=p.locator(panel).getByRole('link',{name:'已安装？查看本平台更新排查',exact:true});
        assert.equal(await route.getAttribute('href'),'#upgrade-'+platform);
        await route.press('Enter');
        await p.waitForURL(origin+'/download/#upgrade-'+platform);
        assert.equal(await p.evaluate(()=>document.activeElement.id),'upgrade-'+platform);
      }
      await p.goto(origin+'/download/');
      await p.getByRole('link',{name:'已有客户端？查看更新与排查',exact:true}).click();
      await p.waitForURL(origin+'/download/#upgrade');
      const guide=p.locator('#upgrade');
      assert.equal(await guide.isVisible(),true);
      assert.match(await guide.innerText(),/3\.0 尚未发布/);
      const columns=await guide.locator('.upgrade-grid').evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(' ').length);
      assert.equal(columns,width>640?2:1);
      const expectations=[
        ['windows', /2\.4\.4.*SHA-256/s, /不要先卸载/,'#windows'],
        ['android', /2\.4\.4.*SHA-256/s, /不要先卸载/,'#android'],
        ['apple', /尚未开放下载/, /不要先删除旧版/,'/3.0/#preview-release-apple'],
        ['web', /无需安装或卸载/, /保存.*刷新/s,'#web-access'],
      ];
      const versionPaths={
        windows:/设置.*已安装的应用.*QFRemote.*未读取/,
        android:/设置.*应用信息.*QFRemote.*未读取/,
        apple:/旧测试包.*设置.*本机应用版本.*构建号.*未读取/,
        web:/帮助与反馈.*当前网页构建标识.*未读取/,
      };
      assert.match(await guide.locator('#upgrade-version-note').textContent({timeout:900}),/官网发布版本.*不是.*本机/);
      for(const [id,status,step,href] of expectations){
        const card=guide.locator('#upgrade-'+id);
        const visible=await card.innerText();
        assert.match(visible,status);
        assert.match(visible,step);
        const localVersion=card.locator('[data-upgrade-local-version]');
        assert.equal(await localVersion.count(),1);
        assert.ok(await localVersion.isVisible());
        assert.match(await localVersion.innerText(),versionPaths[id]);
        assert.equal(await localVersion.locator('a,input,button').count(),0);
        const link=card.locator('a[href="'+href+'"]');
        assert.equal(await link.count(),1);
        await link.click();
        const expected=new URL(href,origin+'/download/');
        await p.waitForURL(expected.href);
        assert.equal(await p.locator(expected.hash).isVisible(),true);
        if(expected.pathname!=='/download/')await p.goBack();
      }
      for(const [platform,label] of [['windows','Windows'],['android','Android']]){
        const card=p.locator('#upgrade-'+platform);
        await p.goto(origin+'/download/#upgrade-'+platform);
        const download=card.getByRole('link',{name:'下载中断或校验不符',exact:true});
        await download.press('Enter',{timeout:1100});
        await p.waitForURL(origin+'/download/#'+platform+'-download-recovery');
        await p.waitForFunction(id=>document.activeElement.id===id,platform+'-download-recovery');
        await p.goto(origin+'/download/#upgrade-'+platform);
        const next=card.getByRole('link',{name:'查看 '+label+' 安装失败排查',exact:true});
        await next.press('Enter',{timeout:1100});
        await p.waitForURL(origin+'/help/#'+platform+'-install-answer');
        await p.waitForFunction(id=>document.activeElement.id===id,platform+'-install-answer');
        const back=p.getByRole('link',{name:'返回 '+label+' 更新排查',exact:true});
        await back.press('Enter',{timeout:1100});
        await p.waitForURL(origin+'/download/#upgrade-'+platform);
        await p.waitForFunction(id=>document.activeElement.id===id,'upgrade-'+platform);
      }
      await p.locator('#web-access').getByRole('link',{name:'网页打不开或没更新？',exact:true}).press('Enter',{timeout:1100});
      await p.waitForURL(origin+'/download/#upgrade-web');
      assert.ok(await p.locator('#upgrade-web').evaluate(el=>document.activeElement===el));
      await p.goto(origin+'/3.0/#preview-release-apple');
      const applePreview=p.locator('#preview-release-apple');
      await applePreview.getByRole('link',{name:'查看 Apple 安装与续签说明',exact:true}).press('Enter',{timeout:1100});
      await p.waitForURL(origin+'/download/#apple-install-guide');
      assert.ok(await p.locator('#apple-install-guide').isVisible());
      assert.match(await p.locator('#apple').innerText(),/尚未开放下载/);
      assert.equal(await p.locator('#apple a[href*=".ipa"]').count(),0);
      await p.goto(origin+'/download/#upgrade');
      await guide.getByRole('link',{name:'卸载或重装前先核对',exact:true}).press('Enter',{timeout:1200});
      await p.waitForURL(origin+'/download/#before-uninstall');
      const removal=p.locator('#before-uninstall');
      assert.ok(await removal.isVisible());
      assert.match(await removal.innerText(),/不是注销账户.*不等于已撤销/s);
      for(const [platform,pattern,hash] of [
        ['windows',/已安装的应用.*不要手动删/s,'#upgrade-windows'],
        ['android',/卸载可能清除本机应用数据.*无法覆盖安装/s,'#upgrade-android'],
        ['apple',/旧测试包.*不要把卸载当成续签/s,'#upgrade-apple'],
        ['web',/无需卸载.*先不清除浏览器数据/s,'#upgrade-web'],
      ]){
        const hint=removal.locator('#before-uninstall-'+platform);
        assert.match(await hint.innerText(),pattern);
        assert.equal(await hint.locator('a[href="'+hash+'"]').getAttribute('href'),hash);
      }
      const choices=removal.getByRole('navigation',{name:'按平台查看卸载或重装须知'});
      const jumpTargets=[
        ['Windows','windows'],['Android','android'],['iPhone 与 iPad','apple'],['网页','web'],
      ];
      assert.equal(await choices.getByRole('link').count(),4);
      for(const [i,[label,platform]] of jumpTargets.entries()){
        await p.goto(origin+'/download/#before-uninstall');
        assert.equal(await p.evaluate(()=>document.activeElement.id),'before-uninstall');
        const link=choices.getByRole('link',{name:label,exact:true});
        assert.ok((await link.boundingBox()).height>=44);
        await link.press('Enter');
        const id='before-uninstall-'+platform;
        await p.waitForURL(origin+'/download/#'+id);
        assert.equal(await p.evaluate(()=>document.activeElement.id),id);
        const card=removal.getByRole('article',{name:label,exact:true});
        assert.equal(await card.getAttribute('id'),id);
        await p.keyboard.press('Tab');
        assert.equal(await card.locator('a[href="#upgrade-'+platform+'"]').evaluate(el=>document.activeElement===el),true);
        await p.keyboard.press('Enter');
        await p.waitForURL(origin+'/download/#upgrade-'+platform);
        assert.equal(await p.evaluate(()=>document.activeElement.id),'upgrade-'+platform);
        const upgrade=guide.getByRole('article',{name:label,exact:true});
        assert.equal(await upgrade.getAttribute('id'),'upgrade-'+platform);
        const primary=upgrade.getByRole('link').first();
        const roundtrip=upgrade.locator('a[href="#'+id+'"]');
        assert.equal(await roundtrip.count(),1,'no route back to the same platform checklist');
        assert.ok((await roundtrip.boundingBox()).height>=44);
        await p.keyboard.press('Tab');
        assert.ok(await primary.evaluate(el=>el===document.activeElement));
        await p.keyboard.press('Tab');
        assert.ok(await roundtrip.evaluate(el=>el===document.activeElement));
        await p.keyboard.press('Enter');
        await p.waitForURL(origin+'/download/#'+id);
        assert.equal(await p.evaluate(()=>document.activeElement.id),id);

        // Pasted addresses from a client also offer a keyboard route to the platform index.
        await p.goto('about:blank');
        await p.goto(origin+'/download/#'+id);
        // Wait for native fragment focus, not just the document load event.
        // Never manually focus the card: that would hide a real cold-link failure.
        await p.waitForFunction(target=>document.activeElement?.id===target && document.querySelector(':target')?.id===target,id);
        await p.keyboard.press('Tab');
        assert.ok(await card.locator('a[href="#upgrade-'+platform+'"]').evaluate(el=>el===document.activeElement));
        assert.equal(await card.evaluate(el=>getComputedStyle(el).outlineStyle),'solid',
          id+' should remain identifiable after keyboard focus enters its first link');
        await p.keyboard.press('Tab');
        if(platform==='windows'){
          const revoke=card.getByRole('link',{name:'卸载后还要撤销授权？',exact:true});
          assert.ok(await revoke.evaluate(el=>el===document.activeElement));
          await p.keyboard.press('Tab');
        }
        const back=card.getByRole('link',{name:'返回卸载指引平台目录',exact:true});
        assert.equal(await back.count(),1);
        assert.ok(await back.evaluate(el=>el===document.activeElement));
        assert.ok((await back.boundingBox()).height>=44);
        const entry=choices.getByRole('link',{name:label,exact:true});
        const resumeId='removal-choice-'+platform;
        assert.equal(await back.getAttribute('href'),'#'+resumeId,'return should target the same platform shortcut, not the index');
        await p.keyboard.press('Enter');
        await p.waitForURL(origin+'/download/#'+resumeId);
        assert.equal(await entry.getAttribute('id'),resumeId);
        await p.waitForFunction(id=>{
          const el=document.getElementById(id), r=el.getBoundingClientRect();
          return el===document.activeElement && r.top>=Math.max(0,document.querySelector('.site-head').getBoundingClientRect().bottom)+2 && r.bottom<=innerHeight;
        },resumeId);
        assert.equal(await entry.evaluate(el=>getComputedStyle(el).outlineStyle),'solid');
        if(process.env.QFR_RESUME_SHOT && width===390 && !javaScriptEnabled && platform==='apple')
          await p.screenshot({path:process.env.QFR_RESUME_SHOT});
        if(i+1<jumpTargets.length){
          await p.keyboard.press('Tab');
          assert.ok(await choices.getByRole('link',{name:jumpTargets[i+1][0],exact:true}).evaluate(el=>el===document.activeElement));
        }
      }
      const upgradeIndex=guide.getByRole('navigation',{name:'按平台查看更新与排查'});
      assert.equal(await upgradeIndex.count(),1);
      assert.equal(await upgradeIndex.getByRole('link').count(),4);
      for(const [i,[label,platform]] of jumpTargets.entries()){
        await p.goto(origin+'/download/#upgrade-platforms');
        const jump=upgradeIndex.getByRole('link',{name:label,exact:true});
        assert.ok((await jump.boundingBox()).height>=44);
        await jump.press('Enter');
        const id='upgrade-'+platform;
        await p.waitForURL(origin+'/download/#'+id);
        assert.equal(await p.evaluate(()=>document.activeElement.id),id);
        const card=guide.locator('#'+id);
        for(const link of await card.getByRole('link').all()){
          await p.keyboard.press('Tab');
          assert.ok(await link.evaluate(el=>el===document.activeElement));
        }
        const back=card.getByRole('link',{name:'返回更新排查平台目录',exact:true});
        assert.ok(await back.evaluate(el=>el===document.activeElement));
        const entry=upgradeIndex.getByRole('link',{name:label,exact:true});
        const resumeId='upgrade-choice-'+platform;
        assert.equal(await back.getAttribute('href'),'#'+resumeId,'return should target the same platform shortcut, not the index');
        await p.keyboard.press('Enter');
        await p.waitForURL(origin+'/download/#'+resumeId);
        assert.equal(await entry.getAttribute('id'),resumeId);
        await p.waitForFunction(id=>{
          const el=document.getElementById(id), r=el.getBoundingClientRect();
          return el===document.activeElement && r.top>=Math.max(0,document.querySelector('.site-head').getBoundingClientRect().bottom)+2 && r.bottom<=innerHeight;
        },resumeId);
        assert.equal(await entry.evaluate(el=>getComputedStyle(el).outlineStyle),'solid');
        if(i+1<jumpTargets.length){
          await p.keyboard.press('Tab');
          assert.ok(await upgradeIndex.getByRole('link',{name:jumpTargets[i+1][0],exact:true}).evaluate(el=>el===document.activeElement));
        }
      }
      const permission=removal.getByRole('link',{name:'查看停止查看、卸载与撤销授权的区别',exact:true});
      assert.equal(await permission.count(),1);
      await permission.press('Enter');
      await p.waitForURL(origin+'/help/#stop-or-revoke');
      await p.waitForFunction(()=>document.activeElement.id==='stop-or-revoke');
      const revoke=p.locator('#stop-or-revoke');
      assert.match(await revoke.innerText(),/卸载.*不代表服务端授权已撤销/);
      const back=revoke.getByRole('link',{name:'返回卸载前须知',exact:true});
      await back.press('Enter');
      await p.waitForURL(origin+'/download/#before-uninstall');
      assert.equal(await removal.locator('form,a[href*="/dl/"]').count(),0);
      assert.equal(await guide.locator('a[href*="/dl/"]').count(),0);
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await p.goto(origin+'/help/');
      await p.getByRole('link',{name:'查看四端更新与排查',exact:true}).click();
      await p.waitForURL(origin+'/download/#upgrade');
      assert.equal(await p.locator('#upgrade-web').isVisible(),true);
      assert.deepEqual(external,[]);
    }finally{await p.close();}
  });
});
