import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// QFR-300: real hashed browser assets; API fixtures contain fake data only.
// Block all external browser requests. HTTP backend integration is tested in
// server/register and server/forum, not claimed by these UI tests.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let server, base;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    const types = { '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' }); fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });

async function fixtures(page, options = {}) {
  const calls = [], errors = [], external = [];
  page.on('pageerror', e => errors.push(String(e)));
  const state = { loggedIn: options.loggedIn !== false, orders: [], ...options };
  if (state.loggedIn) await page.addInitScript(() => localStorage.setItem('qf-console-cache', JSON.stringify({ user: 'fixture-user', displayName: '本地测试用户', isAdmin: false })));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), p = url.pathname;
    if (url.origin !== base) { external.push(url.origin); await route.abort(); return; }
    if (!(p.includes('/api/') || p === '/api/register' || p === '/qf-login' || p === '/logout')) { await route.continue(); return; }
    const body = request.postDataJSON(); calls.push({ path: p, method: request.method(), body });
    let status = 200, data = { ok: true };
    if (p === '/license/api/me') { status = state.loggedIn ? 200 : 401; data = { ok: state.loggedIn, username: 'fixture-user', planName: 'QFRemote 7日套餐', hasKey: true, webEnabled: true, decision: { allow: true, code: 'OK' }, displayStatus: '正常' }; }
    else if (p === '/home/api/stats') data = { ok: true, displayName: '本地测试用户', isAdmin: false, devices: state.devices || [{ name: '本地电脑', online: false, os: 'Windows 11', group: '家庭' }] };
    else if (p === '/lock/devices') data = { devices: [{ id: 'fixture-node', name: '本地电脑', owner: true }] };
    else if (p === '/api/friends/me') data = { ok: true, friends: [], sharesIn: [] };
    else if (p === '/api/device/resolve' || p === '/api/device/presence') data = { ok: false, code: 'OFFLINE', nodeid: 'fixture-node', online: false };
    else if (p === '/license/api/pay/orders') data = { ok: true, orders: state.orders };
    else if (p.endsWith('/cancel')) { state.orders = state.orders.map(o => ({ ...o, status: 'cancelled', canCancel: false, canDelete: true })); }
    else if (p === '/api/forum/me') data = { ok: true, user: state.loggedIn ? 'fixture-user' : null };
    else if (p === '/api/forum/boards') data = { ok: true, boards: [{ key: 'general', name: '综合讨论' }] };
    else if (p === '/api/forum/me') data = { ok: true, user: 'fixture-user' };
    else if (p === '/api/forum/posts') data = request.method() === 'POST' ? { ok: true, pending: true, id: 'p1', msg: '已提交，审核通过后将显示。' } : { ok: true, posts: [] };
    else if (p === '/support/api/session') data = { ok: true, session: 'fixture-support-session', welcome: '您好，本地客服夹具已就绪。' };
    else if (p === '/support/api/message') data = { ok: true, replies: [{ text: '请检查本机设备是否在线。' }] };
    else if (p === '/api/register') data = { ok: true, trialActivated: true };
    else if (p === '/qf-login') { state.loggedIn = true; }
    if (state.reply) { const custom = await state.reply({ p, request, body }); if (custom) { data = custom.data; status = custom.status || 200; } }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
  });
  return { calls, state, errors, external };
}
async function open(page, route, destination = route) {
  // Cold startup intentionally resets to home (product rule, 2026-10-26).
  // Exercise in-app hash navigation after the shell has booted.
  await page.goto(base + '/#home');
  await expect(page.locator('#view h1').first()).toHaveText('首页');
  await page.evaluate(name => { location.hash = '#' + name; }, route);
  await expect(page).toHaveURL(new URL('/#' + destination, base).href);
}
async function clean(f) { expect(f.errors).toEqual([]); expect(f.external).toEqual([]); }

test('device route shows real fixture rows and switches shared-device tab', async ({ page }) => {
  const f = await fixtures(page); await open(page, 'devices');
  await expect(page.locator('#devList')).toContainText('本地电脑');
  await page.locator('[data-tab="shared"]').click();
  await expect(page.locator('#devList')).toContainText('暂无好友共享的设备');
  await page.locator('[data-tab="mine"]').click();
  await expect(page.locator('#devList')).toContainText('本地电脑'); await clean(f);
});
test('empty orders route links to purchase and exposes the three on-sale standard plans and three Pro durations', async ({ page }) => {
  const f = await fixtures(page); await open(page, 'orders');
  await expect(page.locator('#ordList')).toContainText('暂无订单');
  await page.locator('#ordList [data-go="purchase"]').click();
  await expect(page).toHaveURL(/#purchase$/);
  await expect(page.locator('#view')).toContainText('永久套餐已下架，不能新购');
  await expect(page.locator('[data-plan="permanent"]')).toHaveCount(0);
  expect(await page.locator('[data-plan]').evaluateAll(els => els.map(el => el.dataset.plan))).toEqual(['d1','d7','d30','pro1','pro7','pro30']); await clean(f);
});
test('cancel order requires confirmation and refreshes the authoritative list', async ({ page }) => {
  const f = await fixtures(page, { orders: [{ id: 'fixture-order', plan: 'd7', planName: '本地7日套餐', amount: 6, method: 'wechat', status: 'pending_pay', canCancel: true, canContinue: true, remainingSec: 600 }] });
  await open(page, 'orders');
  await page.locator('[data-cancel="fixture-order"]').click();
  expect(f.calls.filter(c => c.path.endsWith('/cancel'))).toHaveLength(0);
  await page.locator('#modalRoot button').filter({ hasText: '取消订单' }).click();
  await expect(page.locator('[data-order="fixture-order"]')).toContainText('已取消');
  expect(f.calls.filter(c => c.path.endsWith('/cancel'))).toHaveLength(1); await clean(f);
});
test('forum publishes trimmed draft once and clears the editor after acceptance', async ({ page }) => {
  const f = await fixtures(page); await open(page, 'forum');
  await expect(page.locator('#foPosts')).toContainText('暂无帖子');
  await page.locator('#fo-title').fill(' 本地测试标题 '); await page.locator('#fo-body').fill(' 本地测试正文 ');
  await page.locator('#fo-pub').click();
  await expect(page.locator('#fo-msg')).toContainText('已提交'); await expect(page.locator('#fo-title')).toHaveValue('');
  const posts = f.calls.filter(c => c.path === '/api/forum/posts' && c.method === 'POST');
  expect(posts).toHaveLength(1); expect(posts[0].body).toEqual({ board: 'general', title: '本地测试标题', body: '本地测试正文' }); await clean(f);
});
test('support starts a conversation, sends its session token and renders response', async ({ page }) => {
  const f = await fixtures(page); await open(page, 'support');
  await expect(page.locator('#supMsgs')).toContainText('夹具已就绪');
  await page.locator('#sup-in').fill('设备连接失败'); await page.locator('#sup-send').click();
  await expect(page.locator('#supMsgs')).toContainText('请检查本机设备是否在线。');
  const sent = f.calls.find(c => c.path === '/support/api/message');
  expect(sent.body).toEqual({ session: 'fixture-support-session', text: '设备连接失败' }); await clean(f);
});
test('ordinary account entering admin route sees denial and makes no admin request', async ({ page }) => {
  const f = await fixtures(page); await open(page, 'admin');
  await expect(page.locator('#view')).toContainText('无权访问');
  expect(f.calls.filter(c => c.path.startsWith('/admin/'))).toHaveLength(0); await clean(f);
});
test('unknown route and malformed percent parameter still render a usable page', async ({ page }) => {
  const f = await fixtures(page); await open(page, 'unknown/%E0%A4%A', 'home');
  await expect(page.locator('#view')).toContainText('本地电脑');
  await page.locator('#sidebar [data-nav="devices"]').click();
  await expect(page.locator('#devList')).toContainText('本地电脑'); await clean(f);
});
test('registration agreement gates submission; successful registration returns to login', async ({ page }) => {
  const f = await fixtures(page, { loggedIn: false });
  await page.goto(base + '/'); await page.locator('[data-act="go-register"]').click();
  await page.locator('#rg-user').fill('fixture123'); await page.locator('#rg-pass').fill('fixture-password'); await page.locator('#rg-pass2').fill('fixture-password');
  await page.locator('#rg-btn').click(); await expect(page.locator('#rg-err')).toContainText('请先阅读并同意');
  expect(f.calls.filter(c => c.path === '/api/register')).toHaveLength(0);
  await page.locator('#rg-agree').check(); await page.locator('#rg-btn').click();
  await expect(page.locator('#loginForm')).toBeVisible();
  expect(f.calls.filter(c => c.path === '/api/register')).toHaveLength(1); await clean(f);
});
test('login establishes authenticated shell through actual login form', async ({ page }) => {
  const f = await fixtures(page, { loggedIn: false });
  await page.goto(base + '/'); await page.locator('#li-user').fill('fixture-user'); await page.locator('#li-pass').fill('fixture-password');
  await page.locator('#li-btn').click();
  await expect(page.locator('#view')).toBeVisible(); await expect(page.locator('#view')).toContainText('本地电脑');
  expect(f.calls.filter(c => c.path === '/qf-login')).toHaveLength(1); await clean(f);
});
test('offline session route renders offline card and leaves no active session frame', async ({ page }) => {
  const f = await fixtures(page); await open(page, 'session/本地电脑');
  await expect(page.locator('#qfMaskT')).toHaveText('设备当前不在线');
  await expect(page.locator('#qfMaskD')).toContainText('设备离线时无法建立会话');
  // The shell keeps a hidden qf-preheat iframe by design. A failed preflight
  // must not promote it to an active qf-session-frame.
  await expect(page.locator('iframe.qf-session-frame')).toHaveCount(0);
  await page.locator('[data-act="mask-back"]').click();
  await expect(page).toHaveURL(new URL('/#device/本地电脑', base).href);
  await expect(page.locator('#view h1').first()).toContainText('本地电脑');
  await expect(page.locator('iframe.qf-session-frame')).toHaveCount(0); await clean(f);
});

test('support identifies actual answer sources, not all automatic messages as AI', async ({ page }) => {
  const f = await fixtures(page); await open(page, 'support');
  await expect(page.locator('#supMsgs')).toContainText('夹具已就绪');
  await expect(page.locator('#view h3')).not.toContainText('AI 通道');
  for (const [reply,label] of [
    [{kind:'answer'}, '官方指引'],
    [{kind:'ai',channel:'ai'}, 'AI 生成'],
    [{kind:'ai'}, '客服提示'],
    [{kind:'clarify',aiStatus:'timeout'}, '官方指引 · AI 响应超时'],
    [{kind:'clarify',aiStatus:'unavailable'}, '官方指引 · AI 暂不可用'],
    [{kind:'ticket-note'}, '工单通知']
  ]) {
    f.state.reply = ({p}) => p === '/support/api/message' && {data:{ok:true,replies:[{...reply,text:'答复'}]}};
    await page.locator('#sup-in').fill('问题');
    await page.locator('#sup-send').click();
    await expect(page.locator('#supMsgs small').last()).toHaveText(label);
  }
  await clean(f);
});
test('support malformed receipt keeps a recoverable draft; late success preserves later text', async ({ page }) => {
  const f = await fixtures(page); await open(page,'support');
  await expect(page.locator('#supMsgs')).toContainText('夹具已就绪');
  f.state.reply = ({p}) => p === '/support/api/message' && {data:{ok:true,replies:[]}};
  const input=page.locator('#sup-in');
  await input.fill('第一条'); await page.locator('#sup-send').click();
  await expect(page.locator('#supMsgs .sup-fail')).toHaveCount(1);
  await expect(input).toHaveValue('第一条');
  let done;
  const pending = new Promise(resolve => { done=resolve; });
  f.state.reply = ({p}) => p === '/support/api/message' && pending;
  await page.locator('#sup-send').click();
  await input.fill('下一条');
  done({data:{ok:true,replies:[{text:'已收到'}]}});
  await expect(page.locator('#supMsgs')).toContainText('已收到');
  expect(await page.evaluate(() => sessionStorage.getItem('qf-support-draft'))).toBe('下一条');
  await clean(f);
});

test('support inbox: unknown is not closed; only the exact ticket and action confirm a reply', async ({ page }) => {
  const { adminPageHtml } = await import('../../ext/page.js');
  const ticket = {id:'ticket_A',status:'open',messages:[],user:'example'};
  let rows = [{...ticket,status:'unknown'}], receipt = {ok:true,ticketId:'ticket_B',action:'reply'};
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === '/admin') return route.fulfill({contentType:'text/html',body:adminPageHtml()});
    if (url.pathname === '/support/api/admin/tickets') return route.fulfill({json:{ok:true,tickets:rows}});
    if (url.pathname === '/support/api/admin/reply') return route.fulfill({json:receipt});
    return route.fulfill({json:{ok:false}});
  });
  await page.goto(base + '/admin#support');
  const inbox=page.locator('#supportInbox');
  await expect(inbox).toContainText('数据格式不正确');
  await expect(inbox).not.toContainText('已关闭');
  rows=[ticket];
  await inbox.getByRole('button',{name:'重新加载'}).click();
  const reply=async () => {
    await inbox.getByRole('button',{name:'回复'}).click();
    await page.locator('#m-input').fill('回复');
    await page.locator('#m-ok').click();
  };
  await reply();
  await expect(page.locator('#toast')).toContainText('未收到对应工单');
  receipt={ok:true,ticketId:ticket.id,action:'reply'};
  await reply();
  await expect(page.locator('#toast')).toHaveText('回复已发送。');
});

const localForumRow = { id: 'p24', title: '键盘测试帖', author: 'fixture-user', board: 'general', body: '仅本地测试', createdAt: 1760000000000, replyCount: 0 };
async function forumFixture(page, list = () => [localForumRow]) {
  return fixtures(page, { reply: async ({ p, request }) => {
    if (p === '/api/forum/posts' && request.method() === 'GET') return { data: { ok: true, posts: await list() } };
    if (p === '/api/forum/posts/p24') return { data: { ok: true, post: localForumRow, replies: [] } };
    return null;
  } });
}

test('B24 forum row is a real tab-stop link; Enter opens detail and focuses return', async ({ page }) => {
  const f = await forumFixture(page);
  await open(page, 'forum');
  const list = page.locator('#foPosts');
  await expect(list.getByText('键盘测试帖')).toBeVisible();
  await page.locator('#foTabs button.on').focus();
  await page.keyboard.press('Tab');
  const row = list.getByRole('link', { name: /键盘测试帖/ });
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute('href', '#post/p24');
  expect((await row.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#post\/p24$/);
  await expect(page.locator('#pfPost')).toContainText('仅本地测试');
  await expect(page.locator('#pf-back')).toBeFocused();
  await clean(f);
});

test('B24 in-page return restores keyboard focus to exactly the opened forum row', async ({ page }) => {
  const f = await forumFixture(page, () => [
    { ...localForumRow, id: 'p25', title: '另一篇帖' }, localForumRow
  ]);
  await open(page, 'forum');
  await page.locator('[data-pid="p24"]').click();
  await expect(page.locator('#pfPost')).toContainText('仅本地测试');
  await page.locator('#pf-back').click();
  await expect(page.locator('[data-pid="p24"]')).toBeFocused();
  await clean(f);
});

test('B24 browser back lands on selected board if its origin post is gone', async ({ page }) => {
  let exists = true;
  const f = await forumFixture(page, () => exists ? [localForumRow] : []);
  await open(page, 'forum');
  await page.locator('[data-pid="p24"]').click();
  await expect(page.locator('#pfPost')).toContainText('仅本地测试');
  exists = false;
  await page.goBack();
  await expect(page.locator('#foPosts')).toContainText('暂无帖子');
  await expect(page.locator('#foTabs button.on')).toBeFocused();
  await clean(f);
});

test('B24 a delayed forum return does not steal focus from a user editing a draft', async ({ page }) => {
  let release;
  const pending = new Promise(resolve => { release = () => resolve([localForumRow]); });
  let returning = false, waiting = false;
  const f = await forumFixture(page, () => {
    if (!returning) return [localForumRow];
    waiting = true;
    return pending;
  });
  await open(page, 'forum');
  await page.locator('[data-pid="p24"]').click();
  await expect(page.locator('#pfPost')).toContainText('仅本地测试');
  returning = true;
  await page.locator('#pf-back').click();
  await expect.poll(() => waiting).toBe(true);
  const draft = page.locator('#fo-title');
  await draft.fill('继续输入');
  release();
  await expect(page.locator('[data-pid="p24"]')).toBeVisible();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('继续输入');
  await clean(f);
});
