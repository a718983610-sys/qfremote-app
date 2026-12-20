'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT || path.join(__dirname,'..')), origin='https://eligibility-guide.invalid';
const official=path.resolve(__dirname,'../../../website/official'), guideOrigin='https://qfremote.top';
const scheme={'.html':'text/html','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml'};
test('ordinary Web visitors are not directed to buy again when eligibility is unconfirmed',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [code, title, width] of [['PENDING','网页版资格待确认',390],['G2','试用已到期',1280],['G4','网页版尚未开通',320],['G5','密钥已过期',390]])await t.test(code,async()=>{
    const context=await browser.newContext({viewport:{width,height:720}});
    const p=await context.newPage();
    const writes=[],external=[];
    let holdRecheck=false,release,rechecks=0;
    await context.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin&&u.origin!==guideOrigin){external.push(u.href);return route.abort();}
      if(req.method()!=='GET'){writes.push(u.pathname);return route.abort();}
      if(u.origin===origin&&u.pathname==='/license/api/me'){
        if(holdRecheck){
          rechecks++;
          await new Promise(resolve=>{release=resolve;});
        }
        return route.fulfill({json:code==='PENDING'?
          {ok:true,username:'fixture',hasKey:true}:
          {ok:true,username:'fixture',hasKey:true,webEnabled:false,decision:{allow:false,code}}});
      }
      const source=u.origin===origin?root:official;
      const f=path.resolve(source,'.'+(u.pathname.endsWith('/')?u.pathname+'index.html':u.pathname));
      if(!f.startsWith(source+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:scheme[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await p.goto(origin+'/');
      await p.getByRole('heading',{name:title,exact:true}).waitFor();
      const pending=code==='PENDING';
      const anchor=pending?'entitlement-unconfirmed':'expiry-next-steps';
      const guide=p.getByRole('link',{name:pending?'查看权益待确认与原订单核对说明':'查看权益与到期说明',exact:true});
      assert.equal(await guide.getAttribute('href',{timeout:1300}),'https://qfremote.top/help/#'+anchor);
      assert.equal(await guide.getAttribute('target'),'_blank');
      assert.match(await guide.getAttribute('rel'),/noopener noreferrer/);
      const manual=p.locator('#gt-public-help');
      assert.equal(await manual.count(),1,'public help must remain reachable without a popup');
      const summary=manual.locator('summary');
      assert.ok((await summary.boundingBox()).height>=44);
      await summary.press('Enter');
      await p.keyboard.press('Tab');
      const field=manual.getByRole('textbox',{name:pending?'官方权益待确认与原订单核对说明地址':'官方权益与到期说明地址'});
      assert.equal(await field.inputValue(),await guide.getAttribute('href'));
      assert.ok(await field.evaluate(el=>el.readOnly&&el===document.activeElement&&el.selectionStart===0&&el.selectionEnd===el.value.length));
      if(code==='G4'){
        const direct=p.getByRole('link',{name:'打开官网查看客户端下载',exact:true});
        assert.equal(await direct.getAttribute('href'),'https://qfremote.top/download/#download-release-title');
        assert.match(await p.locator('#gt-info').innerText(),/没有必要重新注册/);
      }
      await summary.press('Enter');
      assert.equal(await field.isVisible(),false);
      assert.ok(await summary.evaluate(el=>el===document.activeElement));
      if(code==='PENDING'){
        assert.equal(await p.locator('#gt-buy,#gt-key').count(),0);
        assert.match(await p.locator('#gt-info').innerText(),/不代表已过期.*网络恢复.*重新检查资格.*不用退出.*不要重复付款/);
        const receipt=p.locator('#gt-recheck-status');
        assert.equal(await p.locator('#gt-recheck').getAttribute('aria-describedby'),await receipt.getAttribute('id'));
        const [help]=await Promise.all([context.waitForEvent('page'),guide.press('Enter')]);
        try{
          await help.waitForURL(guideOrigin+'/help/#entitlement-unconfirmed',{waitUntil:'domcontentloaded'});
          const steps=help.locator('#entitlement-unconfirmed');
          assert.equal(await steps.isVisible(),true);
          assert.match(await steps.innerText(),/权益未核对不等于已过期.*原账号.*已登录网页版.*重新检查资格.*不用退出.*还在登录页.*查询密钥.*原下单渠道.*不要重复付款/s);
          assert.equal(await steps.locator('form,input,button,a[href^="/pricing/"]').count(),0);
        }finally{await help.close();}

      }else{
        assert.equal(await p.locator('#gt-buy').isVisible(),true);
      }
      const original=p.getByRole('link',{name:'已付款？查看原订单核对说明',exact:true});
      if(code==='G2'||code==='G5'){
        const copy=await p.locator('#gt-info').innerText();
        assert.match(copy,/已付款.*原订单.*不要重复付款.*重新检查资格/);
        assert.equal(await original.count(),1);
        assert.equal(await original.getAttribute('href'),'https://qfremote.top/help/#entitlement-unconfirmed');
        assert.equal(await original.getAttribute('target'),'_blank');
        assert.match(await original.getAttribute('rel'),/noreferrer/);
      }else assert.equal(await original.count(),0);
      if(code==='G5'){
        holdRecheck=true;
        const recheck=p.getByRole('button',{name:'重新检查资格',exact:true});
        const receipt=p.locator('#gt-recheck-status');
        for(const move of [false,true]){
          const expected=rechecks+1;
          await recheck.press('Enter');
          for(let n=0;!release&&n<30;n++)await new Promise(resolve=>setTimeout(resolve,10));
          assert.ok(release);
          assert.equal(await recheck.evaluate(el=>document.activeElement===el),true,'request must not reset keyboard focus');
          assert.equal(await recheck.getAttribute('aria-disabled'),'true');
          assert.match(await receipt.textContent(),/正在重新检查/);
          await recheck.press('Enter');
          if(move)await summary.focus();
          release();release=null;
          await receipt.getByText('网页版资格尚未恢复。',{exact:true}).waitFor();
          assert.equal(await (move?summary:recheck).evaluate(el=>document.activeElement===el),true);
          assert.equal(await recheck.getAttribute('aria-disabled'),null);
          assert.equal(rechecks,expected);
        }
      }
      assert.deepEqual(writes,[]);
      assert.deepEqual(external,[]);
    }finally{release?.();await context.close();}
  });
});
