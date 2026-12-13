// Optional joint check: install server/friends/chat and server/webapp/tests dependencies,
// then node --test chat-receipts-roundtrip.mjs. Only local synthetic identities, no Mesh or external services.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
const root = new URL('../', import.meta.url);
const localRequire = createRequire(new URL('../../friends/chat/package.json', import.meta.url));
const {createChatHandler} = localRequire('./chat-server');
const {WebSocketServer} = localRequire('ws');

test('two isolated #chat clients: encrypted send, lost reply, manual retry, peer read and automatic echo reconciliation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'qf-ui-chat-'));
  const oldProfilePath = process.env.QFLIC_SECRET_FILE;
  process.env.QFLIC_SECRET_FILE = path.join(dir,'no-profile-service');
  let browser, app, local;
  t.after(async () => {
    await browser?.close();
    if (app) await new Promise(resolve => app.close(resolve));
    if (local) await new Promise(resolve => local.close(resolve));
    if (oldProfilePath === undefined) delete process.env.QFLIC_SECRET_FILE;
    else process.env.QFLIC_SECRET_FILE=oldProfilePath;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const users=['fixture-a','fixture-b'];
  local = new WebSocketServer({host:'127.0.0.1',port:0});
  await once(local,'listening');
  local.on('connection',(ws,req) => {
    const match = users.find(name => req.headers.cookie === 'xid=' + name);
    if (!match) return ws.close();
    ws.send(JSON.stringify({action:'userinfo',userinfo:{name:match}}));
  });
  const cfg={mcUrl:'ws://127.0.0.1:'+local.address().port,friendsFile:path.join(dir,'friends.json'),
    dataFile:path.join(dir,'chat.json'),logFile:path.join(dir,'test.log'),sessionMasterKeyFile:path.join(dir,'test.key')};
  fs.writeFileSync(cfg.friendsFile,JSON.stringify({pairs:[users]}));
  app = http.createServer(createChatHandler(cfg));
  await new Promise(resolve => app.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+app.address().port;
  browser = await chromium.launch({headless:true,executablePath:process.env.QF_CHROMIUM_EXECUTABLE || undefined});
  const errors=[];
  async function start(user) {
    const context=await browser.newContext({viewport:{width:1366,height:900},serviceWorkers:'block'});
    await context.addCookies([{url:origin,name:'xid',value:user}]);
    const page=await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror',error => errors.push(error.message));
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.route('**/*',r => {
      const url=new URL(r.request().url());
      if (url.origin!==origin) return r.abort();
      const p=url.pathname;
      if (p.startsWith('/chat/')) return r.continue();
      if (!/^\/(?:[\w.-]+\.(?:js|mjs|css|html|ico)|locales\/[\w.-]+\.json)$/.test(p)) return r.abort();
      return r.fulfill({path:fileURLToPath(new URL(p.slice(1),root))});
    });
    await page.goto(origin+'/index.html');
    await page.waitForSelector('.authwrap');
    // Only the enclosing console's login state is a fixture. Chat boot, keys, poll, vault and send/read run unchanged.
    await page.evaluate(async user => {
      document.getElementById('authRoot').hidden=true;
      document.getElementById('shellRoot').hidden=false;
      Object.assign(S,{auth:'in',user,route:{name:'chat'},license:{ok:true,username:user,hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      checkSession=async()=>true;
      await Views.chat(document.getElementById('view'),'');
    },user);
    await page.waitForFunction(() => CH.historyLoaded && !CH.locked && !!CH.pollTimer);
    return page;
  }
  const a=await start(users[0]), b=await start(users[1]);
  const marker='离线联测 · 消息与回执';
  await a.bringToFront();
  await a.evaluate(()=>chStopPolling());
  await a.waitForFunction(()=>!CH.pollBusy);
  await a.click('[data-peer="fixture-b"]');
  await a.fill('#chInput',marker);
  // Lose only the response, after the real service committed the message.
  await a.route('**/chat/api/send',async r => {
    const sent=await r.fetch();
    assert.equal(sent.status(),200);
    await r.abort();
  },{times:1});
  await a.click('#chSend');
  await expect(a.locator('#chRead')).toContainText('未确认');
  await expect(a.locator('#chInput')).toHaveValue(marker);
  await a.click('#chSend');
  await expect(a.locator('#chRead')).toHaveText('已发送');
  await expect(a.locator('#chInput')).toHaveValue('');
  await b.bringToFront();
  await b.evaluate(()=>chPollOnce());
  await expect(b.locator('[data-peer="fixture-a"] .cht-badge')).toHaveText('1',{timeout:8000});
  await b.click('[data-peer="fixture-a"]');
  await expect(b.locator('#chMsgs .cht-bub')).toHaveText(marker);
  await expect(b.locator('[data-peer="fixture-a"] .cht-badge')).toHaveCount(0);
  await a.bringToFront();
  await a.evaluate(()=>chPollOnce());
  await expect(a.locator('#chRead')).toHaveText('对方已读',{timeout:8000});
  await expect(a.locator('#chMsgs [data-chat-seq]')).toHaveText('对方已读');
  const raw=fs.readFileSync(cfg.dataFile,'utf8');
  const data=JSON.parse(raw);
  assert.equal(raw.includes(marker),false);
  assert.equal(Object.keys(data.messages).length,1);
  assert.deepEqual(users.map(name=>data.vault[name].length),[1,1]);
  assert.equal(data.readMarks[JSON.stringify(users)][users[1]],Object.values(data.messages)[0].seq);
  // Same failure without manual retry: decrypting the sender's own echo is independent proof.
  let attempts=0;
  await a.route('**/chat/api/send',async r => {
    attempts++;
    const sent=await r.fetch();
    assert.equal(sent.status(),200);
    await r.abort();
  });
  await a.fill('#chInput',marker+' · 对账');
  await a.click('#chSend');
  await expect(a.locator('#chRead')).toContainText('未确认');
  await a.evaluate(()=>chPollOnce());
  await expect(a.locator('#chRead')).toHaveText(/^(已发送|对方已读)$/);
  await expect(a.locator('#chInput')).toHaveValue('');
  assert.equal(attempts,1);
  const final=fs.readFileSync(cfg.dataFile,'utf8');
  assert.equal(final.includes(marker),false);
  assert.equal(Object.keys(JSON.parse(final).messages).length,2);
  assert.deepEqual(errors,[]);
});
