'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const longName="WorkstationGroup".repeat(7), longId="DEMO-"+"0123456789".repeat(8);
const origin='https://directory-return.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};
test('Web keyboard return names the outcome without starting another view',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [outcome,forcedColors] of [['cancel','none'],['unavailable','none'],['expired','none'],['expired-focus-moved','none'],['cancel','active']])await t.test(outcome+' '+forcedColors,async()=>{
    const p=await browser.newPage({viewport:{width:320,height:480},colorScheme:'dark',forcedColors});
    p.setDefaultTimeout(3500);
    const calls=[];
    let release;
    const held=new Promise(resolve=>{release=resolve;});
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin)return route.abort();
      if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
      if(u.pathname==='/license/api/qfcore/directory'){
        calls.push('directory');
        return route.fulfill({headers:{'cache-control':'no-store'},json:{ok:true,schema:'qfr.product-session.v1',devices:[
          {id:longId,name:longName,platform:'Windows',online:true,busy:false}],nextAfter:null}});
      }
      if(u.pathname.startsWith('/license/api/qfcore/')){
        calls.push(u.pathname);
        await held;
        return route.fulfill(outcome.startsWith('expired')
          ? {status:401,headers:{'cache-control':'no-store'},json:{ok:false,code:'UNAUTHENTICATED'}}
          : {status:503,json:{ok:false,code:'UNAVAILABLE'}}).catch(()=>{});
      }
      if(req.method()!=='GET')return route.abort();
      const file=path.resolve(root,'.'+u.pathname);
      if(!file.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(file),contentType:types[path.extname(file)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await p.goto(origin+'/index.html#devices');
      const view=p.getByRole('button',{name:new RegExp('只读.*'+longName)});
      const status=p.locator('#qfProductStatus'), cancel=p.locator('#qfProductStop');
      await view.press('Enter');
      await cancel.waitFor();
      const target=p.locator('#qfProductViewTarget');
      assert.equal(await target.locator('.qf-target-name').count(),1);
      assert.equal(await target.locator('.qf-target-id bdi').textContent(),longId);
      assert.equal(await target.locator('.qf-target-name bdi').textContent(),longName);
      const waitNote=p.locator('#qfProductWaitNote');
      assert.equal(await waitNote.isVisible(),true);
      assert.match(await waitNote.innerText(),/画面尚未显示.*随时取消/);
      assert.deepEqual((await cancel.getAttribute('aria-describedby')).split(' '),['qfProductViewTarget','qfProductWaitNote']);
      await cancel.scrollIntoViewIfNeeded();
      const contrast=await cancel.evaluate(el=>{
        const css=getComputedStyle(el);
        return {outline:parseFloat(css.outlineWidth), outlineStyle:css.outlineStyle,
          offset:parseFloat(css.outlineOffset), border:parseFloat(css.borderTopWidth)};
      });
      assert.ok(contrast.outline>=3 && contrast.outlineStyle==='solid' && contrast.offset>=2,JSON.stringify(contrast));
      if(forcedColors==='active')assert.ok(contrast.border>=2,JSON.stringify(contrast));
      const control=await cancel.boundingBox(), identity=await target.boundingBox();
      assert.ok(control.y+control.height<=identity.y+1,'cancel must be before the long identity block');
      assert.ok(control.height>=44);
      assert.equal(await cancel.evaluate(el=>{
        const r=el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),true,'a small-screen overlay covers cancel');
      assert.ok(await target.evaluate(el=>{
        const n=el.querySelector('.qf-target-name').getBoundingClientRect();
        const i=el.querySelector('.qf-target-id').getBoundingClientRect();
        return i.top>=n.bottom-.5 && document.documentElement.scrollWidth<=innerWidth;
      }),'name and ID should use separate wrapped lines without horizontal overflow');
      await p.waitForFunction(()=>document.activeElement===document.querySelector('#qfProductStop'));
      if(outcome.startsWith('expired')){
        const account=p.locator('#acctChip');
        if(outcome==='expired-focus-moved')await account.focus();
        release();
        await status.getByText(/登录状态已失效/).waitFor();
        assert.match(await status.innerText(),/没有显示画面.*「重新检查登录」.*不代表设备已被删除或解绑/s);
        assert.equal(await view.count(),0);
        assert.equal(await p.locator('#qfProductRefresh').isVisible(),false);
        assert.equal(await waitNote.isVisible(),false);
        assert.equal(await target.textContent(),'');
        assert.equal(await p.locator('#qfProductCanvas').isVisible(),false);
        const retry=p.getByRole('button',{name:'重新检查登录',exact:true});
        assert.equal(await retry.isVisible(),true);
        if(outcome==='expired-focus-moved'){
          assert.equal(await account.evaluate(el=>el===document.activeElement),true);
        }else{
          assert.equal(await status.evaluate(el=>el===document.activeElement),true);
          await p.keyboard.press('Tab');
          assert.equal(await retry.evaluate(el=>el===document.activeElement),true);
        }
        assert.equal(calls.length,2,'do not automatically recheck or reopen the view');
        return;
      }
      if(outcome==='cancel')await cancel.press('Enter');else release();
      await status.getByText(outcome==='cancel'?/已取消查看/:/没有打开画面|未收到实时首帧/).waitFor();
      if(outcome==='cancel')assert.match(await status.innerText(),/不会撤销设备授权.*不会自动重新连接.*可手动选择设备/);
      else assert.match(await status.innerText(),/不会自动重试.*手动重新选择该设备/);
      assert.equal(await view.evaluate(el=>el===document.activeElement),true);
      const described=(await view.getAttribute('aria-describedby')).split(' ');
      assert.ok(described.includes('qfProductStatus'));
      assert.ok(described.some(id=>id.startsWith('qf-device-presence-')));
      assert.equal(await p.locator('#qfProductCanvas').isVisible(),false);
      assert.equal(await target.textContent(),'');
      assert.equal(await waitNote.isVisible(),false);
      assert.equal(await calls.filter(x=>x!=='directory').length,1);
      await p.locator('#qfProductRefresh').press('Enter');
      await view.waitFor();
      assert.ok(!(await view.getAttribute('aria-describedby')).includes('qfProductStatus'));
      assert.equal(await calls.filter(x=>x!=='directory').length,1);
    }finally{release();await p.close();}
  });
});
