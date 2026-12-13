// Use the actual files-route entry with an isolated mailbox and no remote sessions.
import {test, expect} from '@playwright/test';
import {statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://invite.invalid';
const item = {id:'fixture-invite', filename:'qf-invite-fixture-node.json', size:64, expiresAt:Date.now()+3600000};
const valid = {kind:'session', nodeid:'fixture-node', from:'fixture-sender', vm:11};
const mailbox = {ok:true, files:[item]};

async function open(page, download) {
  let acks = 0;
  await page.routeWebSocket('**/*', s => s.close());
  await page.addInitScript(() => {
    localStorage.setItem('qf-console-cache',JSON.stringify({user:'fixture',displayName:'fixture'}));
  });
  await page.route('**/*', async r => {
    const url = new URL(r.request().url());
    if (url.origin !== origin) return r.abort();
    if (url.pathname === '/license/api/me') return r.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
    if (url.pathname === '/home/api/stats') return r.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
    if (url.pathname === '/lock/devices') return r.fulfill({json:{ok:true,devices:[]}});
    if (url.pathname === '/license/api/files/inbox') return r.fulfill({json:mailbox});
    if (url.pathname === '/license/api/files/fixture-invite/download') return download(r);
    if (url.pathname === '/license/api/files/fixture-invite/ack') {
      acks++; return r.fulfill({json:{ok:true,id:item.id,status:'delivered'}});
    }
    const f = path.resolve(root, url.pathname === '/' ? 'index.html' : '.' + url.pathname);
    if (f.startsWith(root) && statSync(f,{throwIfNoEntry:false})?.isFile()) return r.fulfill({path:f});
    return r.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin + '/#files');
  const button = page.getByRole('button',{name:'打开会话'});
  await expect(button).toBeVisible();
  await page.evaluate(() => {
    window.inviteOpenCalls = [];
    openSession = (kind,ctx) => window.inviteOpenCalls.push({kind,nodeid:ctx.nodeid});
  });
  return {button, acks:()=>acks, opened:()=>page.evaluate(()=>window.inviteOpenCalls)};
}

test('暂时读不到邀请保留重试；手动重试取得有效内容才打开', async({page})=>{
  let attempt=0;
  const f=await open(page,r=>++attempt===1 ? r.fulfill({status:503,json:valid}) : r.fulfill({json:valid}));
  await f.button.click();
  await expect(page.locator('#toasts')).toContainText('暂时无法读取会话邀请');
  await expect(f.button).toBeEnabled();
  expect(await f.opened()).toEqual([]);
  expect(f.acks()).toBe(0);
  await f.button.click();
  await expect.poll(f.acks).toBe(1);
  expect(await f.opened()).toEqual([{kind:'desktop',nodeid:'fixture-node'}]);
});

for (const [name,response] of [
  ['断网',r=>r.abort('failed')],
  ['登录页',r=>r.fulfill({status:200,contentType:'text/html',body:'<html>Sign in</html>'})],
]) {
  test(`${name}不把邀请降为普通文件`,async({page})=>{
    const f=await open(page,response);
    await f.button.click();
    await expect(f.button).toBeEnabled();
    await expect(page.locator('#toasts')).toContainText('暂时无法读取会话邀请');
    expect(await f.opened()).toEqual([]);
    expect(f.acks()).toBe(0);
  });
}

for (const [name,body] of [
  ['目标签不一致', JSON.stringify({...valid,nodeid:'other-device'})],
  ['内容超过邀请信封上限', JSON.stringify({...valid,unused:'x'.repeat(9000)})]
]) {
  test(`${name}只保留普通文件入口，不打开远控或送达`,async({page})=>{
    const f=await open(page,r=>r.fulfill({status:200,contentType:'application/octet-stream',body}));
    await f.button.click();
    await expect(page.locator('#inboxList').getByRole('button',{name:'下载'})).toBeVisible();
    await expect(page.locator('#toasts')).toContainText('内容校验未通过');
    expect(await f.opened()).toEqual([]);
    expect(f.acks()).toBe(0);
  });
}

for (const type of ['离开页面','切换身份']) {
  test(`${type}后迟到的邀请不得触发打开或回执`,async({page})=>{
    let unblock, requested;
    const incoming=new Promise(done=>{requested=done;});
    const bodyReady=new Promise(done=>{unblock=done;});
    const f=await open(page,async r=>{requested();await bodyReady;return r.fulfill({json:valid});});
    await f.button.click();
    await incoming;
    if(type==='离开页面'){
      await page.evaluate(()=>navigate('home'));
      await expect(page.locator('#inboxList')).toHaveCount(0);
    }else await page.evaluate(()=>{S.sessGen++;});
    const response=page.waitForResponse(r=>r.url().endsWith('/fixture-invite/download'));
    unblock();
    await (await response).finished();
    // Allow network decode and the promise continuation to run.
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    expect(await f.opened()).toEqual([]);
    expect(f.acks()).toBe(0);
  });
}
