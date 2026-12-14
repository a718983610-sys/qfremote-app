import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://fixture.invalid';
const box = page => page.locator('#pf-transfers');
const validRow = {id:'test-transfer',to:'sample',from:'test-sender',status:'pending',planName:'测试套餐'};
const hold = () => { let release; const value = new Promise(r => { release=r; }); return {value,release}; };
async function open(page, answer) {
  const reads = [], writes = [], errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(() => localStorage.setItem('qf-console-cache', JSON.stringify({user:'sample',displayName:'隔离夹具'})));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), p = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (request.method() !== 'GET') {
      if (p !== '/points/api/heartbeat') writes.push(p);
      return route.fulfill({status:405,json:{ok:false}});
    }
    if (p === '/' || /\.(mjs|js|css|png|html|json|ico|svg)$/.test(p)) {
      const file = path.resolve(root, p === '/' ? 'index.html' : p.slice(1));
      if (file.startsWith(root) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({path:file});
    }
    if (p === '/license/api/me') return route.fulfill({json:{ok:true,username:'sample',hasKey:true,webEnabled:true,webBy:'paid',decision:{allow:true,code:'OK'}}});
    if (p === '/home/api/stats') return route.fulfill({json:{ok:true,user:'sample',displayName:'隔离夹具',devices:[],isAdmin:false}});
    if (p === '/license/api/transfers') {
      reads.push(p);
      return route.fulfill(await answer(reads.length)).catch(() => {});
    }
    return route.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/#home');
  await expect(page.locator('#homeSec')).toBeVisible();
  await page.waitForFunction(() => S.license?.username === 'sample' && S.stats?.user === 'sample');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => { location.hash='#profile'; });
  await expect(box(page)).toBeVisible();
  return {reads,writes,errors};
}
function clean(r) { expect(r.writes).toEqual([]); expect(r.errors).toEqual([]); }

test('incomplete response is not empty; keyboard retry preserves entered data and restores focus', async ({page}) => {
  const second=hold(), r=await open(page, n=>n===1 ? {json:{ok:false,incoming:[]}} : second.value);
  await expect(box(page).getByRole('status')).toHaveText('转赠列表暂时不可用');
  await page.locator('#pf-key').fill('未提交的测试草稿');
  const retry=box(page).getByRole('button',{name:'重新加载转赠'});
  await retry.press('Enter');
  await expect(retry).toHaveAttribute('aria-disabled','true');
  await retry.press('Enter');
  expect(r.reads).toHaveLength(2);
  second.release({json:{ok:true,incoming:[]}});
  const status=box(page).getByRole('status');
  await expect(status).toHaveText('暂无待领取的转赠');
  await expect(status).toBeFocused();
  await expect(page.locator('#pf-key')).toHaveValue('未提交的测试草稿');
  clean(r);
});

test('wrong account and malformed incoming never render pending rows or empty success', async ({page}) => {
  const responses = [{json:{ok:true,incoming:[{...validRow,to:'different-account'}]}},
    {json:{ok:true,incoming:{}}},{json:{ok:true,incoming:[validRow, validRow]}},
    {json:{ok:true,incoming:[validRow]}}];
  const r=await open(page,n=>responses[n-1]);
  const retry=box(page).getByRole('button',{name:'重新加载转赠'});
  for(let i=0;i<3;i++){
    await expect(box(page).getByRole('status')).toHaveText('转赠列表暂时不可用');
    await expect(box(page).getByText('测试套餐')).toHaveCount(0);
    await expect(retry).not.toHaveAttribute('aria-disabled','true');
    await retry.press('Enter');
    await expect.poll(()=>r.reads.length).toBe(i+2);
  }
  await expect(box(page).getByRole('status')).toHaveText('待领取的转赠已更新');
  await expect(box(page).getByText('测试套餐')).toBeVisible();
  clean(r);
});

test('pending read cannot delay other profile controls or repaint a newer profile', async ({page}) => {
  const first=hold(), r=await open(page,n=>n===1 ? first.value : {json:{ok:true,incoming:[]}});
  try {
    await expect(box(page).getByRole('status')).toHaveText('正在确认待领取的转赠…');
    await page.locator('#pf-gift').click();
    await expect(page.locator('#gf-to')).toBeVisible();
    await page.getByRole('button',{name:'取消',exact:true}).click();
    await page.evaluate(() => { location.hash='#home'; });
    await expect(page.locator('#homeSec')).toBeVisible();
    await page.evaluate(() => { location.hash='#profile'; });
    await expect(box(page).getByRole('status')).toHaveText('暂无待领取的转赠');
    const late = page.waitForResponse(response => response.url().endsWith('/license/api/transfers'));
    first.release({json:{ok:true,incoming:[validRow]}});
    await (await late).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    await expect(box(page).getByRole('status')).toHaveText('暂无待领取的转赠');
    await expect(box(page).getByText('测试套餐')).toHaveCount(0);
    clean(r);
  } finally { first.release({json:{ok:true,incoming:[]}}); }
});
