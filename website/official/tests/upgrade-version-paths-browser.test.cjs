'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_SITE_ROOT||path.join(__dirname,'..'));
const origin='https://qfr-version-guide.invalid';
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'application/javascript','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon'};

test('update troubleshooting tells ordinary readers where to find their actual version',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [width,scripts] of [[320,true],[1280,true],[320,false]])await t.test(width+'px JS='+scripts,async()=>{
    const p=await browser.newPage({viewport:{width,height:680},javaScriptEnabled:scripts,reducedMotion:'reduce'});
    t.after(()=>p.close());
    const unexpected=[];
    await p.route('**/*',async r=>{
      const req=r.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET'){unexpected.push(req.method()+' '+u.origin);return r.abort();}
      const f=path.resolve(root,'.'+u.pathname+(u.pathname.endsWith('/')?'index.html':''));
      if(!f.startsWith(root+path.sep)||!types[path.extname(f)])return r.abort();
      try{return await r.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return r.fulfill({status:404});}
    });
    await p.goto(origin+'/download/#upgrade-platforms');
    const routes=[
      ['windows','Windows',/查看本机安装版本.*没有这个按钮或读不到.*设置.*已安装的应用.*QFRemote.*未读取/],
      ['android','Android',/3\.0 预览.*跳到本机版本按钮.*再点.*查看本机安装版本.*版本和构建号.*设置.*应用信息.*QFRemote.*未读取/],
      ['apple','iPhone 与 iPad',/旧测试包.*设置.*本机应用版本.*查看本机安装版本.*版本与构建号.*未读取/],
      ['web','网页',/已登录.*我的.*帮助与反馈.*当前网页构建标识.*未登录.*登录页.*查看当前网页构建标识.*刷新前后.*未读取.*不要用官网下载版本/s],
    ];
    const guide=p.locator('#upgrade-version-note');
    assert.match(await guide.innerText(),/官网发布版本不是本机安装版本，也不是浏览器正在使用的构建/);
    for(const [platform,title,rule] of routes){
      const index=p.locator('#upgrade-platforms');
      await index.getByRole('link',{name:title,exact:true}).press('Enter');
      await p.waitForURL('**/download/#upgrade-'+platform);
      const card=p.locator('#upgrade-'+platform);
      await p.waitForFunction(id=>document.activeElement.id===id,'upgrade-'+platform);
      const local=card.locator('[data-upgrade-local-version]');
      assert.equal(await local.count(),1);
      assert.match(await local.innerText(),rule);
      assert.equal(await local.locator('a,input,button').count(),0);
      const success=card.locator('[data-upgrade-success-check]');
      if(['windows','android'].includes(platform)){
        assert.equal(await success.count(),1,'successful install messages must lead to a local version check');
        assert.match(await success.innerText(),/重新打开 QFRemote.*本机版本.*安装完成.*不等于.*更新成功/s);
        assert.match(await success.innerText(),/仍是原版本.*不要先卸载/s);
        assert.equal(await success.locator('a,button,input').count(),0);
      }else assert.equal(await success.count(),0);
      const recovery=card.locator('[data-upgrade-failure-outcome]');
      if(['windows','android'].includes(platform)){
        assert.equal(await recovery.count(),1,'failed updates should distinguish known-good old installs from unconfirmed rollback');
        assert.match(await recovery.innerText(),/旧版还能启动.*核对本机版本.*本机仍能启动.*不等于回滚已经验通/s);
        assert.match(await recovery.innerText(),/旧版也打不开.*保留.*错误提示.*不要.*卸载或清除应用数据/s);
        assert.equal(await recovery.locator('a,button,input').count(),0);
      }else assert.equal(await recovery.count(),0);

      assert.doesNotMatch(await local.innerText(),/\b2\.4\.4\b/,'published version is not local evidence');
      assert.ok(await local.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
      if(platform==='android'&&width===320&&scripts&&process.env.QFR_UPDATE_VERSION_SHOT)
        await card.screenshot({path:process.env.QFR_UPDATE_VERSION_SHOT});
      await p.goBack();
      await p.waitForURL('**/download/#upgrade-platforms');
    }
    await p.goto(origin+'/download/#before-uninstall-windows');
    const uninstall=p.locator('#before-uninstall-windows');
    const preparation=uninstall.locator('[data-uninstall-preparation]');
    assert.equal(await preparation.count(),1,'Windows uninstall needs its own preflight explanation');
    assert.match(await preparation.innerText(),/保存工作.*结束.*远控会话.*备份.*能导出的数据/);
    assert.match(await preparation.innerText(),/本机卸载.*不等于.*注销账号.*撤销设备授权/);
    const separate=uninstall.getByRole('link',{name:'卸载后还要撤销授权？',exact:true});
    await separate.press('Enter');
    await p.waitForURL('**/help/#stop-or-revoke');
    assert.ok(await p.locator('#stop-or-revoke').isVisible());
    await p.goto(origin+'/download/#before-uninstall-android');
    const androidUninstall=p.locator('#before-uninstall-android');
    const androidPrep=androidUninstall.locator('[data-uninstall-preparation]');
    assert.equal(await androidPrep.count(),1,'Android uninstall must explain backup and account boundaries');
    assert.match(await androidPrep.innerText(),/结束远控会话.*备份能导出的数据.*本机卸载.*不等于注销账号.*不会撤销设备授权/);
    assert.match(await androidUninstall.innerText(),/不要为了绕过提示而先卸载或清除存储/);
    const androidUpdate=androidUninstall.getByRole('link',{name:'返回 Android 更新指引',exact:true});
    await androidUpdate.press('Enter');
    await p.waitForURL('**/download/#upgrade-android');
    await p.waitForFunction(()=>document.activeElement.id==='upgrade-android');
    await p.goto(origin+'/download/#upgrade-apple');
    const appleUpdate=p.locator('#upgrade-apple');
    const renewal=appleUpdate.getByRole('link',{name:'旧测试包续签遇阻？',exact:true});
    assert.equal(await renewal.count(),1,'missing direct help for an existing Apple test build');
    await renewal.press('Enter');
    await p.waitForURL('**/help/#apple-install-answer');
    const answer=p.locator('#apple-install-answer');
    assert.ok(await answer.isVisible());
    assert.match(await answer.innerText(),/尚未开放下载.*先备份重要数据.*避免直接删除/s);
    assert.equal(await answer.locator('a[download]').count(),0);
    assert.deepEqual(unexpected,[]);
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
  });
});
