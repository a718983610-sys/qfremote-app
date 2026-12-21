'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QF_WEB_ROOT || path.join(__dirname,'..')), origin='https://sign-in-focus.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('only a keyboard-triggered recheck can restore a still-blocked retry button',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [mode,width] of [['keyboard',390],['keyboard',1280],['mouse',390],['expired',1280]])
    await t.test(mode+' '+width+'px',async()=>{
      const p=await browser.newPage({viewport:{width,height:800}});
      p.setDefaultTimeout(4000);
      const faults=[],writes=[], authority=[];
      p.on('pageerror',e=>faults.push(e.message));
      let followup=false;
      let releaseReads=0;
      await p.addInitScript(()=>{
        window.guestBuildWrites=0;
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{window.guestBuildWrites++;}}});
      });
      await p.routeWebSocket('**/*',ws=>ws.close());
      await p.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin)return route.abort();
        if(req.method()!=='GET'){writes.push(u.pathname);return route.abort();}
        if(u.pathname==='/release.json')releaseReads++;
        if(u.pathname==='/license/api/me'){
          const status=followup&&mode==='expired'?401:503;
          authority.push(status);
          return route.fulfill({status,json:{ok:false,code:status===503?'WEB_LOGIN_UNAVAILABLE':'SIGN_IN_REQUIRED'}});
        }
        const f=path.resolve(root,u.pathname==='/'?'index.html':'.'+u.pathname);
        if(!f.startsWith(root+path.sep))return route.abort();
        try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
        catch{return route.fulfill({status:404,body:''});}
      });
      try{
        const start=origin+'/?continue=ordinary#devices';
        await p.goto(start);
        const retry=p.getByRole('button',{name:'重新检查登录'});
        await retry.waitFor();
        assert.equal(await retry.evaluate(el=>el===document.activeElement),false,'fresh entry must not grab focus');
        assert.equal(await p.locator('input[type=password]').count(),0);
        assert.match(await p.locator('#authRoot').innerText(),/登录服务不可用不等于密码错误.*不用重新注册或重置密码/s);
        assert.equal(await p.locator('#authRoot form').count(),0);
        const guide=p.getByRole('link',{name:'查看登录服务排查说明',exact:true});
        const address='https://qfremote.top/help/#login-service-unavailable';
        assert.equal(await guide.getAttribute('href',{timeout:1200}),address);
        assert.equal(await guide.getAttribute('target'),'_blank');
        const summary=p.locator('#auth-public-addresses summary');
        await summary.press('Enter');
        await p.keyboard.press('Tab');
        const manual=p.getByRole('textbox',{name:'官网登录服务排查地址',exact:true});
        assert.ok(await manual.evaluate(el=>el===document.activeElement&&el.readOnly));
        assert.equal(await manual.inputValue(),address);
        assert.equal(await manual.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),address);
        const checklist=p.getByRole('textbox',{name:'官网反馈脱敏清单地址',exact:true});
        await p.keyboard.press('Tab');
        assert.ok(await checklist.evaluate(el=>el===document.activeElement&&el.readOnly));
        const closeAddresses=p.getByRole('button',{name:'收起官网帮助地址',exact:true});
        assert.equal(await closeAddresses.count(),1,'the unavailable sign-in page must allow address dismissal');
        await p.keyboard.press('Tab');
        assert.ok(await closeAddresses.evaluate(el=>el===document.activeElement));
        const beforeClose=authority.length;
        await p.keyboard.press('Enter');
        assert.ok(await summary.evaluate(el=>el===document.activeElement));
        assert.equal(await closeAddresses.count(),0);
        assert.equal(authority.length,beforeClose);
        assert.equal(await manual.isVisible(),false);
        assert.equal(p.context().pages().length,1);
        const asset=JSON.parse(await fs.readFile(path.join(root,'ASSETS.json'),'utf8')).files['app.js'];
        const loadedBuild=asset.match(/^app-([0-9a-f]{8})\.js$/)[1];
        const checkDirectBuild=async()=>{
          const disclosure=p.locator('#auth-web-build');
          const summary=disclosure.getByText('查看当前网页构建标识',{exact:true});
          assert.equal(await summary.count(),1);
          const field=disclosure.getByRole('textbox',{name:'当前网页构建标识',exact:true});
          assert.equal(await field.isVisible(),false);
          await summary.press('Enter');
          await p.keyboard.press('Tab');
          assert.equal(await field.inputValue(),loadedBuild);
          assert.deepEqual(await field.evaluate(el=>[
            el===document.activeElement,el.readOnly,el.selectionStart,el.selectionEnd
          ]),[true,true,0,loadedBuild.length]);
          assert.equal(await p.evaluate(()=>window.guestBuildWrites),0);
          const dismiss=disclosure.getByRole('button',{name:'收起网页构建标识',exact:true});
          assert.equal(await dismiss.count(),1,'visitors need a close action after the build field');
          await p.keyboard.press('Tab');
          assert.ok(await dismiss.evaluate(el=>el===document.activeElement));
          await p.keyboard.press('Enter');
          assert.equal(await field.isVisible(),false);
          assert.equal(await dismiss.count(),0);
          assert.ok(await summary.evaluate(el=>el===document.activeElement));
          assert.equal(await p.evaluate(()=>window.guestBuildWrites),0);
        };
        const beforeBuildCheck=authority.length;
        await checkDirectBuild();
        assert.equal(authority.length,beforeBuildCheck);
        assert.equal(releaseReads,0);
        await p.evaluate(()=>history.replaceState({fixtureMarker:'preserve'},'',location.href));
        const n=authority.length;
        followup=true;
        const [result]=await Promise.all([p.waitForResponse(r=>new URL(r.url()).pathname==='/license/api/me'),mode==='mouse'?retry.click():retry.press('Enter')]);
        assert.equal(result.status(),mode==='expired'?401:503);
        if(mode==='expired'){
          await p.locator('#loginForm').waitFor();
          assert.equal(await retry.count(),0);
          assert.ok(authority.slice(n).includes(401));
          await checkDirectBuild();
          assert.equal(releaseReads,0);
        }else{
          await retry.waitFor();
          assert.equal(await retry.evaluate(el=>el===document.activeElement),mode==='keyboard',
            'repeated 503 lost the keyboard position or stole unrelated focus');
          assert.equal(await p.locator('input[type=password]').count(),0);
          assert.ok(authority.slice(n).includes(503));
        }
        assert.equal(p.url(),start);
        assert.deepEqual(await p.evaluate(()=>history.state),{fixtureMarker:'preserve'});
        assert.deepEqual(writes,[]);
        assert.deepEqual(faults,[]);
      }finally{await p.close();}
    });
});
