'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'), origin='https://qfr-feedback-options.invalid';
const types={'.html':'text/html','.css':'text/css','.js':'application/javascript','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};

test('readers can continue from the feedback checklist without opening the public forum',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [width,javaScriptEnabled] of [[195,true],[320,false],[1280,true]])await t.test(width+' JS='+javaScriptEnabled,async()=>{
    const p=await browser.newPage({viewport:{width,height:720},javaScriptEnabled,reducedMotion:'reduce'});
    const unexpected=[];
    await p.route('**/*',async r=>{
      const req=r.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET'){unexpected.push(u.href);return r.abort();}
      const f=path.resolve(root,'.'+(u.pathname.endsWith('/')?u.pathname+'index.html':u.pathname));
      if(!f.startsWith(root+path.sep)||!types[path.extname(f)])return r.abort();
      try{return await r.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return r.fulfill({status:404,body:''});}
    });
    try{
      const entry=origin+'/help/';
      await p.goto(entry+'#feedback-privacy-checklist');
      await p.waitForFunction(()=>document.activeElement.id==='feedback-privacy-checklist');
      const contact=p.locator('#contact');
      assert.match(await p.locator('#feedback-privacy-checklist').innerText(),/无法确认截图已脱敏时，改用文字描述，不附图。/);
      assert.match(await contact.innerText(),/官网反馈表单暂未开放/);
      assert.equal(await contact.locator('form,input,textarea').count(),0);
      const receipt=contact.locator('#feedback-receipt-guide');
      const summary=receipt.getByText('表单开放后，怎样确认反馈已送达？',{exact:true});
      assert.equal(await summary.count(),1,'feedback guidance must separate relay acceptance from delivery');
      assert.ok((await summary.boundingBox()).height>=44);
      await summary.press('Enter');
      assert.match(await receipt.innerText(),/处理中的请求还没有受理回执.*不要另开一份/s);
      assert.match(await receipt.innerText(),/已受理.*不代表收件箱已收到/s);
      assert.match(await receipt.innerText(),/同一提交编号.*已送达/s);
      assert.match(await receipt.innerText(),/当前没有提交或查询入口/);
      assert.equal(await receipt.locator('form,input,textarea,button,a').count(),0);
      await summary.press('Enter');
      await p.goto(entry+'#feedback-privacy-checklist');
      await p.waitForFunction(()=>document.activeElement.id==='feedback-privacy-checklist');
      const back=contact.getByRole('link',{name:'返回反馈说明',exact:true});
      assert.equal(await back.getAttribute('href'),'#contact');
      await p.keyboard.press('Tab');
      assert.ok(await back.evaluate(el=>document.activeElement===el));
      const onward=contact.getByRole('link',{name:'继续查看求助渠道',exact:true});
      assert.equal(await onward.count(),1,'the checklist needs a way forward without starting over');
      assert.ok((await onward.boundingBox()).height>=44);
      await p.keyboard.press('Tab');
      assert.ok(await onward.evaluate(el=>document.activeElement===el));
      await p.keyboard.press('Enter');
      await p.waitForURL(entry+'#feedback-support-options');
      await p.waitForFunction(()=>document.activeElement.id==='feedback-support-options');
      const options=p.locator('#feedback-support-options');
      assert.match(await options.innerText(),/不含个人信息.*账号限制、订单和密钥资料不要发帖/s);
      await p.keyboard.press('Tab');
      assert.ok(await contact.getByRole('link',{name:'进入论坛',exact:true}).evaluate(el=>document.activeElement===el));
      await p.keyboard.press('Tab');
      assert.ok(await contact.getByRole('link',{name:'查看账号受限与申诉路径',exact:true}).evaluate(el=>document.activeElement===el));
      const order=contact.getByRole('link',{name:'已付款仍不可用？先核对原订单',exact:true});
      assert.equal(await order.count(),1,'order users must not have to post in the forum');
      assert.ok((await order.boundingBox()).height>=44);
      await p.keyboard.press('Tab');
      assert.ok(await order.evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Enter');
      await p.waitForURL(entry+'#entitlement-unconfirmed');
      await p.waitForFunction(()=>document.activeElement.id==='entitlement-unconfirmed');
      assert.match(await p.locator('#entitlement-unconfirmed').innerText(),/原下单渠道.*不要重复付款/s);
      const backToFeedback=p.getByRole('link',{name:'从反馈求助来的？返回原订单入口',exact:true});
      assert.equal(await backToFeedback.count(),1);
      await backToFeedback.press('Enter');
      await p.waitForURL(entry+'#feedback-order-option');
      await p.waitForFunction(()=>document.activeElement.id==='feedback-order-option');
      assert.ok(await order.evaluate(el=>el===document.activeElement));
      const appeal=contact.getByRole('link',{name:'查看账号受限与申诉路径',exact:true});
      await appeal.press('Enter');
      await p.waitForURL(entry+'#account-appeal-steps');
      await p.waitForFunction(()=>document.activeElement.id==='account-appeal-steps');
      const appealFaq=p.locator('#appeal');
      assert.match(await appealFaq.innerText(),/账号申诉不等于重置密码/);
      assert.equal(await appealFaq.locator('form,input,textarea').count(),0);
      const backToAppeal=appealFaq.getByRole('link',{name:'从反馈求助来的？返回账号受限入口',exact:true});
      assert.equal(await backToAppeal.count(),1,'appeal readers need a return to their own opener');
      assert.ok((await backToAppeal.boundingBox()).height>=44);
      await p.keyboard.press('Tab');
      assert.ok(await backToAppeal.evaluate(el=>document.activeElement===el));
      await p.keyboard.press('Enter');
      await p.waitForURL(entry+'#private-support-option');
      await p.waitForFunction(()=>document.activeElement.id==='private-support-option');
      assert.ok(await appeal.evaluate(el=>el===document.activeElement));
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      assert.equal(p.context().pages().length,1);
      assert.deepEqual(unexpected,[]);
    }finally{await p.close();}
  });
});
