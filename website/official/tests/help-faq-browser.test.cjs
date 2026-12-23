'use strict';
// Run with Node's test runner and Playwright available on NODE_PATH.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
const publicRoot=path.resolve(process.env.QFR_SITE_ROOT||path.join(__dirname,'..'));

test('official help search and shortcuts',async t=>{
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const relative=(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname).slice(1);
    const filename=path.resolve(publicRoot,relative);
    if(!filename.startsWith(publicRoot+path.sep)){res.writeHead(404).end();return;}
    try{
      const type={'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png','.svg':'image/svg+xml'}[path.extname(filename)]||'application/octet-stream';
      res.writeHead(200,{'Content-Type':type}).end(await fs.readFile(filename));
    }catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
    const entry='http://127.0.0.1:'+server.address().port+'/help/';
    const each=async(name,fn)=>await t.test(name,async()=>{
      const page=await browser.newPage();
      page.setDefaultTimeout(2500);
      try{await page.goto(entry);await fn(page);}
      finally{await page.close();}
    });
    for(const scripts of [true,false])await t.test('direct public support addresses work with scripts='+scripts,async()=>{
      const p=await browser.newPage({viewport:{width:320,height:620},javaScriptEnabled:scripts});
      const outbound=[];
      await p.route('**/*',r=>{
        if(new URL(r.request().url()).origin===new URL(entry).origin)return r.continue();
        outbound.push(r.request().url());
        return r.abort();
      });
      try{
        for(const [id,copy] of [
          ['contact',/反馈表单尚未开放/],
          ['account-recovery',/账号恢复/],
          ['account-closure',/正式路由.*15 天.*不会开始 15 天计划.*尚未生效/s],
          ['expiry-next-steps',/网页版尚未开通.*设备数量也不能用来判断是否到期/s],
          ['directory-recovery',/目录未核对.*目录已核对但没有设备.*设备有列出.*账号设备总数.*套餐名额/s],
        ]){
          // Each address is pasted into a new local browser navigation.
          await p.goto('about:blank');
          await p.goto(entry+'#'+id);
          const target=p.locator('#'+id);
          assert.equal(await target.count(),1);
          assert.equal(await target.isVisible(),true);
          assert.match(await target.innerText(),copy);
          assert.equal(await p.locator('input[type=password]').count(),0);
          assert.equal(await p.locator('a[href^="mailto:"]').count(),0);
          assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);
        }
        assert.deepEqual(outbound,[]);
      }finally{await p.close();}
    });
    for(const [width,scripts] of [[320,true],[1280,true],[320,false]]) await t.test(
      'directory help round trips '+width+'px, scripts='+scripts,async()=>{
        const p=await browser.newPage({viewport:{width,height:650},javaScriptEnabled:scripts,reducedMotion:'reduce'});
        p.setDefaultTimeout(2400);
        const outbound=[];
        await p.route('**/*',r=>{
          const req=r.request();
          if(req.method()==='GET'&&new URL(req.url()).origin===new URL(entry).origin)return r.continue();
          outbound.push(req.method());return r.abort();
        });
        try{
          await p.goto(entry+'#directory-recovery');
          const directory=p.locator('#directory-recovery');
          for (const id of ['qfcore-guide','stop-or-revoke','contact']){
            await directory.locator('a[href="#'+id+'"]').press('Enter');
            await p.waitForURL(u=>u.hash==='#'+id);
            const topic=p.locator('#'+id);
            assert.ok(await topic.evaluate(el=>document.activeElement===el));
            const back=topic.getByRole('link',{name:'返回设备目录排查',exact:true});
            assert.equal(await back.count(),1,'missing return from '+id);
            await back.press('Enter');
            await p.waitForURL(u=>u.hash==='#directory-recovery');
            assert.ok(await directory.evaluate(el=>document.activeElement===el));
            assert.equal(await p.locator('#connection').evaluate(el=>el.open),true);
            assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          }
          assert.deepEqual(outbound,[]);
        }finally{await p.close();}
      });
    await each('directory return reopens a filtered destination and restores keyboard focus',async p=>{
      await p.setViewportSize({width:320,height:650});
      const field=p.getByRole('searchbox',{name:'搜索常见问题'});
      const directory=p.locator('#directory-recovery'), connection=p.locator('#connection');
      // The same search state can exist on a different topic hash or the destination hash.
      for (const hash of ['#contact','#directory-recovery']){
        await p.goto(entry+hash);
        await field.fill('完全不匹配的词');
        assert.equal(await connection.isVisible(),false);
        const back=p.locator('#contact').getByRole('link',{name:'返回设备目录排查',exact:true});
        const historyLength=await p.evaluate(()=>history.length);
        await back.press('Enter');
        await p.waitForURL(u=>u.hash==='#directory-recovery');
        await p.waitForFunction(()=>document.activeElement.id==='directory-recovery');
        assert.ok(await directory.isVisible());
        assert.equal(await field.inputValue(),'');
        assert.equal(await p.evaluate(()=>history.length),historyLength+Number(hash!=='#directory-recovery'));
        await p.keyboard.press('Tab');
        assert.equal(await p.evaluate(()=>document.activeElement.hash),'#qfcore-guide');
      }
      // A query that already includes the destination should not be cleared.
      await p.goto(entry+'#contact');
      await field.fill('连接中断');
      assert.ok(await connection.isVisible());
      await p.locator('#contact').getByRole('link',{name:'返回设备目录排查',exact:true}).press('Enter');
      await p.waitForFunction(()=>document.activeElement.id==='directory-recovery');
      assert.equal(await field.inputValue(),'连接中断');
    });
    await each('an earlier FAQ return cannot take focus from a reader typing a new query',async p=>{
      await p.setViewportSize({width:320,height:650});
      await p.clock.install();
      await p.goto(entry+'#contact');
      const field=p.getByRole('searchbox',{name:'搜索常见问题'});
      const back=p.locator('#contact').getByRole('link',{name:'返回设备目录排查',exact:true});
      await field.fill('完全不匹配的词');
      assert.equal(await p.locator('#connection').isVisible(),false);
      await p.clock.pauseAt(await p.evaluate(()=>Date.now()+300));
      const length=await p.evaluate(()=>history.length);
      await back.press('Enter');
      await p.waitForURL(entry+'#directory-recovery');
      assert.equal(await p.evaluate(()=>history.length),length+1);
      await field.focus();
      assert.ok(await field.evaluate(el=>el===document.activeElement));
      await p.keyboard.type('账号');
      await p.clock.runFor(34);
      assert.ok(await field.evaluate(el=>el===document.activeElement),'late FAQ callback stole focus from the query');
      assert.equal(await field.inputValue(),'账号');
      assert.equal(await p.evaluate(()=>history.length),length+1);
    });
    await each('feedback privacy is a searchable guide, not a submission route',async p=>{
      await p.setViewportSize({width:320,height:690});
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      const hit=p.locator('#faq-topic-results').getByRole('link',{name:'反馈资料与脱敏清单',exact:true});
      for (const query of ['反馈 脱敏','截图','日志','feedback privacy']) {
        await search.fill(query);
        assert.equal(await hit.isVisible(),true,query);
        assert.equal(await p.locator('#no-results').isVisible(),false);
        await search.press('Enter');
        assert.ok(await hit.evaluate(el=>document.activeElement===el),query);
        await p.keyboard.press('Enter');
        await p.waitForURL(u=>u.hash==='#feedback-privacy-checklist');
        await p.waitForFunction(()=>document.activeElement.id==='feedback-privacy-checklist');
        assert.equal(await search.inputValue(),query);
        assert.equal(await p.locator('#feedback-privacy-checklist form, #feedback-privacy-checklist input').count(),0);
      }
    });
    await t.test('when scripts are off the help shortcut names feedback guidance',async()=>{
      const p=await browser.newPage({viewport:{width:320,height:620},javaScriptEnabled:false});
      try{
        await p.goto(entry);
        const link=p.locator('.support-shortcuts').getByRole('link',{name:'求助与反馈说明',exact:true});
        assert.equal(await link.count(),1);
        await link.press('Enter');
        await p.waitForURL(u=>u.hash==='#contact');
        await p.waitForFunction(()=>document.activeElement.id==='contact');
        await p.keyboard.press('Tab');
        const checklist=p.locator('#contact').getByRole('link',{name:'查看反馈资料与脱敏清单',exact:true});
        assert.ok(await checklist.evaluate(el=>document.activeElement===el));
      }finally{await p.close();}
    });
    await each('FAQ separates installer downloads from in-session file transfer',async p=>{
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      const download=p.locator('#faq-topic-results').getByRole('link',{name:'安装包下载中断或校验不符',exact:true});
      const transfer=p.locator('#files-guide');
      for(const phrase of ['安装包下载失败','下载 中断','installer download']){
        await search.fill(phrase);
        await download.waitFor({state:'visible',timeout:1000});
        assert.equal(await transfer.isVisible(),false,phrase);
      }
      await search.press('Enter');
      assert.ok(await download.evaluate(el=>document.activeElement===el));
      await p.keyboard.press('Enter');
      await p.waitForURL(u=>u.pathname==='/download/'&&u.hash==='#download-recovery');
      await p.waitForFunction(()=>document.activeElement.id==='download-recovery');
      await p.goto(entry);
      await search.fill('文件传输');
      assert.equal(await transfer.isVisible(),true);
      assert.equal(await download.isVisible(),false);
      await search.press('Enter');
      assert.ok(await transfer.locator('summary').evaluate(el=>document.activeElement===el));
    });
    await t.test('script-free transfer FAQ can redirect a visitor looking for the client installer',async()=>{
      const p=await browser.newPage({javaScriptEnabled:false,viewport:{width:320,height:650}});
      try{
        await p.goto(entry);
        await p.locator('#files-guide summary').press('Enter');
        const hint=p.locator('#files-guide').getByRole('link',{name:'查看客户端下载排查',exact:true});
        await hint.press('Enter',{timeout:1000});
        await p.waitForURL(u=>u.pathname==='/download/'&&u.hash==='#download-recovery');
        await p.waitForFunction(()=>document.activeElement.id==='download-recovery');
      }finally{await p.close();}
    });
    for(const scripts of [true,false])await t.test('unconfirmed entitlement offers a non-payment next step; JS='+scripts,async()=>{
      const p=await browser.newPage({viewport:{width:320,height:690},javaScriptEnabled:scripts});
      p.setDefaultTimeout(1900);
      try{
        await p.goto(entry);
        const faq=p.locator('#expiry');
        if(scripts){
          const search=p.getByRole('searchbox',{name:'搜索常见问题'});
          await search.fill('已付款 仍不可用');
          await search.press('Enter');
          assert.ok(await faq.locator('summary').evaluate(el=>el===document.activeElement));
          await p.keyboard.press('Enter');
        }else{
          await faq.locator('summary').press('Enter');
        }
        const route=faq.getByRole('link',{name:'权益未核对或已付款：先核对原订单',exact:true});
        await route.press('Enter');
        await p.waitForURL(u=>u.hash==='#entitlement-unconfirmed');
        await p.waitForFunction(()=>document.activeElement.id==='entitlement-unconfirmed');
        const guide=faq.locator('#entitlement-unconfirmed');
        assert.match(await guide.innerText(),/不等于已过期.*原账号.*已登录网页版.*重新检查资格.*不用退出.*还在登录页.*查询密钥.*不要重复付款/s);
        assert.equal(await guide.locator('form, input, a[href^="/pricing/"]').count(),0);
        await p.keyboard.press('Tab');
        const recovery=guide.getByRole('link',{name:'无法登录？查看账号恢复说明',exact:true});
        assert.ok(await recovery.evaluate(el=>el===document.activeElement));
        await p.keyboard.press('Enter');
        await p.waitForURL(u=>u.hash==='#account-recovery');
        await p.waitForFunction(()=>document.activeElement.id==='account-recovery');
        const recoverySection=p.locator('#account-recovery');
        assert.match(await recoverySection.innerText(),/服务不可用不等于密码错误/);
        assert.match(await recoverySection.innerText(),/能登录但已付款仍不可用.*先核对原订单/s);
        const sources=['返回网络排查','返回网页版更新与排查','查看账号受限与申诉说明','查看正式版与预览状态','查看账户注销说明','已付款？返回原订单核对说明'];
        for(const name of sources){
          await p.keyboard.press('Tab');
          const link=recoverySection.getByRole('link',{name,exact:true});
          assert.ok(await link.evaluate(el=>el===document.activeElement),'keyboard should reach '+name+' in document order');
        }
        await p.keyboard.press('Enter');
        await p.waitForURL(u=>u.hash==='#entitlement-unconfirmed');
        await p.waitForFunction(()=>document.activeElement.id==='entitlement-unconfirmed');
        assert.equal(await recoverySection.locator('form, input, a[href^="/pricing/"]').count(),0);
        if(scripts)assert.equal(await p.locator('#faq-search').inputValue(),'已付款 仍不可用');
      }finally{await p.close();}
    });
    await each('API preview guidance is readable, specific and not an issuance form',async p=>{
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      await search.fill('API 预览说明书');
      const result=p.locator('#faq-topic-results').getByRole('link',{name:'区分预览说明与设备专属说明书',exact:true});
      assert.equal(await result.count(),1);
      await result.press('Enter');
      await p.waitForURL(entry+'#api-manual-preview');
      const guide=p.locator('#api-manual-preview');
      assert.match(await guide.innerText(),/不含账号标识、设备编号或密钥/);
      assert.match(await guide.innerText(),/不等于设备专属说明书.*尚未开放/s);
      assert.equal(await guide.locator('form,input,button,a[download]').count(),0);
    });
    await each('login service failures are searchable separately from lost passwords',async p=>{
      await p.setViewportSize({width:320,height:690});
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      const guide=p.locator('#faq-topic-results');
      const service=guide.getByRole('link',{name:'登录服务不可用排查',exact:true});
      const lost=guide.getByRole('link',{name:'账号恢复说明',exact:true});
      for (const term of ['登录失败','登录 服务不可用','sign in unavailable']) {
        await search.fill(term);
        await service.waitFor({state:'visible',timeout:1100});
        assert.equal(await lost.isVisible(),false,term);
      }
      await search.press('Enter');
      assert.ok(await service.evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Enter');
      await p.waitForURL(u=>u.hash==='#login-service-unavailable');
      await p.waitForFunction(()=>document.activeElement.id==='login-service-unavailable');
      const answer=p.locator('#login-service-unavailable');
      assert.match(await answer.innerText(),/不等于密码错误.*不必重新注册/);
      assert.equal(await answer.locator('form,input').count(),0);
      assert.deepEqual(await answer.getByRole('link').evaluateAll(links=>links.map(link=>link.getAttribute('href'))),['#network-step-login','/download/#upgrade-web-outage']);
      const returnToWeb=answer.getByRole('link',{name:'返回网页版更新与排查',exact:true});
      await p.keyboard.press('Tab');
      assert.ok(await answer.getByRole('link',{name:'返回网络排查',exact:true}).evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Tab');
      assert.ok(await returnToWeb.evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Enter');
      await p.waitForURL(u=>u.pathname==='/download/'&&u.hash==='#upgrade-web-outage');
      await p.waitForFunction(()=>document.activeElement.id==='upgrade-web-outage');
      await p.goto(entry);
      await search.fill('忘记密码');
      assert.equal(await service.isVisible(),false);
      assert.equal(await lost.isVisible(),true);
      await search.press('Enter');
      assert.ok(await lost.evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Enter');
      await p.waitForURL(u=>u.hash==='#account-recovery');
      await p.waitForFunction(()=>document.activeElement.id==='account-recovery');
    });
    await each('find the existing Web refresh and Apple renewal guides without choosing cleanup',async p=>{
      await p.setViewportSize({width:320,height:690});
      const fixtures=[
        ['网页刷新排查','upgrade-web',['网页没更新','网页 刷新','browser refresh'],/保存.*刷新.*不要.*清空/s],
        ['iPhone / iPad 更新与续签排查','upgrade-apple',['iPad 续签','iPhone 更新','altstore renew'],/尚未开放下载.*先备份.*不要先删除/s],
      ];
      for(const [label,anchor,queries,message] of fixtures){
        await p.goto(entry);
        const search=p.getByRole('searchbox',{name:'搜索常见问题'});
        const results=p.locator('#faq-topic-results');
        const hit=results.getByRole('link',{name:label,exact:true});
        for(const query of queries){
          await search.fill(query);
          await hit.waitFor({state:'visible',timeout:1100});
          assert.equal(await results.getByRole('link',{name:'卸载或重装前先核对',exact:true}).isVisible(),false,query);
        }
        await search.press('Enter');
        assert.ok(await hit.evaluate(el=>el===document.activeElement));
        assert.equal(await hit.getAttribute('href'),'/download/#'+anchor);
        await p.keyboard.press('Enter');
        await p.waitForURL(u=>u.pathname==='/download/'&&u.hash==='#'+anchor);
        await p.waitForFunction(id=>document.activeElement.id===id,anchor);
        const content=p.locator('#'+anchor);
        assert.match(await content.innerText(),message);
        assert.equal(await content.locator('form,button,a[href*="/dl/"]').count(),0);
      }
    });
    await each('account closure and recovery are distinct keyboard-searchable public guides',async p=>{
      await p.setViewportSize({width:320,height:670});
      await p.emulateMedia({reducedMotion:'reduce'});
      const input=p.getByRole('searchbox',{name:'搜索常见问题'});
      const feedback=p.locator('#faq-feedback');
      const hits=p.locator('#faq-topic-results');
      for(const [term,hash,name] of [
        ['账号 注销','#account-closure','账户注销说明'],
        ['forgot password','#account-recovery','账号恢复说明'],
      ]){
        await input.fill(term);
        assert.equal(await hits.getByRole('link').count(),1);
        const hit=hits.getByRole('link',{name,exact:true});
        assert.equal(await hit.getAttribute('href'),hash);
        assert.match(await feedback.textContent(),/找到 1 项帮助说明/);
        assert.equal(await p.locator('#no-results').isVisible(),false);
        const start=p.url();
        await input.press('Enter');
        assert.ok(await hit.evaluate(el=>el===document.activeElement));
        assert.equal(p.url(),start);
        await p.keyboard.press('Enter');
        await p.waitForURL(url=>url.hash===hash);
        await p.waitForFunction(id=>document.activeElement.id===id,hash.slice(1));
        assert.equal(await p.locator(hash).locator('form, input').count(),0);
        if(hash==='#account-closure'){
          const progress=p.locator('#account-closure-progress');
          assert.equal(await progress.count(),1,'planned closure needs an explicit status guide');
          assert.deepEqual(await progress.locator('dt').allTextContents(),['未受理','冷静期内','撤回','清理中或状态不明','清理完成与重注册']);
          assert.match(await progress.innerText(),/未受理.*没有明确回执.*不要开始计时/s);
          assert.match(await progress.innerText(),/撤回.*状态明确显示.*已撤回.*不能凭.*登录/s);
          assert.match(await progress.locator('[data-closure-pending]').innerText(),/清理中.*不等于已撤回.*也不等于清理完成.*不要重注册/);
          assert.match(await progress.innerText(),/清理完成与重注册.*冷静期到了也不等于.*清理完成/s);
          assert.match(await progress.innerText(),/先核对是原账号的同一笔申请.*不能用另一个账号的回执/s);
          assert.equal(await progress.locator('form,button,input,a').count(),0);
        }

        assert.equal(await input.inputValue(),term);
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
      await input.fill('卸载 残留');
      const guide=hits.getByRole('link',{name:'卸载或重装前先核对',exact:true});
      await input.press('Enter');
      assert.ok(await guide.evaluate(el=>el===document.activeElement));
      assert.equal(await guide.getAttribute('href'),'/download/#before-uninstall');
      await p.keyboard.press('Enter');
      await p.waitForURL('**/download/#before-uninstall');
      assert.ok(await p.locator('#before-uninstall').isVisible());
      await p.goBack({waitUntil:'load'});
      await p.waitForURL('**/help/**');
      await input.fill('无匹配的测试文字');
      assert.equal(await hits.isVisible(),false);
      assert.equal(await p.locator('#no-results').isVisible(),true);
      await input.fill('连接中断');
      assert.equal(await hits.isVisible(),false);
      assert.match(await feedback.textContent(),/1 条相关问题/);
    });
    for(const [topic,phrase,link,destination] of [
      ['install','被控电脑需要安装什么','返回下载中心 · 安装与校验','/download/#install-steps'],
      ['expiry','试用结束：查看购买步骤','试用结束：查看购买步骤','/pricing/#pricing-purchase']
    ])await each('Back from '+topic+' link restores FAQ filtered results',async p=>{
      await p.setViewportSize({width:320,height:650});
      await p.emulateMedia({reducedMotion:'reduce'});
      const input=p.locator('#faq-search');
      await input.fill(phrase);
      await input.press('Enter');
      await p.keyboard.press('Enter');
      const list=p.locator('#faq-list details:visible');
      assert.deepEqual(await list.evaluateAll(items=>items.map(x=>x.id)),[topic]);
      await p.locator('#'+topic).getByRole('link',{name:link,exact:true}).press('Enter');
      await p.waitForURL('**'+destination);
      assert.equal(await p.locator('main h1').isVisible(),true);
      await p.goBack({waitUntil:'load'});
      await p.waitForURL('**/help/');
      assert.equal(await input.inputValue(),phrase);
      assert.deepEqual(await list.evaluateAll(items=>items.map(x=>x.id)),[topic]);
      assert.match(await p.locator('#faq-feedback').textContent(),/找到 1 条/);
      await input.press('Enter');
      assert.equal(await p.evaluate(()=>document.activeElement.closest('details').id),topic);
      if(process.env.FAQ_BACK_SHOT&&topic==='install')
        await p.screenshot({path:process.env.FAQ_BACK_SHOT});
      await p.locator('#faq-clear').press('Enter');
      assert.equal(await input.inputValue(),'');
      assert.equal(await list.count(),8);
    });
    await each('generic installation FAQ offers separate platform answers and keeps keyboard focus through a hidden result',async p=>{
      await p.setViewportSize({width:320,height:650});
      await p.emulateMedia({reducedMotion:'reduce'});
      const search=p.locator('#faq-search');
      await search.fill('被控电脑需要安装什么');
      assert.deepEqual(await p.locator('#faq-list details:visible').evaluateAll(rows=>rows.map(el=>el.id)),['install']);
      await search.press('Enter');
      await p.keyboard.press('Enter');
      const nav=p.getByRole('navigation',{name:'按平台排查安装问题'});
      for(const name of ['Windows 安装帮助','Android 安装帮助','Apple 安装与续签帮助']){
        const shortcut=nav.getByRole('link',{name,exact:true});
        assert.equal(await shortcut.count(),1);
        assert.ok((await shortcut.boundingBox()).height>=44);
      }
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);
      if(process.env.QF_PLATFORM_FAQ_SHOT)await nav.screenshot({path:process.env.QF_PLATFORM_FAQ_SHOT});
      await nav.getByRole('link',{name:'Android 安装帮助',exact:true}).press('Enter');
      await p.waitForURL('**/help/#android-install-answer');
      await p.waitForFunction(()=>document.activeElement.id==='android-install-answer');
      assert.equal(await search.inputValue(),'');
      await p.keyboard.press('Tab');
      assert.equal(await p.getByRole('link',{name:'查看 Android 卸载或重装前须知',exact:true}).evaluate(el=>el===document.activeElement),true);
      await p.keyboard.press('Tab');
      assert.equal(await p.getByRole('link',{name:'返回 Android 安装指引'}).evaluate(el=>el===document.activeElement),true);
      await p.keyboard.press('Tab');
      const recovery=p.locator('#mobile').getByRole('link',{name:'安装包下载中断或校验不符',exact:true});
      assert.ok(await recovery.evaluate(el=>el===document.activeElement));
      assert.equal(await recovery.getAttribute('href'),'/download/#android-download-recovery');
      await nav.getByRole('link',{name:'Apple 安装与续签帮助',exact:true}).press('Enter');
      await p.waitForFunction(()=>document.activeElement.id==='apple-install-answer');
      assert.equal(new URL(p.url()).hash,'#apple-install-answer');
      await p.keyboard.press('Tab');
      assert.equal(await p.getByRole('link',{name:'返回 Apple 安装与续签指引'}).evaluate(el=>el===document.activeElement),true);
    });
    await t.test('platform answer shortcuts remain usable without scripts',async()=>{
      const p=await browser.newPage({viewport:{width:320,height:620},javaScriptEnabled:false});
      try{
        await p.goto(entry);
        await p.locator('#install summary').press('Enter');
        await p.getByRole('link',{name:'Android 安装帮助',exact:true}).press('Enter',{timeout:900});
        await p.waitForURL('**/help/#android-install-answer');
        assert.equal(await p.locator('#android-install-answer').isVisible(),true);
      }finally{await p.close();}
    });
    await each('搜索有明确名称，分词可跨标题与正文，状态区给出实际条数',async p=>{
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      await search.fill('  SHA-256　安装包  ',{timeout:2000});
      assert.deepEqual(await p.locator('#faq-list details:visible').evaluateAll(ns=>ns.map(n=>n.id)),['install','mobile','checksum']);
      assert.equal(await p.locator('#faq-feedback').textContent(),'找到 3 条相关问题。');
      assert.equal(await p.locator('#faq-feedback').getAttribute('role'),'status');
      const distance=await p.evaluate(()=>{
        const status=document.getElementById('faq-feedback').getBoundingClientRect();
        return document.getElementById('faq-list').getBoundingClientRect().top-status.bottom;
      });
      assert.ok(distance>=0&&distance<=32);
    });
    await each('零结果不冒充空 FAQ，键盘清空复原并将焦点留给搜索',async p=>{
      const search=p.locator('#faq-search');
      await search.fill('不存在的一项');
      assert.equal(await p.locator('#no-results').isVisible(),true);
      assert.equal(await p.locator('#faq-feedback').textContent(),'未找到相关问题。');
      await p.getByRole('button',{name:'清空搜索'}).press('Enter',{timeout:2000});
      assert.equal(await search.inputValue(),'');
      assert.equal(await p.locator('#faq-list details:visible').count(),8);
      assert.equal(await p.locator('#no-results').isVisible(),false);
      assert.equal(await p.evaluate(()=>document.activeElement.id),'faq-search');
    });
    await each('zero results lets ordinary users edit their existing query from the recovery area without navigating',async p=>{
      await p.setViewportSize({width:195,height:620});
      await p.emulateMedia({reducedMotion:'reduce'});
      const input=p.locator('#faq-search');
      const terms='未收录的使用问题';
      await input.fill(terms);
      const actions=p.locator('#no-results');
      const edit=actions.getByRole('button',{name:'返回修改关键词'});
      assert.equal(await edit.count(),1);
      assert.ok((await edit.boundingBox()).height>=44);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),195);
      const before=p.url();
      if(process.env.QF_FAQ_EDIT_SHOT)await actions.screenshot({path:process.env.QF_FAQ_EDIT_SHOT});
      await actions.getByRole('link',{name:'查看求助与反馈方式'}).focus();
      await p.keyboard.press('Tab');
      assert.equal(await edit.evaluate(el=>el===document.activeElement),true);
      await p.keyboard.press('Enter');
      assert.equal(await input.evaluate(input=>input===document.activeElement),true);
      assert.equal(await input.inputValue(),terms);
      assert.deepEqual(await input.evaluate(el=>[el.selectionStart,el.selectionEnd]),[0,terms.length]);
      assert.equal(p.url(),before);
      await p.keyboard.type('连接中断');
      assert.deepEqual(await p.locator('#faq-list details:visible').evaluateAll(xs=>xs.map(x=>x.id)),['connection']);
      assert.equal(await edit.isVisible(),false);
    });
    await each('中文输入法尚未选字时保留已有结果，提交后才过滤',async p=>{
      const search=p.locator('#faq-search');
      await search.evaluate(el=>{
        el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
        el.value='lianjie';
        el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
      });
      assert.equal(await p.locator('#faq-list details:visible').count(),8);
      await search.evaluate(el=>{
        el.value='连接中断';
        el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
      });
      assert.deepEqual(await p.locator('#faq-list details:visible').evaluateAll(ns=>ns.map(n=>n.id)),['connection']);
    });
    await each('从窄屏搜索的零结果跳至现有深链，恢复列表且打开对应答案',async p=>{
      await p.setViewportSize({width:320,height:590});
      await p.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
      await p.addStyleTag({content:'.faq-tools{font-size:200%}'});
      await p.locator('#faq-search').fill('不存在的一项');
      const inputBox=await p.locator('#faq-search').boundingBox();
      assert.ok(inputBox&&inputBox.width>=44);
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const box=await p.getByRole('button',{name:'清空搜索'}).boundingBox({timeout:2000});
      assert.ok(box&&box.height>=44);
      await p.locator('.support-shortcuts a[href="#connection"]').click();
      await p.waitForFunction(()=>document.getElementById('connection').open,{},{timeout:2500});
      assert.match(await p.locator('#connection').innerText(),/网络恢复只说明本机重新联网，不代表设备目录、远程服务或旧画面已恢复/);
      assert.equal(await p.locator('#faq-search').inputValue(),'');
      assert.equal(await p.locator('#faq-list details:visible').count(),8);
      assert.equal(await p.locator('#faq-feedback').textContent(),'已显示全部 8 条问题。');
    });
    for(const width of [195,320,1280]) await each(width+'px 零结果时键盘到达反馈说明并保留查询',async p=>{
      await p.setViewportSize({width,height:720});
      await p.emulateMedia({reducedMotion:'reduce'});
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      await search.fill('访客无法找到的测试词');
      const next=p.locator('#no-results').getByRole('link',{name:'查看求助与反馈方式'});
      assert.equal(await next.count(),1,'零结果只说联系官方，没有可操作的去向');
      await search.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'faq-clear');
      await p.keyboard.press('Tab');
      assert.equal(await next.evaluate(e=>document.activeElement===e),true);
      assert.ok((await next.boundingBox()).height>=44);
      assert.ok((await search.boundingBox()).width>=44);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      if(width===320&&process.env.EVIDENCE_DIR)await p.locator('#faq').screenshot({path:process.env.EVIDENCE_DIR+'/help-empty-320.png'});
      await p.keyboard.press('Enter');
      await p.waitForURL('**/#contact');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'contact');
      assert.match(await p.locator('#contact').textContent(),/反馈表单暂未开放/);
      assert.equal(await search.inputValue(),'访客无法找到的测试词');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.textContent.trim()),'查看反馈资料与脱敏清单');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.textContent.trim()),'查看反馈状态与送达的区别');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.textContent.trim()),'返回反馈说明');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.textContent.trim()),'继续查看求助渠道');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.textContent.trim()),'进入论坛');
      await search.fill('连接中断');
      assert.equal(await next.isVisible(),false);
    });
    await each('键盘 Enter 从筛选框进入首条结果，不打开答案或改历史',async p=>{
      await p.setViewportSize({width:320,height:620});
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      const feedback=p.locator('#faq-feedback');
      await search.fill('连接中断');
      assert.match(await feedback.textContent(),/1 条/);
      const prior=await p.evaluate(()=>[location.hash,history.length]);
      await search.press('Enter');
      assert.equal(await p.evaluate(()=>document.activeElement.parentElement.id),'connection','Enter 没有将焦点带到匹配结果');
      assert.equal(await p.locator('#connection').getAttribute('open'),null);
      assert.deepEqual(await p.evaluate(()=>[location.hash,history.length]),prior);
      if(process.env.EVIDENCE_DIR)await p.locator('#faq').screenshot({path:process.env.EVIDENCE_DIR+'/faq-first-result-320.png'});
      await p.keyboard.press('Enter');
      assert.equal(await p.locator('#connection').getAttribute('open'),'');
      assert.equal(await search.inputValue(),'连接中断');
    });
    await each('空搜索、无结果及中文选字时 Enter 不跳走',async p=>{
      const search=p.locator('#faq-search');
      await search.press('Enter');
      assert.equal(await search.evaluate(el=>document.activeElement===el),true);
      await search.fill('白名单不存在的搜索词');
      await search.press('Enter');
      assert.equal(await search.evaluate(el=>document.activeElement===el),true);
      assert.equal(await p.locator('#no-results').isVisible(),true);
      await search.fill('连接中断');
      await search.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));
      await search.press('Enter');
      assert.equal(await search.evaluate(el=>document.activeElement===el),true);
      await search.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
      await search.press('Enter');
      assert.equal(await p.evaluate(()=>document.activeElement.parentElement.id),'connection');
    });
    await each('Escape from a FAQ or guide result clears the filter and returns to search',async p=>{
      await p.setViewportSize({width:320,height:620});
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      for(const [term,locator] of [
        ['连接中断',p.locator('#connection summary')],
        ['找回密码',p.locator('#faq-topic-results a[href="#account-recovery"]')],
        ['没有匹配的测试词',p.locator('#no-results a[href="#contact"]')],
      ]){
        await search.fill(term);
        const prior=await p.evaluate(()=>[location.hash,history.length]);
        await locator.focus();
        await p.keyboard.press('Escape');
        assert.equal(await search.evaluate(el=>el===document.activeElement),true,term);
        assert.equal(await search.inputValue(),'',term);
        assert.deepEqual(await p.evaluate(()=>[location.hash,history.length]),prior);
        assert.match(await p.locator('#faq-feedback').textContent(),/已显示全部/);
      }
    });
    await each('Escape returns from a link inside an opened FAQ answer to search',async p=>{
      await p.setViewportSize({width:320,height:620});
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      await search.fill('被控电脑需要安装什么');
      await search.press('Enter');
      await p.keyboard.press('Enter');
      const answer=p.locator('#install');
      assert.equal(await answer.evaluate(el=>el.open),true);
      await p.keyboard.press('Tab');
      const action=answer.getByRole('link',{name:'返回下载中心 · 安装与校验'});
      assert.equal(await action.evaluate(el=>document.activeElement===el),true);
      await p.keyboard.press('Escape');
      assert.equal(await search.evaluate(el=>document.activeElement===el),true);
      assert.equal(await search.inputValue(),'');
      assert.match(await p.locator('#faq-feedback').textContent(),/已显示全部/);
      assert.equal(await answer.evaluate(el=>el.open),true);
      assert.equal(new URL(p.url()).hash,'');
    });
    await each('FAQ Escape respects modifiers, input composition and unrelated controls',async p=>{
      const search=p.locator('#faq-search');
      await search.fill('连接中断');
      const result=p.locator('#connection summary');
      for(const fixture of [{altKey:true},{ctrlKey:true},{metaKey:true},{shiftKey:true},{isComposing:true}]){
        const allowed=await result.evaluate((el,fixture)=>el.dispatchEvent(new KeyboardEvent('keydown',{
          key:'Escape',bubbles:true,cancelable:true,...fixture,
        })),fixture);
        assert.equal(allowed,true);
        assert.equal(await search.inputValue(),'连接中断');
      }
      const outside=p.getByRole('link',{name:'查看四端更新与排查',exact:true});
      await outside.press('Escape');
      assert.equal(await search.inputValue(),'连接中断');
      await search.press('Escape');
      assert.equal(await search.inputValue(),'');
    });
    for(const width of [195,320,1280]) await each(width+'px 从反馈说明回到常见问题并保留查询',async p=>{
      await p.setViewportSize({width,height:720});
      await p.emulateMedia({reducedMotion:'reduce'});
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      await search.fill('访客无法找到的测试词');
      const toContact=p.locator('#no-results a');
      await toContact.press('Enter');
      await p.waitForURL('**/#contact');
      const back=p.locator('#contact').getByRole('link',{name:'返回常见问题'});
      assert.equal(await back.count(),1,'反馈说明缺少返回常见问题的入口');
      const bounds=await back.boundingBox();
      assert.ok(bounds&&bounds.height>=44);
      if(width===320&&process.env.QF_RETURN_SCREENSHOT) {
        await p.setViewportSize({width:320,height:850});
        await back.focus();
        await p.locator('#contact').evaluate(e=>e.scrollIntoView({block:'start'}));
        await p.screenshot({path:process.env.QF_RETURN_SCREENSHOT});
      }
      await back.press('Enter');
      await p.waitForURL('**/#faq');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'faq');
      assert.equal(await search.inputValue(),'访客无法找到的测试词');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'faq-search');
      await search.fill('连接中断');
      assert.equal(await p.locator('#no-results').isVisible(),false);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
    });
    await each('when public feedback is closed an account appeal has a separate keyboard route, no forum visit',async p=>{
      await p.setViewportSize({width:195,height:720});
      await p.emulateMedia({reducedMotion:'reduce'});
      const search=p.locator('#faq-search');
      await search.fill('未收录的账号问题');
      await p.locator('#no-results a').press('Enter');
      await p.waitForURL('**/#contact');
      const support=p.locator('#contact');
      assert.match(await support.innerText(),/反馈表单暂未开放/);
      assert.equal(await support.locator('form, input, a[href^="mailto:"]').count(),0);
      const separate=support.getByRole('link',{name:'查看账号受限与申诉路径',exact:true});
      assert.equal(await separate.count(),1);
      assert.ok((await separate.boundingBox()).height>=44);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),195);
      if(process.env.QF_APPEAL_SHOT)await separate.locator('..').screenshot({path:process.env.QF_APPEAL_SHOT});
      await separate.press('Enter');
      await p.waitForURL('**/#account-appeal-steps');
      await p.waitForFunction(()=>document.activeElement.id==='account-appeal-steps');
      const answer=p.locator('#account-appeal-steps');
      assert.match(await answer.innerText(),/查询密钥.*申诉进度/);
      assert.equal(await search.inputValue(),'');
    });
    await t.test('account appeal help lives on the public site and opens with scripts disabled',async()=>{
      const p=await browser.newPage({javaScriptEnabled:false,viewport:{width:320,height:700}});
      try{
        await p.goto(entry+'#contact');
        await p.getByRole('link',{name:'查看账号受限与申诉路径',exact:true}).press('Enter',{timeout:1000});
        await p.waitForURL('**/#account-appeal-steps');
        assert.equal(await p.locator('#account-appeal-steps').isVisible(),true);
      }finally{await p.close();}
    });
    for(const [width,javaScriptEnabled] of [[320,true],[1280,true],[320,false]]) await t.test(
      'feedback checklist is keyboard reachable and has no submission '+width+' JS='+javaScriptEnabled,async()=>{
        const p=await browser.newPage({viewport:{width,height:720},javaScriptEnabled});
        p.setDefaultTimeout(2200);
        const outside=[];
        await p.route('**/*',r=>{
          const req=r.request();
          if(req.method()==='GET'&&new URL(req.url()).origin===new URL(entry).origin)return r.continue();
          outside.push(req.method());return r.abort();
        });
        try{
          await p.goto(entry+'#contact');
          await p.waitForFunction(()=>document.activeElement.id==='contact');
          const contact=p.locator('#contact'), check=p.locator('#feedback-privacy-checklist');
          const jump=contact.getByRole('link',{name:'查看反馈资料与脱敏清单',exact:true});
          assert.equal(await jump.count(),1);
          await p.keyboard.press('Tab');
          assert.ok(await jump.evaluate(el=>el===document.activeElement));
          await p.keyboard.press('Enter');
          await p.waitForURL(u=>u.hash==='#feedback-privacy-checklist');
          assert.ok(await check.evaluate(el=>el===document.activeElement));
          const steps=await check.getByRole('listitem').allTextContents();
          assert.equal(steps.length,3);
          assert.match(steps[0],/本机.*平台.*版本.*复现/);
          assert.match(steps[1],/截图非必需.*遮住账号、设备编号和远程画面/s);
          assert.match(steps[2],/密码、验证码、完整密钥.*日志原件/s);
          const versions=check.locator('#feedback-version-sources');
          assert.equal(await versions.count(),1);
          assert.deepEqual(await versions.locator('dt').allTextContents(),['Windows','Android','iPhone / iPad','网页']);
          const sources=await versions.locator('dd').allTextContents();
          assert.match(sources[0],/查看本机安装版本/);
          assert.match(sources[1],/帮助.*查看本机安装版本/);
          assert.match(sources[2],/设置.*本机应用版本.*构建号/);
          assert.match(sources[3],/登录页.*登录服务不可用.*查看当前网页构建标识/);
          assert.match(sources[3],/我的.*帮助与反馈.*当前网页构建标识.*不是本机安装版本/);
          assert.match(await check.locator('#feedback-version-note').innerText(),/未读取.*不要拿官网发布版本代替/);
          assert.equal(await versions.locator('button,form,input,a[href^="http"]').count(),0);
          assert.equal(await contact.locator('form,input,textarea,a[href^="mailto:"]').count(),0);
          const back=contact.getByRole('link',{name:'返回反馈说明',exact:true});
          await p.keyboard.press('Tab');
          assert.ok(await back.evaluate(el=>el===document.activeElement));
          await p.keyboard.press('Enter');
          await p.waitForURL(u=>u.hash==='#contact');
          assert.ok(await contact.evaluate(el=>el===document.activeElement));
          assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          assert.deepEqual(outside,[]);
        }finally{await p.close();}
      });
    await t.test('JS 关闭时反馈说明也可返回并继续键盘浏览',async()=>{
      const p=await browser.newPage({javaScriptEnabled:false,viewport:{width:320,height:720}});
      try{
        await p.goto(entry+'#contact');
        const back=p.locator('#contact').getByRole('link',{name:'返回常见问题'});
        assert.equal(await back.count(),1,'无 JS 时也要有原生返回链接');
        await back.press('Enter');
        await p.waitForURL('**/#faq');
        assert.equal(await p.evaluate(()=>document.activeElement.id),'faq');
        await p.keyboard.press('Tab');
        assert.equal(await p.evaluate(()=>document.activeElement.parentElement.id),'install');
      }finally{await p.close();}
    });
    await t.test('JS 关闭仍能浏览所有原生问答且不展示无效搜索',async()=>{
      const page=await browser.newPage({javaScriptEnabled:false});
      try{
        await page.goto(entry);
        assert.equal(await page.locator('#faq-search').isVisible(),false);
        assert.equal(await page.locator('#faq-list details:visible').count(),8);
        await page.locator('#connection summary').click();
        assert.equal(await page.locator('#connection > .detail-body > p').isVisible(),true);
        assert.equal(await page.locator('#directory-recovery').isVisible(),true);
      }finally{await page.close();}
    });
  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
});
