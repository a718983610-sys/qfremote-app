'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(process.env.QFR_WINDOWS_ROOT||path.join(__dirname,'..'));
const origin = 'https://windows-help-topic-index.invalid';
const types = {'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('Windows public help returns to the same topic so Tab continues to the next topic',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for (const [width,javaScriptEnabled] of [[320,true],[960,true],[320,false]])await t.test(width+'px JS '+javaScriptEnabled,async()=>{
    const p=await browser.newPage({viewport:{width,height:610},reducedMotion:'reduce',javaScriptEnabled});
    p.setDefaultTimeout(2500);
    const external=[],errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.addInitScript(()=>{
      window.copyCalls=0; window.helpWrites=[];
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{copyCalls++; helpWrites.push(value);}}});
    });
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET'){external.push(u.href);return route.abort();}
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await p.goto(origin+'/product-desktop.html');
      const section=p.locator('#official-feedback');
      await section.getByText('帮助与反馈',{exact:true}).press('Enter');
      const topics=section.getByRole('navigation',{name:'按主题查看帮助'});
      assert.equal(await topics.count(),1);
      const checks=[
        ['反馈','official-feedback','https://qfremote.top/help/#contact'],
        ['账号恢复','account-recovery','https://qfremote.top/help/#account-recovery'],
        ['登录服务不可用','login-service-help','https://qfremote.top/help/#login-service-unavailable'],
        ['权益与到期','entitlement-help','https://qfremote.top/help/#expiry-next-steps'],
        ['已付款或权益未核对','entitlement-order','https://qfremote.top/help/#entitlement-unconfirmed'],
        ['设备目录','directory-recovery','https://qfremote.top/help/#directory-recovery'],
        ['断网恢复','network-recovery','https://qfremote.top/help/#network-recovery'],
        ['停止查看与撤销授权','device-permissions','https://qfremote.top/help/#stop-or-revoke'],
        ['账户注销','account-closure','https://qfremote.top/help/#account-closure'],
        ['API 预览说明','api-preview-help','https://qfremote.top/help/#api-manual-preview'],
      ];
      const topicLink=name=>topics.getByRole('link',{name,exact:true});
      const returnToTitle=topics.getByRole('link',{name:'返回帮助与反馈标题',exact:true});
      await p.keyboard.press('Tab');
      for(const [i,[name,id,url]] of checks.entries()){
        const jump=topicLink(name);
        assert.ok(await jump.evaluate(el=>el===document.activeElement),name+' should be reached by Tab');
        assert.ok((await jump.boundingBox()).height>=44);
        await p.keyboard.press('Enter');
        await p.waitForURL(url=>url.hash==='#'+id+'-note');
        assert.equal(await p.evaluate(()=>document.activeElement.id),id+'-note');
        if(id==='api-preview-help'){
          assert.match(await section.locator('#api-preview-help-note').innerText(),/尚未开放.*不生成密钥/);
          assert.match(await section.locator('#api-preview-help-note').innerText(),/复制地址.*浏览器.*不会发起下载/);

        }
        if(id==='entitlement-help'){
          assert.match(await section.locator('#entitlement-help-note').innerText(),/不代表会员已过期.*以原账号.*实际状态为准/);
        }
        if(id==='account-closure'){
          assert.match(await section.locator('#account-closure-note').innerText(),/说明不是受理回执.*15 天.*不生效/);
        }
        await p.keyboard.press('Tab');
        const input=section.locator('#'+id+'-url');
        assert.ok(await input.evaluate(el=>el===document.activeElement&&el.readOnly));
        assert.equal(await input.inputValue(),url);
        await p.keyboard.press('Tab');
        assert.ok(await p.evaluate(()=>document.activeElement.matches('button[data-help-copy]')));
        await p.keyboard.press('Tab');
        if(id==='official-feedback'){
          const checklist=section.getByRole('textbox',{name:'官方反馈脱敏清单地址',exact:true});
          assert.equal(await checklist.count(),1);
          assert.ok(await checklist.evaluate(el=>el.readOnly&&el===document.activeElement));
          assert.equal(await checklist.inputValue(),'https://qfremote.top/help/#feedback-privacy-checklist');
          await p.keyboard.press('Tab');
          const copyChecklist=section.getByRole('button',{name:'复制反馈脱敏清单地址',exact:true});
          assert.ok(await copyChecklist.evaluate(el=>el===document.activeElement));
          await p.keyboard.press('Tab');
        }
        const back=section.getByRole('link',{name:'返回帮助主题目录：'+name,exact:true});
        assert.equal(await back.count(),1,name+' needs a nearby return link');
        assert.ok((await back.boundingBox()).height>=44);
        assert.ok(await back.evaluate(el=>el===document.activeElement),true);
        await p.keyboard.press('Enter');
        await p.waitForURL(url=>url.hash!=='#'+id+'-note');
        assert.equal(await jump.evaluate(el=>el===document.activeElement),true,name+' return must focus its exact topic link');
        assert.equal(new URL(p.url()).hash,'#'+await jump.getAttribute('id'));
        const returnedBounds=await jump.boundingBox();
        assert.ok(returnedBounds.y>=4,name+' return must leave room for its focus outline');
        if(id==='api-preview-help'&&width===320&&javaScriptEnabled&&process.env.QFR_HELP_TOPIC_SHOT)
          await p.screenshot({path:process.env.QFR_HELP_TOPIC_SHOT});
        await p.keyboard.press('Tab');
        const next=i+1<checks.length ? topicLink(checks[i+1][0]) : returnToTitle;
        assert.equal(await next.evaluate(el=>el===document.activeElement),true,name+' return must continue to the next topic');
      }
      const helpHeader=section.locator('summary');
      // A keyboard user at the topic index need not tab through all topic bodies to close it.
      const helpBack=returnToTitle;
      assert.equal(await helpBack.count(),1);
      assert.ok((await helpBack.boundingBox()).height>=44);
      await p.keyboard.press('Enter');
      assert.ok(await helpHeader.evaluate(el=>document.activeElement===el));
      await p.keyboard.press('Enter');
      assert.equal(await section.evaluate(el=>el.open),false);

      const removal=p.locator('#windows-removal-help'), removalHeader=removal.locator('summary');
      await removalHeader.press('Enter');
      const removalBack=removal.getByRole('link',{name:'返回卸载指引标题',exact:true});
      assert.equal(await removalBack.count(),1);
      assert.ok((await removalBack.boundingBox()).height>=44);
      await removal.locator('button[data-help-copy]').focus();
      await p.keyboard.press('Tab');
      assert.ok(await removalBack.evaluate(el=>document.activeElement===el));
      await p.keyboard.press('Enter');
      assert.ok(await removalHeader.evaluate(el=>document.activeElement===el));
      await p.keyboard.press('Enter');
      assert.equal(await removal.evaluate(el=>el.open),false);
      assert.equal(await p.evaluate(()=>window.copyCalls??0),0);
      const update=p.locator('#windows-update-help');
      const updateTitle=update.getByText('Windows 更新失败排查',{exact:true});
      await updateTitle.press('Enter',{timeout:1000});
      const updateURL=update.getByRole('textbox',{name:'Windows 官网更新排查地址',exact:true});
      await p.keyboard.press('Tab');
      assert.ok(await updateURL.evaluate(el=>el===document.activeElement&&el.readOnly));
      const expected='https://qfremote.top/download/#upgrade-windows';
      assert.equal(await updateURL.inputValue(),expected);
      assert.equal(await p.evaluate(()=>window.copyCalls??0),0);
      const updateCopy=update.getByRole('button',{name:'复制 Windows 更新排查地址',exact:true});
      if(javaScriptEnabled){
        await updateCopy.press('Enter');
        await update.getByRole('status').getByText('已复制官方地址。',{exact:true}).waitFor();
        assert.deepEqual(await p.evaluate(()=>window.helpWrites),[expected]);
      }
      const updateBack=update.getByRole('link',{name:'返回更新排查标题',exact:true});
      await updateBack.press('Enter');
      await p.waitForFunction(()=>document.activeElement.id==='windows-update-title');
      await p.keyboard.press('Enter');
      assert.equal(await update.evaluate(el=>el.open),false);

      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.deepEqual(external,[]);
      assert.deepEqual(errors,[]);
    }finally{await p.close();}
  });
});
