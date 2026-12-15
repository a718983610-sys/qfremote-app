'use strict';
// 用本机 Chrome 打开独立客服页。不连接生产，账号为虚构测试头。
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../../server/friends/support/support-store');
const { createEngine } = require('../../server/friends/support/support');
const { createSupportRouter } = require('../../server/friends/support/http-router');

async function main() {
  const { chromium } = require('playwright-core');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-browser-'));
  const store = createStore(dir);
  const engine = createEngine({
    store,
    providers: {
      async getFreeze() { return { available: true, frozen: false, fails: 0 }; },
      async getAppeal() { return { available: true, status: null }; },
      async getBan() { return { available: true, banned: false }; },
      async getPoints() { return { available: false }; },
      async getLicenseState() { return { available: true, found: true, displayStatus: '正常', planName: 'QFRemote 试用套餐', maskedKey: '—', webEnabled: false, webBy: null }; },
      async verifyPassword() { return { available: true, ok: false }; }
    }
  });
  const pageHtml = fs.readFileSync(path.join(__dirname, '../../server/friends/support/support-page.html'), 'utf8');
  const router = createSupportRouter({
    engine, store,
    authenticate: req => {
      const m = String(req.headers.cookie || '').match(/(?:^|;\s*)qf_user=([^;]+)/);
      return m ? decodeURIComponent(m[1]) : null;
    },
    authenticateAdmin: req => req.headers['x-test-admin'] === '1'
  });
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && (u.pathname === '/support' || u.pathname === '/support/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(pageHtml);
      return;
    }
    router(req, res).then(handled => { if (!handled) { res.writeHead(404); res.end('not found'); } });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({
    executablePath: process.env.QF_CHROME || '/usr/local/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  const evidence = [];
  async function shot(page, name) {
    const file = path.join(__dirname, 'logs', name + '.png');
    await page.screenshot({ path: file, fullPage: true });
    evidence.push(file);
  }
  const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
  const t0 = Date.now();
  await page.goto(base + '/support', { waitUntil: 'networkidle' });
  await page.waitForSelector('.bubble');
  const head = await page.locator('#headState').innerText();
  const disclosure = await page.locator('.disclosure').innerText();
  const welcome = await page.locator('.bubble .name').first().innerText();
  await page.locator('#msgInput').fill('网页版为什么打不开');
  await page.locator('#msgInput').press('Enter');
  await page.waitForFunction(() => document.body.innerText.includes('不含网页版远程控制'));
  const answerMs = Date.now() - t0;
  const body = await page.locator('body').innerText();
  await shot(page, 'narrow-trial-web');
  await page.locator('#msgInput').fill('转人工');
  await page.locator('#sendBtn').click();
  await page.waitForFunction(() => document.body.innerText.includes('尚未建单') || document.body.innerText.includes('自助'));
  const afterOne = await page.locator('body').innerText();
  const ticketsAfterOne = Object.keys(store.allTickets()).length;
  await page.locator('#msgInput').fill('转人工');
  await page.locator('#sendBtn').click();
  await page.waitForFunction(() => document.body.innerText.includes('一句话'));
  await page.locator('#msgInput').fill('画面一直黑，需要人工看一下');
  await page.locator('#sendBtn').click();
  await page.waitForFunction(() => document.body.innerText.includes('联系邮箱'));
  await page.locator('#msgInput').fill('me@example.com');
  await page.locator('#sendBtn').click();
  await page.waitForFunction(() => document.body.innerText.includes('已转人工客服'));
  const tickets = Object.values(store.allTickets());
  await shot(page, 'narrow-handoff');
  const focus = await page.evaluate(() => document.activeElement && document.activeElement.id);
  await browser.close();
  server.close();
  const result = {
    viewport: '390x780 headless Chrome',
    electron: 'not-run',
    answerMs,
    head, welcome,
    disclosureMentionsZhipu: disclosure.includes('智谱'),
    showsConnectedModel: body.includes('已连接模型'),
    trialAnswerShown: body.includes('不含网页版远程控制'),
    labeledOfficial: body.includes('官方指引'),
    oneClickTickets: ticketsAfterOne,
    oneClickStillGuide: /自助|尚未/.test(afterOne),
    tickets: tickets.map(t => ({ id: t.id, status: t.status, anon: t.anon, email: t.email, description: t.description })),
    focusAfterSubmit: focus,
    shots: evidence
  };
  const file = path.join(__dirname, 'logs', 'browser-support.json');
  fs.writeFileSync(file, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}

main().catch(e => { console.error(e); process.exit(1); });
