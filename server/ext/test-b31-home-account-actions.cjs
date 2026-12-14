'use strict';
// The real /home template rendered locally; this fixture never forwards a request.
const {test,after} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../webapp/tests')]}));
const {homePageHtml} = require('./home-page');
let browser;
after(async()=>{ if(browser) await browser.close(); });
async function open(t,width=1000) {
  if(!browser) browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined});
  const page=await browser.newPage({viewport:{width,height:730},serviceWorkers:'block',reducedMotion:'reduce'});
  page.setDefaultTimeout(1800);
  const errors=[];
  t.after(async()=>{ await page.close(); assert.deepEqual(errors,[]); });
  page.on('pageerror',e=>errors.push(e.message));
  const requests={
    '/home/api/stats':{ok:true,user:'fixture',displayName:'测试',devices:[],groups:[],deviceCount:0,onlineCount:0,storageBytes:0,lastLoginMs:1770000000000},
    '/license/api/me':{ok:true,username:'fixture',planName:'示例套餐',displayStatus:'正常',slots:{pc:0,mobile:0,pcMax:2,mobileMax:2},webEnabled:false,hasKey:false},
    '/license/api/transfers':{ok:true,incoming:[],outgoing:[],keys:[]},
    '/release.json':{version:'2.4.4'}
  };
  await page.route('**/*',r=>{
    const req=r.request(), u=new URL(req.url());
    if(u.origin!=='https://home.invalid'||req.method()!=='GET'){
      errors.push(req.method()+' '+u.pathname); return r.abort();
    }
    if(u.pathname==='/home') return r.fulfill({contentType:'text/html; charset=utf-8',body:homePageHtml()});
    if(u.pathname==='/') return r.fulfill({contentType:'text/html',body:'<title>local destination</title>'});
    if(requests[u.pathname]) return r.fulfill({json:requests[u.pathname]});
    errors.push('unhandled '+u.pathname); return r.abort();
  });
  await page.goto('https://home.invalid/home');
  await page.waitForFunction(()=>document.querySelector('#chipName').textContent==='测试');
  return page;
}
test('no fake authentication, mail change, notes or full login history in visible home entries',async t=>{
  const page=await open(t,375);
  const copy=await page.locator('main').innerText();
  assert.doesNotMatch(copy,/启用双重验证|管理身份验证器|查看账户历史登录记录|更新你的邮箱地址|记录你的想法|永久删除你的账户/);
  assert.match(copy,/前往控制台查看账号与安全选项/);
  assert.match(copy,/人工改密指引/);
  assert.match(copy,/本页不会删除账户/);
});
test('security card and password/deletion help go to the exact account route, not the dashboard',async t=>{
  const page=await open(t);
  for(const label of [/^账号与安全 /,/^改密协助 /,/^申请删除账户 /]){
    await page.getByRole('main').getByRole('button',{name:label}).click();
    assert.equal(new URL(page.url()).hash,'#profile');
    await page.goBack();
    await page.waitForFunction(()=>document.querySelector('#chipName').textContent==='测试');
  }
});
test('recent login moves keyboard focus to the actual single read-only timestamp',async t=>{
  const page=await open(t);
  const button=page.locator('#acctActions').getByRole('button',{name:/^查看最近登录/});
  await button.focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'statLogin');
  assert.notEqual(await page.locator('#statLogin').textContent(),'—');
  assert.equal(await page.locator('#statLogin').evaluate(el=>getComputedStyle(el).outlineStyle),'solid');
  assert.equal(new URL(page.url()).pathname,'/home');
});
test('both real theme controls are synchronized, announced and restored after reload',async t=>{
  const page=await open(t);
  const side=page.locator('#navAcct').getByRole('button',{name:'切换深色模式'});
  const card=page.locator('#acctActions').getByRole('button',{name:/^切换深色模式/});
  assert.equal(await side.getAttribute('aria-pressed'),'false');
  await side.click();
  assert.equal(await card.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('body').evaluate(b=>b.classList.contains('dark')),true);
  await page.reload();
  assert.equal(await card.getAttribute('aria-pressed'),'true');
  await card.click();
  assert.equal(await side.getAttribute('aria-pressed'),'false');
});
