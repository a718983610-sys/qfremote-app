'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {accountSecurityPageHtml}=require('./account-selfservice-page');
const origin='https://account-ui.invalid';
test('ordinary account security page in local Chromium',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  async function exercise(v3,states,fn){
    const page=await browser.newPage({viewport:{width:320,height:640},reducedMotion:'reduce'});
    const posted=[]; let reads=0;
    await page.route('**/*',async r=>{
      const u=new URL(r.request().url());
      if(u.origin!==origin)return r.abort();
      if(r.request().method()!=='GET'){posted.push(u.pathname);return r.abort();}
      if(u.pathname==='/account/security')return r.fulfill({contentType:'text/html',body:accountSecurityPageHtml({deletionV3:v3})});
      if(u.pathname==='/license/api/account/deletion-status'){
        const reply=await states[Math.min(reads++,states.length-1)];
        return r.fulfill({status:reply.httpStatus??200,json:reply});
      }
      if(u.pathname==='/home')return r.fulfill({body:'local home'});
      return r.fulfill({status:404,body:''});
    });
    try {await page.goto(origin+'/account/security');await fn(page,()=>reads);assert.deepEqual(posted,[]);}
    finally {await page.close();}
  }
  const cleanup={ok:true,pending:true,status:'cleanup_pending',executeAfter:1_800_000_000_000};
  await t.test('3.0 only: interrupted cleanup is readable, cannot be submitted again, and has a refresh path',async()=>{
    await exercise(true,[cleanup,{ok:true,pending:false,status:'executed'}],async p=>{
      const state=p.locator('#del-state');
      await p.waitForFunction(()=>!/正在查询/.test(document.querySelector('#del-state').textContent));
      assert.match(await state.textContent(),/已开始清理.*尚未完成/);
      assert.equal(await p.getByRole('button',{name:'提交注销申请'}).count(),0);
      assert.equal(await p.getByRole('button',{name:'撤销注销申请'}).count(),0);
      if(process.env.QF_ACCOUNT_SHOT){
        await state.evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
        await p.screenshot({path:process.env.QF_ACCOUNT_SHOT});
      }
      await p.getByRole('button',{name:'重新查询'}).press('Enter');
      await p.waitForFunction(()=>/执行完成/.test(document.querySelector('#del-state').textContent));
    });
  });
  await t.test('3.0: pending receipt can be refreshed without offering another request',async()=>{
    const pending={ok:true,pending:true,status:'pending',executeAfter:1_800_000_000_000};
    await exercise(true,[pending,cleanup,{ok:true,pending:false,status:'executed'}],async(p,reads)=>{
      await p.getByText(/冷静期截止/).waitFor();
      const retry=p.getByRole('button',{name:'重新查询'});
      assert.equal(await retry.count(),1);
      assert.equal(await p.getByRole('button',{name:'提交注销申请'}).count(),0);
      assert.equal(await p.getByRole('button',{name:'撤销注销申请'}).count(),0);
      await retry.press('Enter');
      await p.getByText(/已开始清理.*尚未完成/).waitFor();
      await retry.press('Enter');
      await p.getByText(/服务器已记录注销执行完成/).waitFor();
      assert.equal(reads(),3);
      assert.equal(await retry.count(),0);
    });
  });
  await t.test('3.0 offline recheck does not send, and requires manual retry after reconnect',async()=>{
    await exercise(true,[cleanup,{ok:true,pending:false,status:'executed'}],async(p,reads)=>{
      const retry=p.getByRole('button',{name:'重新查询'});
      await retry.waitFor();
      await p.evaluate(()=>{
        let online=false;
        Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>online});
        window.restoreFixtureNetwork=()=>{online=true;window.dispatchEvent(new Event('online'));};
      });
      await retry.press('Enter');
      await p.getByText(/网络未连接，未查询注销状态/).waitFor({timeout:1200});
      assert.equal(reads(),1);
      assert.ok(await retry.evaluate(el=>el===document.activeElement));
      await p.evaluate(()=>window.restoreFixtureNetwork());
      await p.getByText(/网络已恢复连接，请手动重新查询/).waitFor({timeout:1200});
      assert.equal(reads(),1);
      await retry.press('Enter');
      await p.getByText(/服务器已记录注销执行完成/).waitFor();
      assert.equal(reads(),2);
    });
  });
  await t.test('3.0 expired session distinguishes a fresh login from read-only recheck',async()=>{
    await exercise(true,[cleanup,{httpStatus:401,ok:false},cleanup],async(p,reads)=>{
      const retry=p.getByRole('button',{name:'重新查询'});
      await retry.press('Enter');
      await p.getByText(/登录已过期.*冷静期内.*重新登录.*可取消/).waitFor({timeout:1200});
      assert.equal(reads(),2);
      assert.ok(await retry.evaluate(el=>el===document.activeElement));
      assert.equal(await p.getByRole('button',{name:'提交注销申请'}).count(),0);
      await retry.press('Enter');
      await p.getByText(/已开始清理.*尚未完成/).waitFor();
      assert.equal(reads(),3);
    });
  });
  await t.test('3.0 accepts explicit no-request status, not a partial reply',async()=>{
    await exercise(true,[{ok:true,pending:false},{ok:true,pending:false,status:'none'}],async(p,reads)=>{
      await p.getByText(/暂时无法确认注销状态/).waitFor({timeout:1200});
      assert.equal(await p.getByRole('button',{name:'提交注销申请'}).count(),0);
      await p.getByRole('button',{name:'重新查询'}).press('Enter');
      await p.getByText(/当前没有进行中的注销申请/).waitFor({timeout:1200});
      assert.equal(await p.getByRole('button',{name:'提交注销申请'}).count(),1);
      assert.equal(await p.getByRole('button',{name:'撤销注销申请'}).count(),0);
      assert.equal(reads(),2);
    });
  });
  await t.test('3.0 lets users stop a slow status check and ignores its late result',async()=>{
    let release;
    const delayed=new Promise(resolve=>{release=resolve;});
    try {
      await exercise(true,[cleanup,delayed,{ok:true,pending:true,status:'pending',executeAfter:1_800_000_000_000}],async(p,reads)=>{
        const retry=p.getByRole('button',{name:'重新查询'});
        await retry.press('Enter');
        await p.getByText('正在查询注销状态…',{exact:true}).waitFor();
        const stop=p.getByRole('button',{name:'停止等待查询',exact:true});
        assert.equal(await stop.count(),1);
        assert.equal(await stop.getAttribute('aria-keyshortcuts'),'Escape');
        await retry.press('Escape');
        await p.getByText(/已停止等待，注销状态尚未确认/).waitFor();
        assert.ok(await retry.evaluate(el=>el===document.activeElement));
        release({ok:true,pending:false,status:'executed'});
        await retry.press('Enter');
        await p.getByText(/冷静期截止/).waitFor();
        assert.equal(await p.getByText(/服务器已记录注销执行完成/).count(),0);
        assert.equal(reads(),3);
      });
    } finally{release({ok:true,pending:false,status:'executed'});}
  });
  await t.test('3.0 account page uses neutral actions without changing the legacy look',async()=>{
    for(const [v3,expected] of [[true,'rgb(28, 30, 33)'],[false,'rgb(24, 119, 242)']]){
      await exercise(v3,[cleanup],async p=>{
        const action=p.getByRole('button',{name:'确认修改'});
        assert.equal(await action.evaluate(el=>getComputedStyle(el).backgroundColor),expected);
        if(v3)assert.ok((await action.boundingBox()).height>=44);
      });
    }
  });
  await t.test('3.0 offline submission does not send or reuse a stale confirmation',async()=>{
    await exercise(true,[{ok:true,pending:false,status:'none'},cleanup],async(p,reads)=>{
      await p.getByText(/当前没有进行中的注销申请/).waitFor();
      const apply=p.getByRole('button',{name:'提交注销申请'});
      await p.locator('#del-pw').fill('fixture-password');
      await p.locator('#del-confirm').fill('注销');
      await p.evaluate(()=>{
        let online=false;
        Object.defineProperty(navigator,'onLine',{get:()=>online});
        window.restoreFixtureNetwork=()=>{online=true;window.dispatchEvent(new Event('online'));};
      });
      await apply.press('Enter');
      await p.getByText(/网络未连接，未发送注销申请/).waitFor({timeout:1200});
      assert.equal(await apply.count(),0);
      assert.equal(await p.locator('#del-pw').inputValue(),'');
      assert.equal(await p.locator('#del-confirm').inputValue(),'');
      const retry=p.getByRole('button',{name:'重新查询'});
      assert.ok(await retry.evaluate(el=>el===document.activeElement));
      await p.evaluate(()=>window.restoreFixtureNetwork());
      await p.getByText(/网络已恢复连接，请手动重新查询/).waitFor({timeout:1200});
      assert.equal(reads(),1);
      await retry.press('Enter');
      await p.getByText(/已开始清理.*尚未完成/).waitFor();
      assert.equal(reads(),2);
      assert.equal(await apply.count(),0);
    });
  });
  await t.test('labels resolve to their intended fields; a keyboard user can return to the home page',async()=>{
    await exercise(true,[{ok:true,pending:false,status:'none'}],async p=>{
      const labelToId=[
        ['当前密码','cp-old'],['新密码（至少 8 位，含字母与数字）','cp-new'],
        ['再次输入新密码','cp-new2'],['账号密码（身份核验）','del-pw'],
        ['请输入「注销」二字确认','del-confirm'],
      ];
      for(const [name,id] of labelToId)assert.equal(await p.getByLabel(name,{exact:true}).getAttribute('id',{timeout:800}),id);
      const back=p.getByRole('link',{name:'返回个人主页'});
      assert.equal(await back.getAttribute('href'),'/home');
      assert.ok((await back.boundingBox()).height>=44);
      await p.keyboard.press('Tab');
      assert.equal(await back.evaluate(el=>el===document.activeElement),true);
      await p.keyboard.press('Enter');
      await p.waitForURL(origin+'/home');
    });
  });
  await t.test('explicit retry keeps keyboard focus until the result and continues at the outcome when the button disappears',async()=>{
    let release;
    const wait=new Promise(resolve=>{release=resolve;});
    try {await exercise(true,[cleanup,wait],async(p,reads)=>{
      const retry=p.getByRole('button',{name:'重新查询'});
      await retry.press('Enter');
      await p.waitForFunction(()=>/正在查询注销状态/.test(document.querySelector('#del-state').textContent),null,{timeout:1000});
      assert.equal(await p.evaluate(()=>document.activeElement.id),'del-retry');
      assert.equal(await retry.getAttribute('aria-disabled'),'true');
      await retry.press('Enter');
      assert.equal(reads(),2);
      release({ok:true,pending:false,status:'executed'});
      await p.waitForFunction(()=>/执行完成/.test(document.querySelector('#del-state').textContent));
      assert.equal(await p.evaluate(()=>document.activeElement.id),'del-state');
      if(process.env.QF_DELETION_FOCUS_SHOT){
        await p.locator('#del-state').evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
        await p.screenshot({path:process.env.QF_DELETION_FOCUS_SHOT});
      }
    });} finally{release({ok:true,pending:false,status:'executed'});}
  });
  await t.test('an unresolved status leaves retry usable and a late result does not steal focus',async()=>{
    let release;
    const wait=new Promise(resolve=>{release=resolve;});
    try {await exercise(true,[cleanup,{ok:false},wait],async p=>{
      const retry=p.getByRole('button',{name:'重新查询'});
      await retry.press('Enter');
      await p.waitForFunction(()=>/暂时无法确认/.test(document.querySelector('#del-state').textContent));
      assert.equal(await p.evaluate(()=>document.activeElement.id),'del-retry');
      assert.equal(await retry.getAttribute('aria-disabled'),null);
      await retry.press('Enter');
      await p.waitForFunction(()=>/正在查询注销状态/.test(document.querySelector('#del-state').textContent));
      await p.locator('#cp-old').focus();
      release({ok:true,pending:false,status:'executed'});
      await p.waitForFunction(()=>/执行完成/.test(document.querySelector('#del-state').textContent));
      assert.equal(await p.evaluate(()=>document.activeElement.id),'cp-old');
    });} finally{release({ok:true,pending:false,status:'executed'});}
  });
  await t.test('legacy template does not treat 3.0 status as a completed or cancellable deletion',async()=>{
    await exercise(false,[cleanup],async p=>{
      await p.waitForFunction(()=>!/正在查询/.test(document.querySelector('#del-state').textContent));
      assert.match(await p.locator('#del-state').textContent(),/暂时无法确认/);
      assert.equal(await p.getByRole('button',{name:'提交注销申请'}).count(),0);
      assert.equal(await p.getByRole('button',{name:'撤销注销申请'}).count(),0);
    });
  });
});
