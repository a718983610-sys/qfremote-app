'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {accountSecurityPageHtml}=require('./account-selfservice-page');
const origin='https://account-password.invalid';
test('keyboard password change in the actual account template, local responses only',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  async function run(handler,exercise){
    const p=await browser.newPage({viewport:{width:320,height:620},reducedMotion:'reduce'});
    const hits=[];
    await p.route('**/*',async r=>{
      const req=r.request(), u=new URL(req.url());
      if(u.origin!==origin)return r.abort();
      if(u.pathname==='/account/security')return r.fulfill({contentType:'text/html',body:accountSecurityPageHtml({deletionV3:true})});
      if(u.pathname==='/license/api/account/deletion-status')return r.fulfill({json:{ok:true,pending:false}});
      if(u.pathname==='/license/api/account/change-password'&&req.method()==='POST'){
        hits.push(req.postDataJSON());return handler(r,hits.length);
      }
      if(u.pathname==='/')return r.fulfill({body:'local sign-in destination'});
      return r.abort();
    });
    try{
      await p.goto(origin+'/account/security');
      await p.locator('#cp-old').fill('fixtureOld1');
      await p.locator('#cp-new').fill('fixtureNext2');
      await p.locator('#cp-new2').fill('fixtureNext2');
      await exercise(p,hits);
    }finally{await p.close();}
  }
  await t.test('offline change does not send or lose fields; reconnect is manual',async()=>{
    await run(r=>r.fulfill({json:{ok:false,msg:'当前密码核验未通过。'}}),async(p,hits)=>{
      const field=p.locator('#cp-new2');
      const status=p.locator('#cp-msg');
      await p.evaluate(()=>{
        let online=false;
        Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>online});
        window.restoreFixtureNetwork=()=>{online=true;window.dispatchEvent(new Event('online'));};
      });
      await field.press('Enter');
      await status.filter({hasText:'网络未连接，未发送改密请求'}).waitFor({timeout:1000});
      assert.equal(hits.length,0);
      assert.equal(await field.inputValue(),'fixtureNext2');
      assert.equal(await field.evaluate(el=>el===document.activeElement&&!el.readOnly),true);
      await p.evaluate(()=>window.restoreFixtureNetwork());
      await status.filter({hasText:'网络已恢复连接，请手动提交改密'}).waitFor({timeout:1000});
      assert.equal(hits.length,0);
      await field.press('Enter');
      await status.filter({hasText:'密码核验未通过'}).waitFor();
      assert.equal(hits.length,1);
    });
  });
  await t.test('composition confirmation does not submit; final-field Enter works and is single-flight through redirect',async()=>{
    let release;
    const pause=new Promise(resolve=>{release=resolve;});
    try {await run(async r=>{await pause;return r.fulfill({json:{ok:true,msg:'已修改，需重新登录。'}});},async(p,hits)=>{
      const field=p.locator('#cp-new2');
      await field.dispatchEvent('keydown',{key:'Enter',isComposing:true});
      assert.equal(hits.length,0);
      await field.press('Enter');
      await p.waitForFunction(()=>/正在/.test(document.querySelector('#cp-msg').textContent),null,{timeout:900});
      assert.equal(hits.length,1);
      assert.deepEqual(hits[0],{currentPassword:'fixtureOld1',newPassword:'fixtureNext2',newPassword2:'fixtureNext2'});
      assert.equal(await field.evaluate(e=>e.readOnly),true);
      await field.press('Enter');
      await p.locator('#cp-btn').evaluate(e=>e.click());
      release();
      await p.waitForFunction(()=>/已修改/.test(document.querySelector('#cp-msg').textContent),null,{timeout:1000});
      assert.equal(await field.inputValue(),'');
      await p.locator('#cp-btn').evaluate(e=>e.click());
      await p.waitForURL(origin+'/',{timeout:2600});
      assert.equal(hits.length,1);
    });} finally{release();}
  });
  await t.test('an unavailable HTTP response never claims password change; form remains available for explicit correction',async()=>{
    await run((r,n)=>n===1?r.fulfill({status:503,json:{ok:true,msg:'不应展示的假完成回执'}}):
      r.fulfill({json:{ok:false,msg:'当前密码核验未通过。'}}),async(p,hits)=>{
      const button=p.locator('#cp-btn');
      await button.click();
      await p.waitForFunction(()=>/未确认/.test(document.querySelector('#cp-msg').textContent),null,{timeout:900});
      assert.equal(await p.locator('#cp-new2').inputValue(),'fixtureNext2');
      assert.equal(await button.evaluate(e=>e.getAttribute('aria-disabled')),null);
      if(process.env.QF_PASSWORD_SHOT){await p.locator('#cp-msg').evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));await p.screenshot({path:process.env.QF_PASSWORD_SHOT});}
      await button.press('Enter');
      await p.waitForFunction(()=>/核验未通过/.test(document.querySelector('#cp-msg').textContent));
      assert.equal(hits.length,2);
      assert.equal(new URL(p.url()).pathname,'/account/security');
    });
  });
});
