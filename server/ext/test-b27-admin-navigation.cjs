'use strict';
// QF_CHROMIUM=/path/to/chromium node --test server/ext/test-b27-admin-navigation.cjs
// Standalone admin document, offline. No live endpoints or administrative actions.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(require.resolve('playwright', {paths:[path.resolve(__dirname, '../webapp/tests')]}));
const { adminPageHtml } = require('./page');
let browser;
after(async () => { if (browser) await browser.close(); });

async function open(t, hash, delayed=false) {
  if (!browser) browser = await chromium.launch({executablePath:process.env.QF_CHROMIUM || undefined});
  const p = await browser.newPage({viewport:{width:320,height:490}, serviceWorkers:'block'});
  p.setDefaultTimeout(5000);
  const errors = [];
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  p.on('pageerror', e => errors.push(e.message));
  t.after(async () => { release(); await p.close(); assert.deepEqual(errors, []); });
  await p.route('**/*', async r => {
    const req = r.request(), u = new URL(req.url());
    if (u.origin !== 'https://fixture.invalid') { errors.push(u.origin); return r.abort(); }
    if (req.method() === 'POST' && u.pathname === '/api/forum/sso-token') return r.fulfill({json:{ok:false}});
    if (req.method() !== 'GET') { errors.push(req.method()+' '+u.pathname); return r.abort(); }
    if (u.pathname === '/admin') return r.fulfill({contentType:'text/html; charset=utf-8',body:adminPageHtml()});
    if (delayed && u.pathname === '/support/api/admin/tickets') {
      await ready;
      return r.fulfill({json:{ok:true,tickets:[{id:'fixture',status:'open',messages:[]}]}});
    }
    return r.fulfill({status:503,json:{ok:false}});
  });
  await p.goto('https://fixture.invalid/admin'+(hash?'#'+hash:''));
  await settle(p);
  return {p, release};
}

async function settle(p) {
  await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}
async function visible(p, selector) {
  assert.ok(await p.locator(selector).evaluate(a => {
    const r = a.getBoundingClientRect(), n = a.parentElement.getBoundingClientRect();
    return r.height >= 44 && r.left >= n.left-1 && r.right <= n.right+1 && r.left >= 0 &&
      r.right <= innerWidth+1 && r.bottom <= innerHeight && a.scrollWidth <= a.clientWidth+1;
  }), 'navigation item clipped: '+selector);
}
async function current(p, key) {
  assert.deepEqual(await p.locator('.adminnav a.on').evaluateAll(a => a.map(x => x.dataset.nav)), [key]);
  await visible(p, '.adminnav a.on');
  assert.deepEqual(await p.locator('.adminnav [aria-current]').evaluateAll(a => a.map(x => [x.dataset.nav,x.getAttribute('aria-current')])), [[key,'page']]);
  assert.equal(await p.locator('.view.on').count(), 1);
}
async function focusedHeading(p, text) {
  await settle(p);
  const active = p.locator(':focus');
  assert.equal(await active.evaluate(a => a.tagName), 'H2');
  assert.match(await active.innerText(), text);
  assert.ok(await active.evaluate(a => {
    const r = a.getBoundingClientRect();
    return a.closest('.view.on') && r.top >= document.querySelector('.stickyhead').getBoundingClientRect().bottom &&
      r.bottom <= innerHeight;
  }), 'heading must not sit behind the sticky navigation');
}

test('cold deep link reveals the correct item without stealing focus; legacy aliases and fallback agree', async t => {
  const {p} = await open(t, 'api');
  await current(p,'api');
  assert.equal(await p.getByRole('navigation',{name:'站长管理'}).count(),1);
  assert.equal(await p.evaluate(() => document.activeElement === document.body), true);
  for (const [hash,key] of [['growthAdmin','growth'],['supportInbox','support'],['forumMute','forum'],
    ['payOrders','orders'],['lic-overview','bans'],['lic-plan','license'],['not-a-view','users']]) {
    await p.evaluate(h => { location.hash = h; }, hash);
    await p.waitForFunction(k => document.querySelector('.adminnav a.on').dataset.nav === k, key);
    await settle(p);
    await current(p,key);
  }
});

test('legacy devices selects devices rather than bans; skip works on the shared card', async t => {
  const {p} = await open(t, 'lic-devices');
  await current(p,'devices');
  await p.getByRole('button',{name:'跳到当前内容'}).press('Enter');
  await focusedHeading(p,/设备异常/);
  assert.equal(new URL(p.url()).hash, '#lic-devices');
});

test('first Tab skips the entire sticky header to the requested section, not the create form', async t => {
  const {p} = await open(t,'');
  const before = await p.evaluate(() => history.length);
  await p.keyboard.press('Tab');
  assert.equal(await p.locator(':focus').innerText(), '跳到当前内容');
  assert.ok(await p.locator(':focus').evaluate(b => {
    const r = b.getBoundingClientRect();
    return r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.height >= 44;
  }));
  await p.keyboard.press('Space');
  await focusedHeading(p,/账号列表/);
  assert.equal(await p.evaluate(() => history.length), before);
  assert.equal(new URL(p.url()).hash,'');
});

test('keyboard activation lands on the right heading; next Tab enters the requested card; no history churn', async t => {
  const {p} = await open(t,'growth');
  const before = await p.evaluate(() => history.length);
  for (const [key,title] of [['orders',/付款订单/],['bans',/封禁台账/],['devices',/设备异常/],
    ['appeals',/登录申诉/],['rebind',/换绑/],['support',/客服/],['forum',/论坛/],['growth',/邀请/],
    ['api',/站长 API/],['users',/账号列表/],['license',/密钥发放/],['genkey',/生成密钥/]]) {
    await p.locator('[data-nav="'+key+'"]').press('Enter');
    await focusedHeading(p,title);
    await current(p,key);
    assert.equal(new URL(p.url()).hash,'#'+key);
  }
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement.id),'gen-plan');
  assert.equal(await p.evaluate(() => history.length),before);
});

test('narrow large type: deep card stays below the header; changing width does not move keyboard focus', async t => {
  const {p} = await open(t,'growth');
  await p.addStyleTag({content:'.adminnav a,.view h2{font-size:28px!important}'});
  await p.locator('[data-nav="genkey"]').click();
  await settle(p);
  assert.ok(await p.locator('#genkey-card h2').first().evaluate(h =>
    h.getBoundingClientRect().top >= document.querySelector('.stickyhead').getBoundingClientRect().bottom));
  await current(p,'genkey');
  await p.setViewportSize({width:900,height:540});
  await p.locator('[data-nav="forum"]').focus();
  await p.setViewportSize({width:320,height:540});
  await p.waitForFunction(() => {
    const item = document.activeElement, box = item.getBoundingClientRect(), row = item.parentElement.getBoundingClientRect();
    return box.left >= row.left-1 && box.right <= row.right+1;
  });
  await visible(p,'[data-nav="forum"]');
  assert.equal(await p.evaluate(() => document.activeElement.dataset.nav), 'forum');
  assert.equal(new URL(p.url()).hash,'#genkey');
});

test('late badge and restored horizontal scroll do not lose the current link or reset vertical reading position', async t => {
  const {p, release} = await open(t,'api',true);
  await current(p,'api');
  await p.setViewportSize({width:320,height:300});
  const y = await p.evaluate(() => { scrollTo(0,45); return scrollY; });
  assert.ok(y > 0);
  release();
  await p.locator('#cnt-support').filter({hasText:'1'}).waitFor();
  await settle(p);
  await current(p,'api');
  await p.evaluate(() => {
    document.querySelector('.adminnav .nrow').scrollLeft = 0;
    dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
  });
  await settle(p);
  await current(p,'api');
  assert.equal(await p.evaluate(() => scrollY),y);
});

test('restricted history fallback, same-panel hash changes and the create shortcut target distinct headings', async t => {
  const {p} = await open(t,'growth');
  await p.evaluate(() => { history.replaceState = () => { throw Error('unsupported'); }; });
  await p.locator('[data-nav="license"]').press('Enter');
  await focusedHeading(p,/密钥发放/);
  await p.evaluate(() => { location.hash = 'genkey'; });
  await p.waitForFunction(() => document.querySelector('.adminnav a.on').dataset.nav === 'genkey');
  await settle(p);
  await current(p,'genkey');
  assert.ok(await p.locator('#genkey-card h2').first().evaluate(h => {
    const box = h.getBoundingClientRect();
    return box.top >= document.querySelector('.stickyhead').getBoundingClientRect().bottom && box.bottom <= innerHeight;
  }));
  await p.evaluate(() => { location.hash = 'create'; });
  await p.waitForFunction(() => document.querySelector('.adminnav a.on').dataset.nav === 'users');
  await p.getByRole('button',{name:'跳到当前内容'}).press('Enter');
  await focusedHeading(p,/创建账号/);
});

test('keyboard focus at a rounded viewport edge leaves room for the focus ring', async t => {
  const {p} = await open(t,'genkey');
  const button = p.locator('#gen-btn');
  await button.evaluate(b => window.scrollBy(0,b.getBoundingClientRect().bottom-innerHeight));
  assert.ok(await button.evaluate(b => Math.abs(b.getBoundingClientRect().bottom-innerHeight) < 1));
  await button.focus();
  assert.ok(await button.evaluate(b => b === document.activeElement && b.getBoundingClientRect().bottom <= innerHeight-5));
});
