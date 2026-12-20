'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const read = require('node:fs/promises').readFile;
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.resolve(process.env.QF_WIN_ROOT || path.join(__dirname,'..'));
const offline = 'https://offline.test/offline.html';
const target = 'https://app.qfremote.top/';
test('reading local Windows startup diagnostics does not restart the window',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  async function open(fakeClock=true, startup=true, receiptStalls=false) {
    const p=await browser.newPage({viewport:{width:420,height:420}});
    p.setDefaultTimeout(4000);
    if(fakeClock)await p.clock.install();
    await p.addInitScript(stalls=>{
      window.fixtureWrites=0;
      Object.defineProperty(navigator,'clipboard',{value:{writeText(){
        window.fixtureWrites++;
        if(stalls)return new Promise(resolve=>{window.finishWrite=resolve;});
        return Promise.reject(new Error('not available'));
      }}});
    },receiptStalls);
    await p.route('**/*',async r=>{
      const u=new URL(r.request().url());
      if(r.request().url()===target)return r.fulfill({contentType:'text/html',body:'<p>Local retry marker</p>'});
      if(u.origin!=='https://offline.test')return r.abort();
      if(u.pathname==='/offline.html')return r.fulfill({contentType:'text/html',body:await read(path.join(root,'offline.html'))});
      if(u.pathname==='/shared.css')return r.fulfill({contentType:'text/css',body:await read(path.join(root,'shared.css'))});
      if(u.pathname==='/build/icon.png')return r.fulfill({contentType:'image/png',body:await read(path.join(root,'build/icon.png'))});
      return r.fulfill({status:404,body:''});
    });
    await p.goto(offline+'?d='+(fakeClock?6:2)+(startup?'&reason=startup-timeout':''));
    return p;
  }
  for(const [startup,title] of [[true,'控制台响应超时'],[false,'暂时连不上服务器']]){
    await t.test('window and assistive heading distinguish '+title,async()=>{
      const p=await open(true,startup);
      try {
        assert.equal(await p.title(),title+' | QFRemote','缺少对应状态的窗口标题');
        const heading=p.getByRole('heading',{level:1,name:title});
        assert.equal(await heading.count(),1);
        const summary=p.getByRole('region',{name:title});
        assert.equal(await summary.count(),1);
        if(startup){
          assert.match(await summary.innerText(),/服务器是否离线尚未确认/);
          if(process.env.QF_STATUS_SCREENSHOT)await p.screenshot({path:process.env.QF_STATUS_SCREENSHOT});
        }else assert.match(await summary.innerText(),/请检查本机网络/);
        assert.equal(await p.locator('#count').getAttribute('role'),null);
      } finally { await p.close(); }
    });
  }
  await t.test('reading the manual selection past the original deadline keeps the text',async()=>{
    const p=await open(false);
    try {
      await p.locator('#copyBtn').press('Enter');
      await p.locator('#manualCopy').press('Enter');
      await new Promise(resolve=>setTimeout(resolve,2600));
      assert.equal(new URL(p.url()).pathname,'/offline.html');
      const text=p.locator('#manualCopyText');
      assert.ok(await text.evaluate(e=>e.selectionEnd-e.selectionStart>40));
      assert.match(await p.locator('#count').innerText(),/已暂停/);
      if(process.env.QF_OFFLINE_SCREENSHOT)await p.screenshot({path:process.env.QF_OFFLINE_SCREENSHOT});
      await p.locator('#retry').press('Enter');
      await p.waitForURL(target);
      assert.equal(await p.getByText('Local retry marker').count(),1);
    } finally { await p.close(); }
  });
  await t.test('startup timeout offers a keyboard-selectable help address and pauses retry',async()=>{
    const p=await open(false);
    try {
      const entry=p.getByRole('button',{name:'查看官网帮助地址'});
      assert.equal(await entry.count(),1,'启动超时缺少自助帮助入口');
      await p.locator('#retry').focus();
      await p.keyboard.press('Tab');
      await p.keyboard.press('Tab');
      assert.equal(await entry.evaluate(e=>e===document.activeElement),true);
      await p.keyboard.press('Enter');
      const field=p.getByRole('textbox',{name:'官网帮助地址'});
      assert.equal(await field.inputValue(),'https://qfremote.top/help/#contact');
      assert.ok(await field.evaluate(e=>e===document.activeElement&&e.selectionStart===0&&e.selectionEnd===e.value.length));
      await new Promise(resolve=>setTimeout(resolve,2600));
      assert.equal(new URL(p.url()).pathname,'/offline.html');
      if(process.env.QF_HELP_SCREENSHOT)await p.screenshot({path:process.env.QF_HELP_SCREENSHOT});
      await p.locator('#retry').press('Enter');
      await p.waitForURL(target,{timeout:2500});
    } finally { await p.close(); }
  });
  await t.test('non-startup offline state keeps its existing actions',async()=>{
    const p=await open(true,false);
    try {
      assert.equal(await p.getByRole('button',{name:'查看官网帮助地址'}).count(),0);
      assert.match(await p.locator('#count').innerText(),/秒后自动重试/);
    } finally { await p.close(); }
  });
  await t.test('a stalled clipboard receipt never replaces diagnostics during ordinary keyboard use',async()=>{
    const p=await open(true,true,true);
    try {
      await p.locator('#copyBtn').press('Enter');
      await p.clock.runFor(8000);
      const autoRetried=await p.waitForURL(target,{timeout:600}).then(()=>true,()=>false);
      assert.equal(autoRetried,false,'自动重试不应在用户等待复制时关掉诊断页');
      assert.equal(new URL(p.url()).pathname,'/offline.html');
      assert.match(await p.locator('#count').innerText(),/已暂停/);
      assert.ok(await p.locator('#manualCopy').isVisible());
      assert.doesNotMatch(await p.locator('#copyStatus').innerText(),/已复制/);
      await p.locator('#copyBtn').press('Enter');
      assert.equal(await p.evaluate(()=>window.fixtureWrites),1);
      await p.locator('#manualCopy').press('Enter');
      const selection=p.locator('#manualCopyText');
      assert.ok(await selection.evaluate(el=>el===document.activeElement&&el.selectionEnd-el.selectionStart>40));
      await p.evaluate(()=>window.finishWrite());
      assert.ok(await selection.evaluate(el=>el===document.activeElement&&el.selectionEnd-el.selectionStart>40));
      if(process.env.QF_PENDING_SHOT)await p.screenshot({path:process.env.QF_PENDING_SHOT});
      await p.locator('#retry').press('Enter');
      await p.waitForURL(target);
    }finally{await p.close();}
  });
  await t.test('without diagnostic selection the existing countdown still retries',async()=>{
    const p=await open();
    try {
      assert.match(await p.locator('#count').innerText(),/秒后自动重试/);
      await p.clock.runFor(7000);
      await p.waitForURL(target,{timeout:2500});
    } finally { await p.close(); }
  });
});
