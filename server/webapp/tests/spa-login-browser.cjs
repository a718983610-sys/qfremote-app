'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const path=require('node:path');
const {readFile}=require('node:fs/promises');
const auth=require('../../../windows/autologin');
const root=path.resolve(__dirname,'..'), origin='https://login-test.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.json':'application/json'};
test('Windows detects the actual web login and reads the chosen device setting with one form submission',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(9000);
  let authenticated=false, loginCount=0, remembered=false;
  await page.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if (u.origin!==origin) return route.abort();
    if (u.pathname==='/license/api/me') return route.fulfill(authenticated
      ? {json:{ok:true,username:'demo',hasKey:true,webEnabled:true,decision:{allow:true}}}
      : {status:401,json:{ok:false}});
    if (u.pathname==='/home/api/stats') return route.fulfill({json:{ok:true,displayName:'demo',devices:[]}});
    if (u.pathname==='/qf-login' && req.method()==='POST') {
      const body=new URLSearchParams(req.postData());
      loginCount++;
      remembered=body.has('qfrememberdevice');
      authenticated=body.get('username')==='demo' && body.get('password')==='local-test-password';
      return route.fulfill({status:200,body:''});
    }
    if (req.method()!=='GET') return route.abort();
    const file=path.resolve(root,'.'+u.pathname);
    if (!file.startsWith(root+path.sep)) return route.abort();
    try { return await route.fulfill({body:await readFile(file),contentType:types[path.extname(file)]}); }
    catch (_) { return route.fulfill({status:404,body:''}); }
  });
  await page.goto(origin+'/index.html');
  await page.locator('#loginForm').waitFor();
  assert.equal((await page.evaluate(auth.DETECT_JS)).state,'login');
  await page.locator('#li-rem').uncheck();
  await page.locator('#li-save').check();
  await page.locator('#li-user').fill('demo');
  await page.locator('#li-pass').fill('local-test-password');
  const reply=await page.evaluate(auth.buildInjectScript({}));
  assert.equal(reply.rememberDevice,false);
  assert.equal(reply.rememberAccount,true);
  assert.equal(loginCount,0);
  await page.locator('#li-btn').click();
  await page.locator('#shellRoot').waitFor();
  const detected=await page.evaluate(auth.DETECT_JS);
  assert.equal(detected.state,'console');
  assert.equal(detected.username,'demo');
  assert.equal(detected.freshLogin,true);
  assert.equal(detected.rememberDevice,false);
  assert.equal(detected.pending,null);
  assert.equal(loginCount,1);
  assert.equal(remembered,false);
  const state=await page.evaluate(()=>({saved:localStorage.getItem('qf-console-cred'),
    privateCopy:sessionStorage.getItem('qfShellPendingLogin')}));
  assert.deepEqual(JSON.parse(state.saved),{u:'demo'});
  assert.equal(state.privateCopy,null);
  await page.evaluate(auth.CLEAR_PAGE_STATE_JS);
  await page.reload();
  await page.locator('#shellRoot').waitFor();
  assert.equal((await page.evaluate(auth.DETECT_JS)).freshLogin,false);
  assert.equal(loginCount,1);
});
