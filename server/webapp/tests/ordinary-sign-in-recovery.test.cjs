'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');

const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://sign-in-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('ordinary sign-in retry restores only safe destinations for the confirmed same account',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for (const [hash,result,width,expected,offlineManual] of [
    ['devices','same',390,'devices'],
    ['devices','same',390,'devices',true],
    ['apikeys','same',1280,'apikeys'],
    ['devices','other',1280,'home'],
    ['session/demo','same',390,'home'],
    ['devices','expired',390,'login'],
    ['apikeys','unavailable',1280,'blocked'],
  ]) await t.test(hash+' / '+result+(offlineManual?' / offline retry':''),async()=>{
    const p=await browser.newPage({viewport:{width,height:820}});
    p.setDefaultTimeout(4500);
    let recovery=false;
    const authority=[], writes=[], sessionRequests=[],faults=[],legacyTraffic=[];
    p.on('pageerror',e=>faults.push(e.message));
    await p.addInitScript(()=>{
      let online=true;
      Object.defineProperty(navigator,'onLine',{get:()=>online,configurable:true});
      window.setFixtureNetwork=value=>{
        online=value;
        window.dispatchEvent(new Event(value?'online':'offline'));
      };
      if(!localStorage.getItem('qf-console-cache'))localStorage.setItem('qf-console-cache',JSON.stringify({
        user:'fixture',displayName:'fixture',at:Date.now()
      }));
    });
    const retired=/(?:control\.ashx|console-engine|meshcentral|\/license\/api\/relays(?:\/|$)|\/lock\/devices|\/api\/device\/(?:resolve|presence))/i;
    p.on('websocket', socket=>{
      if(retired.test(new URL(socket.url()).pathname))legacyTraffic.push(socket.url());
    });
    await p.routeWebSocket('**/*',ws=>ws.close());
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin)return route.abort();
      if(retired.test(u.pathname)){legacyTraffic.push(u.pathname);return route.abort();}
      if(u.pathname==='/license/api/me'){
        if(req.method()!=='GET'){writes.push(u.pathname);return route.abort();}
        const status=!recovery||result==='unavailable'?503:result==='expired'?401:200;
        const user=result==='other'?'other-fixture':'fixture';
        authority.push(status);
        return route.fulfill({status,json:status===200?{
          ok:true,username:user,hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}
        }:{ok:false,code:status===503?'WEB_LOGIN_UNAVAILABLE':'SIGN_IN_REQUIRED'}});
      }
      if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
      if(u.pathname==='/license/api/qfcore/directory')return route.fulfill({
        headers:{'cache-control':'no-store'},json:{ok:true,schema:'qfr.product-session.v1',devices:[],nextAfter:null}
      });
      if(u.pathname.startsWith('/license/api/qfcore/')){sessionRequests.push(u.pathname);return route.abort();}
      if(req.method()!=='GET'){writes.push(u.pathname);return route.abort();}
      const f=path.resolve(root,u.pathname==='/'?'index.html':'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try {
      await p.goto(origin+'/?keep=1#'+hash);
      const unavailable=p.getByRole('heading',{name:'暂时无法登录'});
      await unavailable.waitFor();
      assert.equal(await p.locator('input[type=password]').count(),0);
      const guide=p.getByRole('link',{name:'查看登录服务排查说明',exact:true});
      assert.equal(await guide.getAttribute('href',{timeout:1400}),'https://qfremote.top/help/#login-service-unavailable');
      assert.equal(await guide.getAttribute('target'),'_blank');
      const manual=p.locator('#auth-public-addresses');
      const summary=manual.locator('summary');
      assert.equal(await summary.count(),1);
      await summary.press('Enter');
      await p.keyboard.press('Tab');
      const address=manual.getByRole('textbox',{name:'官网登录服务排查地址'});
      assert.ok(await address.evaluate(el=>el===document.activeElement&&el.readOnly));
      assert.equal(await address.inputValue(),await guide.getAttribute('href'));
      const checklist=p.getByRole('link',{name:'查看反馈资料与脱敏清单',exact:true});
      assert.equal(await checklist.count(),1,'the sign-in failure view must expose private prep help');
      const checklistUrl='https://qfremote.top/help/#feedback-privacy-checklist';
      assert.equal(await checklist.getAttribute('href'),checklistUrl);
      assert.equal(await checklist.getAttribute('target'),'_blank');
      assert.match(await checklist.getAttribute('rel'),/noreferrer/);
      const checklistAddress=manual.getByRole('textbox',{name:'官网反馈脱敏清单地址',exact:true});
      await p.keyboard.press('Tab');
      assert.deepEqual(await checklistAddress.evaluate(el=>[
        el.readOnly, el===document.activeElement, el.value.slice(el.selectionStart,el.selectionEnd)
      ]),[true,true,checklistUrl]);
      assert.equal(await manual.getByRole('textbox').count(),2);
      assert.equal(p.context().pages().length,1);
      assert.equal(await p.locator('#loginForm').count(),0);
      const n=authority.length;
      assert.ok(n>=1 && authority.every(code=>code===503));
      const retry=p.getByRole('button',{name:'重新检查登录'});
      if(offlineManual){
        await p.evaluate(()=>window.setFixtureNetwork(false));
        await retry.press('Enter');
        await p.locator('#authRoot [role=status]').filter({hasText:'网络未连接'}).waitFor({timeout:1200});
        assert.ok(await retry.evaluate(el=>el===document.activeElement));
        assert.ok(await manual.evaluate(el=>el.open),'an offline retry must preserve the open help');
        assert.equal(authority.length,n,'an offline retry must not reload or check the account');
        await p.evaluate(()=>window.setFixtureNetwork(true));
        assert.equal(authority.length,n,'reconnecting must not automatically retry sign-in');
      }
      recovery=true;
      await retry.press('Enter');
      await p.waitForFunction(()=>document.getElementById('authRoot')?.childElementCount ||
        !document.getElementById('shellRoot')?.hidden);
      if(expected==='login') {
        await p.locator('#loginForm').waitFor();
        assert.equal(await p.getByRole('link',{name:'查看账号恢复说明',exact:true}).getAttribute('href'),
          'https://qfremote.top/help/#account-recovery');
        assert.ok(authority.slice(n).includes(401));
      } else if(expected==='blocked') {
        await unavailable.waitFor();
        assert.equal(await p.locator('input[type=password]').count(),0);
        assert.ok(authority.slice(n).includes(503));
      } else {
        await p.locator('#shellRoot').waitFor();
        assert.equal(new URL(p.url()).hash,'#'+expected,'recheck landed on the wrong destination');
        assert.ok(authority.slice(n).includes(200));
        if(expected==='devices')await p.getByRole('heading',{name:'我的设备'}).waitFor();
        if(expected==='apikeys'){
          await p.getByRole('heading',{name:'API 密钥',exact:true}).waitFor();
          // No verified key list is served by this fixture. Sign-in restores the
          // destination, but key mutations must stay unavailable until a retry.
          await p.locator('#akBody').getByText('API 密钥列表尚未确认',{exact:true}).waitFor();
          assert.equal(await p.locator('#akBody [data-retry]').isEnabled(),true);
          assert.equal(await p.locator('#ak-gen,[data-replace],[data-revoke]').count(),0);
        }
      }
      assert.equal(new URL(p.url()).search,'?keep=1');
      assert.deepEqual(sessionRequests,[]);
      assert.deepEqual(legacyTraffic,[]);
      assert.deepEqual(writes,[]);
      assert.deepEqual(faults,[]);
    } finally {await p.close();}
  });
});
