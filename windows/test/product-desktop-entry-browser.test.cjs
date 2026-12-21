'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(process.env.QFR_WINDOWS_ROOT || path.join(__dirname, '..'));
const origin = 'https://renderer-entry.invalid';
const types = {'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('ordinary first launch without the native bridge shows a safe help state', async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:420,height:720}});
  const faults = [], outside = [];
  page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin || req.method() !== 'GET') {
      outside.push(url.origin);
      return route.abort();
    }
    const file = path.resolve(root,'.'+url.pathname);
    if (!file.startsWith(root+path.sep)) return route.abort();
    try { return await route.fulfill({body:await fs.readFile(file),contentType:types[path.extname(file)]}); }
    catch { return route.fulfill({status:404,body:''}); }
  });
  await page.goto(origin+'/product-desktop.html');
  assert.deepEqual(faults, [], 'renderer crashed without the native bridge');
  const status = page.getByRole('status');
  await status.getByText('当前版本无法核验设备',{exact:true}).waitFor({timeout:2500});
  const help = page.locator('#bridge-help');
  assert.equal(await help.isVisible(),true);
  const address=help.getByRole('textbox',{name:'官网帮助地址'});
  assert.equal(await address.inputValue(),'https://qfremote.top/help/#contact');
  await page.keyboard.press('Tab');
  assert.equal(await address.evaluate(el=>el===document.activeElement),true,
    'the first available keyboard stop is the read-only help address');
  await page.keyboard.press('Control+a');
  assert.equal(await address.evaluate(el=>el.readOnly&&el.selectionStart===0&&el.selectionEnd===el.value.length),true);
  assert.equal(await page.getByRole('button',{name:'刷新设备'}).isDisabled(),true);
  assert.equal(await page.locator('canvas').isVisible(),false);
  const downloadHelp=page.locator('#windows-update-help');
  await downloadHelp.locator('summary').press('Enter');
  const recovery=downloadHelp.getByRole('textbox',{name:'Windows 官网下载恢复地址'});
  assert.equal(await recovery.count(),1);
  assert.equal(await recovery.inputValue(),'https://qfremote.top/download/#windows-download-recovery');
  await recovery.press('Control+a');
  assert.ok(await recovery.evaluate(el=>el.readOnly&&el.selectionEnd===el.value.length));
  await downloadHelp.getByRole('button',{name:'收起更新排查'}).press('Enter');
  assert.equal(await recovery.isVisible(),false);
  assert.deepEqual(outside,[]);
  await page.route('**/old-renderer',async route=>{
    const html=await fs.readFile(path.join(root,'product-desktop.html'),'utf8');
    const older=html.replace(/<div\b[^>]*\bid="bridge-help"[^>]*>[\s\S]*?<\/div>/, '');
    assert.notEqual(older,html);
    await route.fulfill({contentType:'text/html; charset=utf-8',body:older});
  });
  await page.goto(origin+'/old-renderer');
  assert.equal(await page.locator('#bridge-help').count(),0);
  await page.getByRole('status').getByText('当前版本无法核验设备',{exact:true}).waitFor({timeout:2500});
  assert.deepEqual(faults,[],'older renderer markup must not crash');
  assert.equal(await page.locator('canvas').isVisible(),false);
});

test('installed shell without a configured provider gives release help, not a dead retry',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:420,height:720}});
  const faults=[],outside=[];
  page.on('pageerror',error=>faults.push(error.message));
  await page.addInitScript(()=>{
    window.directoryCalls=0;
    window.qfrProduct={
      list:async()=>{window.directoryCalls++;return {state:'directory-not-configured'};},
      onReset:listener=>{window.resetDirectoryFixture=listener;},
      view:async()=>{throw Error('no view should start');},
      stop:async()=>({state:'stopped'}),
    };
  });
  await page.route('**/*', async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin||req.method()!=='GET'){outside.push(url.origin);return route.abort();}
    const file=path.resolve(root,'.'+url.pathname);
    if(!file.startsWith(root+path.sep))return route.abort();
    try{return await route.fulfill({body:await fs.readFile(file),contentType:types[path.extname(file)]});}
    catch{return route.fulfill({status:404,body:''});}
  });
  await page.goto(origin+'/product-desktop.html');
  const status=page.locator('#status'), refresh=page.locator('#refresh'), help=page.locator('#directory-version-help');
  await status.getByText('本版本尚未接入账号与设备服务',{exact:true}).waitFor({timeout:2000});
  assert.equal(await help.isVisible(),true);
  assert.equal(await help.getByRole('textbox',{name:'Windows 官网版本地址'}).inputValue(),'https://qfremote.top/download/#windows');
  assert.equal(await refresh.isDisabled(),true);
  assert.equal(await page.locator('canvas').isVisible(),false);
  await page.evaluate(()=>window.resetDirectoryFixture('refresh'));
  assert.equal(await refresh.isDisabled(),true,'window returning to the foreground must not suggest impossible retry');
  await status.getByText('本版本尚未接入账号与设备服务',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.directoryCalls),1);
  assert.deepEqual(faults,[]);assert.deepEqual(outside,[]);
});
