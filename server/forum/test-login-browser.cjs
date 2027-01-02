'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require(require.resolve('playwright', {paths:[path.resolve(__dirname,'../webapp/tests')]}));

test('manual forum destination does not resubmit saved credentials or request another SSO', async t => {
  const browser = await chromium.launch({executablePath:process.env.QF_CHROMIUM || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:375,height:812}});
  page.setDefaultTimeout(3500);
  const calls=[], errors=[];
  page.on('pageerror',e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req=route.request();
    const {hostname,pathname}=new URL(req.url());
    if(hostname!=='forum.test')return route.abort();
    if (pathname==='/forum')return route.fulfill({contentType:'text/html; charset=utf-8',body:fs.readFileSync(path.join(__dirname,'forum.html'))});
    if(pathname==='/api/forum/me')return route.fulfill({json:{ok:true,user:null}});
    if(req.method()==='POST'){
      calls.push([pathname, req.postDataJSON()?.remember]);
      return route.fulfill({status:401,json:{ok:false,code:'FORUM_SIGNED_OUT',msg:'请手动登录'}});
    }
    return route.fulfill({json:{ok:true,boards:[],posts:[],items:[]}});
  });
  await page.goto('http://forum.test/forum?signin=manual');
  await page.locator('#showLogin').click();
  const remember=page.locator('#fRemember');
  await remember.waitFor();
  assert.equal(await remember.isChecked(),false);
  assert.deepEqual(calls,[]);
  const inputs=page.locator('#loginCard input:not([type=checkbox])');
  await inputs.nth(0).fill('fixture-user');
  await inputs.nth(1).fill('fixture-browser-only');
  for (const v of [false,true]) {
    await remember.setChecked(v);
    await inputs.nth(1).fill('fixture-browser-only');
    const sent=page.waitForResponse(r=>r.url().endsWith('/api/forum/login'));
    await page.locator('#loginBtn').click();
    await sent;
  }
  assert.deepEqual(calls,[['/api/forum/login',false],['/api/forum/login',true]]);
  await page.goto('http://forum.test/forum');
  await page.locator('#showLogin').waitFor();
  assert.deepEqual(calls.slice(2),[['/api/forum/sso',undefined]]);
  assert.deepEqual(errors,[]);
});
