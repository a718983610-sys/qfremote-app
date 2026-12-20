'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://windows-help-copy.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};
const expectations={
  support:['bridge-help','复制官网帮助地址','https://qfremote.top/help/#contact'],
  setup:['first-device-help','复制官方接入指南地址','https://qfremote.top/help/#qfcore-guide'],
  release:['directory-version-help','复制 Windows 官网版本地址','https://qfremote.top/download/#windows'],
};

test('public Windows help addresses can be copied explicitly or selected when clipboard denies',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [mode,receipt] of [['support','reject'],['setup','success'],['release','pending-reset'],['support','reject-moved'],['release','slow-success'],['support','slow-reject'],['support','slow-reject-stays'],['release','slow-reject-stays']])await t.test(mode+' '+receipt,async()=>{
    const page=await browser.newPage({viewport:{width:mode==='support'?320:960,height:600}});
    page.setDefaultTimeout(1800);
    if(receipt.startsWith('slow-')||receipt==='pending-reset')await page.clock.install();
    const external=[],faults=[];
    page.on('pageerror',e=>faults.push(e.message));
    await page.addInitScript(({mode,receipt})=>{
      window.calls={list:0,view:0,writes:[]};
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
        calls.writes.push(text);
        if(receipt==='reject')throw Error('Clipboard unavailable');
        if(receipt==='reject-moved')return await new Promise((_,reject)=>{window.settleClipboard=()=>reject(Error('Denied'));});
        if(receipt==='pending-reset'||receipt==='slow-success')return await new Promise(resolve=>{window.settleClipboard=resolve;});
        if(receipt.startsWith('slow-reject'))return await new Promise((_,reject)=>{window.settleClipboard=()=>reject(Error('Late denial'));});
      }}});
      const rows=[{name:'演示电脑',id:'DEMO-1',slot:'one',available:true,online:true,busy:false,platform:'Windows'}];
      window.qfrProduct={
        list:async()=>{calls.list++;return mode==='support'?{state:'unavailable'}:
          {state:'directory',more:mode==='release',devices:mode==='setup'?[]:rows};},
        pull:async()=>({state:'ended'}),
        view:async()=>{calls.view++;return {state:'unavailable'};},
        stop:async()=>({state:'stopped'}),
        onReset:()=>{},
      };
    },{mode,receipt});
    await page.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET'){external.push(u.href);return route.abort();}
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await page.goto(origin+'/product-desktop.html');
      const [id,label,url]=expectations[mode], panel=page.locator('#'+id);
      const refresh=page.locator('#refresh'), input=panel.getByRole('textbox');
      const copy=panel.getByRole('button',{name:label,exact:true}), status=panel.getByRole('status');
      await panel.waitFor();
      await page.locator('#official-feedback summary').click();
      const recovery=page.getByRole('textbox',{name:'官方账号恢复说明地址'});
      assert.equal(await recovery.inputValue({timeout:1400}),'https://qfremote.top/help/#account-recovery');
      assert.equal(await recovery.getAttribute('readonly'),'');
      assert.equal(await page.locator('input[type=password]').count(),0);
      await page.locator('#official-feedback summary').click();
      assert.deepEqual(await page.evaluate(()=>calls.writes),[]);
      await input.focus();
      await page.keyboard.press('Tab');
      await copy.waitFor();
      assert.ok(await copy.evaluate(el=>document.activeElement===el));
      await page.keyboard.press('Enter');
      if(receipt==='pending-reset'){
        await status.getByText(/正在复制/).waitFor();
        await page.keyboard.press('Enter');
        assert.deepEqual(await page.evaluate(()=>calls.writes),[url]);
        await refresh.press('Enter');
        await page.waitForFunction(()=>calls.list===2&&!document.getElementById('refresh').disabled);
        await page.clock.fastForward(5200);
        await page.evaluate(()=>window.settleClipboard());
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(r)));
        assert.equal(await status.innerText(),'');
        assert.equal(await copy.getAttribute('aria-disabled'),null);
      }else if(receipt.startsWith('slow-')){
        await status.getByText(/正在复制/).waitFor();
        await page.clock.fastForward(5200);
        await status.getByText('仍未收到剪贴板确认，可手动复制上方地址。不会自动重试。',{exact:true}).waitFor();
        assert.equal(await copy.getAttribute('aria-disabled'),'true');
        assert.ok(await copy.evaluate(el=>document.activeElement===el));
        await page.keyboard.press('Enter');
        assert.deepEqual(await page.evaluate(()=>calls.writes),[url]);
        if(receipt==='slow-reject')await refresh.focus();
        await page.evaluate(()=>window.settleClipboard());
        await status.getByText(receipt==='slow-success'?'已复制官方地址。':'未能复制，可手动复制上方地址。',{exact:true}).waitFor();
        assert.equal(await copy.getAttribute('aria-disabled'),null);
        const target=receipt==='slow-reject'?refresh:copy;
        assert.ok(await target.evaluate(el=>document.activeElement===el));
        if(receipt==='slow-reject-stays'){
          await page.keyboard.press('Shift+Tab');
          assert.ok(await input.evaluate(el=>document.activeElement===el));
          assert.equal(await input.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),url);
        }
      }else if(receipt==='success'){
        await status.getByText('已复制官方地址。',{exact:true}).waitFor();
        assert.ok(await copy.evaluate(el=>document.activeElement===el));
      }else{
        if(receipt==='reject-moved'){
          await status.getByText(/正在复制/).waitFor();
          await refresh.focus();
          await page.evaluate(()=>window.settleClipboard());
        }
        await status.getByText(/未能复制，可手动复制/).waitFor();
        const target=receipt==='reject-moved'?refresh:input;
        assert.ok(await target.evaluate(el=>document.activeElement===el));
        if(receipt==='reject'){
          assert.equal(await input.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),url);
        }
      }
      assert.deepEqual(await page.evaluate(()=>calls),{list:receipt==='pending-reset'?2:1,view:0,writes:[url]});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.deepEqual(external,[]);
      assert.deepEqual(faults,[]);
    }finally{await page.close();}
  });
});

test('persistent help supports explicit keyboard copying of each public route',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:600}});
  t.after(()=>page.close());
  page.setDefaultTimeout(1800);
  await page.addInitScript(()=>{
    window.writes=[];
    Object.defineProperty(navigator,'clipboard',{value:{writeText:value=>{
      writes.push(value);
      if(value.endsWith('#account-recovery'))return Promise.reject(Error('Denied'));
      if(value.endsWith('#expiry-next-steps'))return new Promise(resolve=>{window.finishExpiry=resolve;});
      return Promise.resolve();
    }}});
  });
  const external=[];
  await page.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin!==origin||req.method()!=='GET'){external.push(u.href);return route.abort();}
    const f=path.resolve(root,'.'+u.pathname);
    if(!f.startsWith(root+path.sep))return route.abort();
    try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
    catch{return route.fulfill({status:404,body:''});}
  });
  await page.goto(origin+'/product-desktop.html');
  const details=page.locator('#official-feedback'),summary=details.locator('summary');
  await summary.press('Enter');
  const routes=[
    ['official-feedback-url','复制官方反馈说明地址','contact'],
    ['account-recovery-url','复制官方账号恢复说明地址','account-recovery'],
    ['entitlement-help-url','复制官方权益与到期说明地址','expiry-next-steps'],
    ['directory-recovery-url','复制设备目录排查地址','directory-recovery'],
    ['account-closure-url','复制账户注销说明地址','account-closure'],
    ['feedback-checklist-url','复制反馈脱敏清单地址','feedback-privacy-checklist'],
    ['entitlement-order-url','复制原订单核对说明地址','entitlement-unconfirmed'],
    ['login-service-help-url','复制登录服务排查地址','login-service-unavailable'],
  ];
  assert.deepEqual(await page.evaluate(()=>writes),[]);
  for(const [id,label,anchor] of routes){
    const input=page.locator('#'+id),copy=details.getByRole('button',{name:label,exact:true});
    const result=details.locator('#'+id+'-copy-status');
    await input.focus();
    assert.equal(await input.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),await input.inputValue());
    await page.keyboard.press('Tab');
    assert.ok(await copy.evaluate(el=>document.activeElement===el));
    await page.keyboard.press('Enter');
    if(['contact','directory-recovery','account-closure','feedback-privacy-checklist','entitlement-unconfirmed','login-service-unavailable'].includes(anchor))await result.getByText('已复制官方地址。',{exact:true}).waitFor();
    if(anchor==='account-recovery'){
      await result.getByText(/未能复制/).waitFor();
      assert.ok(await input.evaluate(el=>document.activeElement===el));
    }
    if(anchor==='expiry-next-steps'){
      await result.getByText(/正在复制/).waitFor();
      const close=details.getByRole('button',{name:'收起帮助与反馈',exact:true});
      assert.equal(await close.count(),1,'a long public help disclosure needs a close action at the end');
      await close.press('Enter');
      assert.ok(await summary.evaluate(el=>el===document.activeElement));
      assert.equal(await details.evaluate(el=>el.open),false);
      await page.keyboard.press('Enter');
      const other=details.getByRole('button',{name:'复制账户注销说明地址',exact:true});
      const otherReceipt=details.locator('#account-closure-url-copy-status');
      await other.press('Enter');
      assert.match(await otherReceipt.innerText(),/另一项复制/);
      assert.deepEqual(await page.evaluate(()=>writes),routes.slice(0,3).map(([, ,anchor])=>'https://qfremote.top/help/#'+anchor));
      await page.evaluate(()=>window.finishExpiry());
      await page.waitForFunction(()=>!document.querySelector('#account-closure-url-copy-status').textContent);
      assert.equal(await result.innerText(),'','closing the original panel discards its late receipt');
    }
  }
  const writesBeforeClose=routes.map(([, ,anchor])=>'https://qfremote.top/help/#'+anchor);
  for(const [id,label,lastLink] of [
    ['official-feedback','收起帮助与反馈','返回帮助主题目录：API 预览说明'],
    ['windows-update-help','收起更新排查','跳到本机版本按钮'],
    ['windows-removal-help','收起卸载指引','返回卸载指引标题'],
  ]){
    const panel=page.locator('#'+id), heading=panel.locator('summary');
    if(!await panel.evaluate(el=>el.open))await heading.press('Enter');
    const close=panel.getByRole('button',{name:label,exact:true});
    assert.equal(await close.count(),1);
    assert.ok((await close.boundingBox()).height>=44);
    await panel.getByRole('link',{name:lastLink,exact:true}).focus();
    await page.keyboard.press('Tab');
    assert.ok(await close.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Enter');
    assert.equal(await panel.evaluate(el=>el.open),false);
    assert.ok(await heading.evaluate(el=>el===document.activeElement));
    assert.equal(await close.count(),0);
    assert.deepEqual(await page.evaluate(()=>writes),writesBeforeClose);
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(external,[]);
});

test('only one help address write can be pending across open, closed and reopened panels',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:620}});
  t.after(()=>page.close());
  page.setDefaultTimeout(1800);
  const external=[];
  await page.addInitScript(()=>{
    window.writes=[];
    Object.defineProperty(navigator,'clipboard',{value:{writeText:address=>{
      writes.push(address);
      if(writes.length===1)return new Promise(resolve=>{window.finishFirstHelpWrite=resolve;});
      return Promise.resolve();
    }}});
  });
  await page.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin!==origin||req.method()!=='GET'){external.push(u.href);return route.abort();}
    const f=path.resolve(root,'.'+u.pathname);
    if(!f.startsWith(root+path.sep))return route.abort();
    try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
    catch{return route.fulfill({status:404,body:''});}
  });
  await page.goto(origin+'/product-desktop.html');
  const contact=page.locator('#bridge-help').getByRole('button',{name:'复制官网帮助地址',exact:true});
  const receipt=page.locator('#bridge-help [data-help-copy-status]');
  const summary=page.locator('#official-feedback summary');
  const closure=page.getByRole('button',{name:'复制账户注销说明地址',exact:true});
  const closureReceipt=page.locator('#account-closure-url-copy-status');
  await contact.press('Enter');
  await receipt.getByText(/正在复制/).waitFor();
  await summary.press('Enter');
  await closure.press('Enter');
  assert.deepEqual(await page.evaluate(()=>writes),['https://qfremote.top/help/#contact']);
  assert.equal(await closure.getAttribute('aria-disabled'),'true');
  assert.match(await closureReceipt.innerText(),/另一项复制.*手动复制/);
  const address=page.locator('#account-closure-url');
  await address.focus();
  assert.equal(await address.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),'https://qfremote.top/help/#account-closure');
  await summary.press('Enter');
  await summary.press('Enter');
  await closure.press('Enter');
  assert.deepEqual(await page.evaluate(()=>writes),['https://qfremote.top/help/#contact']);
  await page.evaluate(()=>window.finishFirstHelpWrite());
  await receipt.getByText('已复制官方地址。',{exact:true}).waitFor();
  assert.equal(await closure.getAttribute('aria-disabled'),null);
  assert.equal(await closureReceipt.innerText(),'');
  assert.ok(await closure.evaluate(el=>el===document.activeElement));
  await closure.press('Enter');
  await closureReceipt.getByText('已复制官方地址。',{exact:true}).waitFor();
  assert.equal(await receipt.innerText(),'');
  assert.deepEqual(await page.evaluate(()=>writes),['https://qfremote.top/help/#contact','https://qfremote.top/help/#account-closure']);
  assert.deepEqual(external,[]);
});
