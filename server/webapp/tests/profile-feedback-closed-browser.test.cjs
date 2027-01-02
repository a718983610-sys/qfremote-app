'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const official=path.resolve(__dirname,'../../../website/official');
const origin='https://feedback-review.invalid', firstParty='https://qfremote.top';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};
test('ordinary profile feedback never sends users to a public forum or suggests receipt',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const asset=JSON.parse(await fs.readFile(path.join(root,'ASSETS.json'),'utf8')).files['app.js'];
  for(const [width,unlabelled] of [[390,false],[1280,false],[320,false],[320,true]]) await t.test('width '+width+(unlabelled?' missing build marker':''),async()=>{
    const ctx=await browser.newContext({viewport:{width,height:790}});
    const seen=[];
    await ctx.addInitScript(()=>{
      window.feedbackCopyWrites=0;
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{window.feedbackCopyWrites++;}}});
    });
    await ctx.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(req.method()!=='GET'){seen.push(req.method()+' '+u.pathname);return route.abort();}
      if(u.origin===origin){
        if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
        if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,user:'fixture',displayName:'普通用户',devices:[]}});
        if(u.pathname==='/license/api/transfers')return route.fulfill({json:{ok:true,incoming:[]}});
        if(u.pathname==='/release.json'||u.pathname.startsWith('/api/qfr-feedback')||u.pathname.startsWith('/forum/')){seen.push(u.pathname);return route.abort();}
      }
      const source=u.origin===origin?root:u.origin===firstParty?official:null;
      if(!source){seen.push(u.origin);return route.abort();}
      const reqPath=u.origin===origin&&u.pathname==='/unlabelled-build.js'?'/'+asset:u.pathname;
      const file=path.resolve(source,'.'+reqPath+(reqPath.endsWith('/')?'index.html':''));
      if(!file.startsWith(source+path.sep))return route.abort();
      try{
        const body=unlabelled&&u.origin===origin&&u.pathname==='/index.html'
          ? (await fs.readFile(file,'utf8')).replace(asset,'unlabelled-build.js') : await fs.readFile(file);
        return await route.fulfill({body,contentType:types[path.extname(file)]});
      }
      catch{return route.fulfill({status:404,body:''});}
    });
    try {
      const p=await ctx.newPage();p.setDefaultTimeout(3200);
      await p.goto(origin+'/index.html#profile');
      const row=p.locator('#pfSec [data-action="feedback"]');
      await row.waitFor();
      assert.match(await row.innerText(),/反馈表单暂未开放/);
      assert.doesNotMatch(await row.innerText(),/进入处理队列/);
      await row.press('Enter');
      await p.waitForURL(/#feedback$/);
      const panel=p.locator('#qfFeedbackStatus');
      await panel.waitFor();
      assert.match(await panel.innerText(),/本页不会提交问题|本页不会发送反馈/);
      assert.match(await panel.innerText(),/公开论坛不能代替私密反馈；不要发账号、订单凭证或完整密钥。/);
      assert.equal(await panel.locator('form,textarea,a[href^="mailto:"]').count(),0);
      assert.match(await panel.innerText(),/无法确认截图已脱敏时，改用文字描述，不附图。/);
      assert.match(await panel.innerText(),/只记版本、时间和复现步骤.*遮住账号、设备编号和远程画面.*另存处理后的副本.*重新打开.*不要发送原图/s);
      assert.equal(await p.locator('#view h1').evaluate(el=>el===document.activeElement),true);
      const loadedBuild=asset.match(/^app-([0-9a-f]{8})\.js$/)[1];
      const field=panel.getByRole('textbox',{name:'当前网页构建标识',exact:true});
      const select=panel.getByRole('button',{name:'选取当前网页构建标识',exact:true});
      if(unlabelled){
        assert.match(await panel.innerText(),/当前网页构建标识：未读取/);
        assert.match(await panel.innerText(),/先保存输入并结束当前会话，再手动刷新一次。仍看不到就记录“未读取”/);
        assert.equal(await field.count(),0);
        assert.equal(await select.count(),0,'do not offer to select a missing build or a release number');
        assert.ok(await panel.getByRole('link',{name:'查看反馈资料与脱敏清单',exact:true}).isVisible());
        assert.deepEqual(seen,[]);
        assert.equal(await p.evaluate(()=>window.feedbackCopyWrites),0);
        return;
      }
      assert.equal(await select.count(),1,'a touch user needs an explicit way to select the current build');
      assert.ok((await select.boundingBox()).height>=44);
      assert.equal(await select.getAttribute('type'),'button');
      assert.equal(await select.getAttribute('aria-controls'),'qfFeedbackBuild');
      assert.equal(await field.count(),1,'the feedback page itself must show the loaded build');
      assert.equal(await field.inputValue(),loadedBuild);
      assert.equal(await field.getAttribute('readonly'),'');
      assert.match(await panel.locator('#qfFeedbackBuildNote').innerText(),/不是电脑或手机的安装版本.*不会复制或提交/s);
      await p.keyboard.press('Tab');
      assert.deepEqual(await field.evaluate(el=>[
        document.activeElement===el,el.selectionStart,el.selectionEnd
      ]),[true,0,loadedBuild.length]);
      await field.evaluate(el=>el.setSelectionRange(1,1));
      await p.keyboard.press('Tab');
      assert.ok(await select.evaluate(el=>el===document.activeElement));
      const hrefBefore=p.url();
      const historyBefore=await p.evaluate(()=>history.length);
      await p.keyboard.press('Enter');
      assert.deepEqual(await field.evaluate(el=>[
        el===document.activeElement,el.selectionStart,el.selectionEnd
      ]),[true,0,loadedBuild.length]);
      assert.equal(p.url(),hrefBefore);
      assert.equal(await p.evaluate(()=>history.length),historyBefore);
      assert.equal(await p.evaluate(()=>window.feedbackCopyWrites),0);
      const [child]=await Promise.all([ctx.waitForEvent('page'),panel.getByRole('link',{name:'查看官方反馈说明'}).press('Enter')]);
      await child.waitForURL(firstParty+'/help/#contact',{waitUntil:'domcontentloaded'});
      assert.match(await child.locator('#contact').innerText(),/官网反馈表单暂未开放/);
      assert.equal(await child.locator('#contact form,#contact a[href^="mailto:"]').count(),0);
      const privacy=child.locator('#feedback-privacy-checklist');
      assert.equal(await privacy.getByRole('heading',{name:'截图与反馈资料怎么准备'}).isVisible(),true);
      assert.match(await privacy.innerText(),/遮住账号、设备编号和远程画面/);
      const checklistSteps=await privacy.getByRole('listitem').allTextContents();
      assert.match(checklistSteps[1],/把不相关区域裁掉.*不透明色块.*导出为新的图片.*重新打开.*不要发送原图/s);
      assert.match(checklistSteps[1],/地址栏.*通知/);
      assert.equal(await privacy.locator('form,input,textarea,a').count(),0);
      await child.close();
      const privacyLink=panel.getByRole('link',{name:'查看反馈资料与脱敏清单',exact:true});
      assert.equal(await privacyLink.count(),1);
      assert.equal(await privacyLink.getAttribute('href'),firstParty+'/help/#feedback-privacy-checklist');
      assert.equal(await privacyLink.getAttribute('target'),'_blank');
      assert.match(await privacyLink.getAttribute('rel'),/noreferrer/);
      const [checklistPage]=await Promise.all([ctx.waitForEvent('page'),privacyLink.press('Enter')]);
      await checklistPage.waitForURL(firstParty+'/help/#feedback-privacy-checklist',{waitUntil:'domcontentloaded'});
      await checklistPage.waitForFunction(()=>document.activeElement.id==='feedback-privacy-checklist');
      const checklist=checklistPage.locator('#feedback-privacy-checklist');
      assert.equal(await checklist.getByRole('listitem').count(),3);
      assert.equal(await checklistPage.locator('#contact form,#contact input').count(),0);
      await checklistPage.getByRole('link',{name:'返回反馈说明',exact:true}).press('Enter');
      await checklistPage.waitForURL(firstParty+'/help/#contact');
      assert.match(await checklistPage.locator('#contact').innerText(),/官网反馈表单暂未开放/);
      await checklistPage.close();
      assert.ok(await privacyLink.evaluate(el=>el===document.activeElement));
      const permissionLink=panel.getByRole('link',{name:'查看停止查看与撤销授权说明',exact:true});
      assert.equal(await permissionLink.count(),1);
      assert.equal(await permissionLink.getAttribute('href'),firstParty+'/help/#stop-or-revoke');
      assert.equal(await permissionLink.getAttribute('target'),'_blank');
      assert.match(await permissionLink.getAttribute('rel'),/noreferrer/);
      const [permissionPage]=await Promise.all([ctx.waitForEvent('page'),permissionLink.press('Enter')]);
      await permissionPage.waitForURL(firstParty+'/help/#stop-or-revoke',{waitUntil:'domcontentloaded'});
      const permission=permissionPage.locator('#stop-or-revoke');
      assert.match(await permission.innerText(),/停止查看不等于撤销授权.*不会修改权限/s);
      assert.equal(await permission.locator('button,form,input').count(),0);
      await permissionPage.close();
      assert.ok(await permissionLink.evaluate(el=>el===document.activeElement));
      await p.goBack();
      await row.waitFor();
      assert.ok(await row.evaluate(el=>el===document.activeElement),'browser Back restores the feedback opener');
      await row.press('Enter');
      await panel.getByRole('link',{name:'返回「我的」',exact:true}).press('Enter');
      await row.waitFor();
      assert.ok(await row.evaluate(el=>el===document.activeElement),'explicit return restores the feedback opener');
      if(width===390){
        await p.clock.install();
        await row.scrollIntoViewIfNeeded();
        await row.press('Enter');
        await panel.waitFor();
        await p.clock.pauseAt(await p.evaluate(()=>Date.now()+300));
        await panel.getByRole('link',{name:'返回「我的」',exact:true}).press('Enter');
        await p.waitForURL(/#profile$/);
        await p.waitForFunction(()=>document.activeElement.matches('#pfSec [data-action="feedback"]'));
        assert.ok(await p.evaluate(()=>window.scrollY>100),'test needs a saved position away from the top');
        const length=await p.evaluate(()=>history.length);
        // Move the viewport before the queued restoration frame can run.
        await p.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
        assert.equal(await p.evaluate(()=>window.scrollY),0);
        await p.evaluate(()=>{
          const original=window.scrollTo;
          const writes=[];
          window.reviewLateScroll=writes;
          window.scrollTo=function(...args){
            const nextY=typeof args[0]==='number'?args[1]:args[0]?.top;
            if(nextY!=null&&nextY!==window.scrollY)writes.push(nextY);
            return original.apply(window,args);
          };
          window.reviewRemoveScrollSpy=()=>{window.scrollTo=original;};
        });
        await p.clock.runFor(34);
        // A second callback may scroll back to zero after the first jump.
        // Verify the absence of both writes, not merely the final position.
        assert.deepEqual(await p.evaluate(()=>window.reviewLateScroll),[],'late restorations moved the viewport');
        assert.equal(await p.evaluate(()=>window.scrollY),0,'a late restore must not undo a deliberate scroll');
        await p.evaluate(()=>window.reviewRemoveScrollSpy());
        assert.equal(await p.evaluate(()=>history.length),length);
        await p.clock.resume();
      }
      const useLocalGuide=async(dialog,name,url)=>{
        const summary=dialog.locator('summary').filter({hasText:'手动查看官网说明地址'});
        const pages=ctx.pages().length;
        const before=p.url();
        await ctx.setOffline(true);
        assert.ok(await summary.evaluate(el=>el.offsetHeight>=44));
        await summary.press('Enter');
        const address=dialog.getByRole('textbox',{name,exact:true});
        assert.equal(await address.inputValue(),url);
        assert.equal(await address.getAttribute('readonly'),'');
        assert.equal(await dialog.locator('input[type=password],form').count(),0);
        await p.keyboard.press('Tab');
        assert.deepEqual(await address.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,0,url.length]);
        const close=dialog.getByRole('button',{name:'收起官网说明地址',exact:true});
        await p.keyboard.press('Tab');
        assert.equal(await close.evaluate(el=>el===document.activeElement),true);
        await p.keyboard.press('Enter');
        assert.equal(await address.isVisible(),false);
        assert.equal(await summary.evaluate(el=>el===document.activeElement),true);
        assert.equal(ctx.pages().length,pages);
        assert.equal(p.url(),before);
        assert.equal(await p.evaluate(()=>window.feedbackCopyWrites),0);
        assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await ctx.setOffline(false);
      };
      const change=p.locator('#pfSec [data-action="change-password"]');
      await change.press('Enter');
      const recovery=p.getByRole('link',{name:'查看官方账号恢复说明',exact:true});
      assert.equal(await recovery.getAttribute('href',{timeout:1500}),firstParty+'/help/#account-recovery');
      assert.match(await recovery.getAttribute('rel'),/noreferrer/);
      await useLocalGuide(p.getByRole('dialog'),'官网账号恢复说明地址',firstParty+'/help/#account-recovery');
      const [recoveryPage]=await Promise.all([ctx.waitForEvent('page'),recovery.press('Enter')]);
      await recoveryPage.waitForURL(firstParty+'/help/#account-recovery',{waitUntil:'domcontentloaded'});
      await recoveryPage.locator('#account-recovery').waitFor();
      assert.equal(await recoveryPage.locator('input[type=password]').count(),0);
      await recoveryPage.close();
      await p.getByRole('button',{name:'知道了',exact:true}).press('Enter');
      assert.ok(await change.evaluate(el=>el===document.activeElement));
      const deleteAccount=p.locator('#pfSec [data-action="delete-account"]');
      await deleteAccount.press('Enter');
      const closure=p.getByRole('link',{name:'查看账户注销说明',exact:true});
      const modal=p.getByRole('dialog');
      assert.match(await modal.innerText(),/说明不是受理回执.*15 天.*当前不生效/);
      assert.equal(await modal.getByRole('button',{name:'知道了',exact:true}).count(),1);
      assert.equal(await modal.getByRole('button',{name:/提交|撤回|确认注销/}).count(),0);
      assert.equal(await closure.getAttribute('href',{timeout:1500}),firstParty+'/help/#account-closure');
      await useLocalGuide(modal,'官网账户注销说明地址',firstParty+'/help/#account-closure');
      const [closurePage]=await Promise.all([ctx.waitForEvent('page'),closure.press('Enter')]);
      await closurePage.waitForURL(firstParty+'/help/#account-closure',{waitUntil:'domcontentloaded'});
      const instructions=closurePage.locator('#account-closure');
      assert.match(await instructions.innerText(),/15 天.*执行开关默认关闭.*不会提交或撤回申请.*不会开始 15 天计划.*不会清理数据/s);
      const prep=instructions.locator('#account-closure-prep');
      assert.equal(await prep.count(),1);
      assert.match(await prep.innerText(),/先保存.*未见受理回执.*不算已受理/s);
      assert.match(await prep.innerText(),/不要以卸载.*作为.*数据已经清理的凭证/s);
      assert.equal(await prep.locator('a,button,form,input').count(),0);
      assert.equal(await instructions.locator('form,input,button').count(),0);
      await closurePage.close();
      await modal.getByRole('button',{name:'知道了',exact:true}).press('Enter');
      assert.ok(await deleteAccount.evaluate(el=>el===document.activeElement));
      assert.deepEqual(seen,[]);
      assert.equal(await p.evaluate(()=>window.feedbackCopyWrites),0);
      await p.goto(origin+'/index.html#feedback');
      await p.locator('#qfFeedbackStatus').waitFor();
      assert.equal(await field.inputValue(),loadedBuild,'direct route works without profile navigation');
    }finally{await ctx.close();}
  });
});
