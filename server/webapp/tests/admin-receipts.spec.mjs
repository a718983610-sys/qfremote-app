// Real standalone admin HTML and shipped SPA, all traffic answered locally.
// No admin writes, real accounts, live servers, events, or user data.
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import admin from '../../ext/page.js';
import growth from '../../ext/growth-core.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://fixture.invalid';
const counts = { order:0, appeal:0, rebind:0, device_review:0, forum:0, support:0, profile_mod:2, growth:3, owner_notice:4 };
const overview = {
  ok:true, launched:true, activity:growth.activityState(Date.parse('2030-01-02T00:00:00+08:00'), {launched:true}),
  codes:0, officialCodes:[], relations:{total:0,bound:0,effective:0,pendingReview:0,invalid:0},
  pendingReviewRelations:[], pendingCases:[], eligibility:[]
};
const account = (login, isOwner, exists = true) => ({
  login, isOwner, exists, frozen:false, banned:!exists, licFrozen:false, licBanned:false, liveKeyCount:0
});
const users = [account('owner',true),account('member',false),account('ledger',false,false)];
const queue = {ok:true, counts, token:{status:'none',lastUsedAt:null}, recentDone:[]};
const orders = [1,2].map(stage=>({createdAt:Date.now(),status:'reviewing',stage}));
async function fixture(page, {standalone = false, isAdmin = true, overrides = {}} = {}) {
  const errors = [], requested = [], writes = [];
  const api = {
    users:{json:{ok:true,users}}, appeals:{json:{ok:true,pending:[],recent:[]}},
    'license/overview':{json:{ok:true,keys:[],bans:[],deviceReviews:[],orders:[]}},
    'growth/overview':{json:overview}, orders:{json:{ok:true,orders,enabled:true}}, assistant:{json:queue},
    ...overrides
  };
  page.on('pageerror', e=>errors.push(String(e)));
  await page.routeWebSocket('**/*',()=>{});
  await page.route('**/*', async route=>{
    const req = route.request(), u = new URL(req.url()), p = u.pathname;
    if (u.origin !== origin) { errors.push(u.origin); return route.abort(); }
    if (p.startsWith('/admin/api/')) {
      requested.push(p);
      if (req.method() !== 'GET') { writes.push(p); return route.abort(); }
      const receipt = api[p.slice('/admin/api/'.length)];
      if (receipt) return route.fulfill(receipt);
    }
    if (p === '/admin') return route.fulfill({contentType:'text/html',body:admin.adminPageHtml()});
    if (p === '/license/api/me') return route.fulfill({json:{ok:true,username:'owner',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
    if (p === '/home/api/stats') return route.fulfill({json:{ok:true,user:'owner',displayName:'Owner',isAdmin,devices:[]}});
    if (p === '/api/forum/admin/queue') return route.fulfill({json:{ok:true,muted:[]}});
    if (p === '/' || /\.(js|mjs|css|png|html|json|ico|svg)$/.test(p)) {
      const file = path.resolve(root,p==='/'?'index.html':p.slice(1));
      if (file.startsWith(root) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({path:file});
    }
    return route.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin + (standalone ? '/admin#users' : '/#home'));
  if (!standalone) {
    await expect(page.locator('#shellRoot')).toBeVisible();
    await page.evaluate(()=>{location.hash = '#admin';});
  }
  return {api,requested,check(){expect(errors).toEqual([]);expect(writes).toEqual([]);}};
}

test('owner restrictions, ledger-only record and ordinary actions stay distinct',async({page})=>{
  const f = await fixture(page,{standalone:true});
  await expect(page.locator('#users .row')).toHaveCount(3);
  await expect(page.locator('.owner-row [data-act="freeze"],.owner-row [data-act="ban"]')).toHaveCount(0);
  await expect(page.locator('.owner-row [data-act="rename"]')).toHaveCount(1);
  await expect(page.locator('#users [data-u="member"][data-act="freeze"],#users [data-u="member"][data-act="ban"]')).toHaveCount(2);
  await expect(page.locator('#users')).not.toContainText('账号已删除');
  await expect(page.locator('#users')).toContainText('仅有台账记录');
  await expect(page.locator('#users [data-u="ledger"][data-act="unban"]')).toHaveCount(1);
  f.check();
});
for (const [label, receipt] of [
  ['non-2xx', {status:503,json:{ok:true,users}}],
  ['invalid ok', {json:{ok:'false',users}}],
  ['missing owner flag',{json:{ok:true,users:[{login:'x',exists:true}]}}],
  ['invalid existence',{json:{ok:true,users:[{...users[0],exists:'false'}]}}]
]) test('unconfirmed account list blocked: '+label, async({page})=>{
  const f = await fixture(page,{standalone:true,overrides:{users:receipt}});
  await expect(page.locator('#users')).toContainText('重新加载');
  await expect(page.locator('#users [data-act]')).toHaveCount(0);
  f.api.users = {json:{ok:true, users}};
  await page.locator('#users button').click();
  await expect(page.locator('#users .row')).toHaveCount(3);
  f.check();
});
for (const [label,receipt] of [
  ['non-2xx', {status:503,json:overview}], ['missing fields',{json:{ok:true}}],
  ['unconfirmed', {json:{...overview,ok:'true'}}], ['bad count',{json:{...overview,codes:-1}}],
  ['inconsistent state',{json:{...overview,activity:{state:'open',entranceVisible:false}}}]
]) test('read-only growth unavailable, retry with real calendar state: '+label, async({page})=>{
  const f = await fixture(page,{standalone:true,overrides:{'growth/overview':receipt}});
  await page.locator('[data-nav="growth"]').click();
  const box = page.locator('#growthAdmin');
  await expect(box).toContainText('重新加载');
  await expect(box).not.toContainText('暂无官方邀请码');
  f.api['growth/overview'] = {json:overview};
  await box.locator('button').click();
  await expect(box).toContainText('活动已结束');
  await expect(box).not.toContainText('已上线');
  f.check();
});
test('unconfirmed event response does not mean not set up or no calls', async({page})=>{
  const f = await fixture(page,{standalone:true,overrides:{assistant:{json:{...queue,token:{}}}}});
  await page.locator('[data-nav="api"]').click();
  const box = page.locator('#assistantApi');
  await expect(box).toContainText('重新加载');
  await expect(box).not.toContainText('未生成');
  await expect(box.locator('#tokGen')).toHaveCount(0);
  f.api.assistant = {json:queue};
  await box.locator('button').click();
  await expect(box).toContainText('站长通知 4');
  f.check();
});
test('SPA skips unproven admin role and all admin calls',async({page})=>{
  const f = await fixture(page,{isAdmin:'false'});
  await expect(page.getByText('无权访问',{exact:true})).toBeVisible();
  expect(f.requested).toEqual([]);
  f.check();
});
test('SPA malformed responses never render a zero queue or an inactive API',async({page})=>{
  const f = await fixture(page,{overrides:{
    assistant:{json:{ok:true}}, appeals:{json:{pending:[],recent:[]}},
    users:{json:{ok:true,users:'bad'}}, orders:{json:{ok:true,orders:{}}},
    'license/overview':{status:503,json:{ok:true,deviceReviews:[]}}
  }});
  const box = page.locator('#admBody');
  await expect(box).toContainText('申诉队列加载失败');
  await expect(box).toContainText('令牌状态：未知');
  await expect(box).not.toContainText('尚无调用');
  await expect(box).not.toContainText('暂无待办申诉');
  f.check();
});
test('SPA labels trust only live rows and link to the existing read-only growth view',async({page})=>{
  const f = await fixture(page);
  const box = page.locator('#admBody');
  await expect(box).toContainText('站长通知 4');
  await expect(box).toContainText('资料申诉 2');
  await expect(box).toContainText('邀请活动 3');
  await expect(box).toContainText(/1\s*新订单待一审/);
  await expect(box).toContainText(/2\s*注册账号/);
  await box.locator('[data-anchor="growth"]').click();
  await expect(page).toHaveURL(origin+'/admin#growth');
  await expect(page.locator('#growthAdmin')).toContainText('活动已结束');
  f.check();
});
