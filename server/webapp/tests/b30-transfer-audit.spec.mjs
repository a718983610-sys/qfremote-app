import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const mime = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml'};
let server, base;
test.beforeAll(async () => {
  server = createServer((req,res) => {
    const file = path.resolve(root,'.'+ new URL(req.url,'http://localhost').pathname);
    if (!file.startsWith(root) || !fs.statSync(file,{throwIfNoEntry:false})?.isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'});
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  base = 'http://127.0.0.1:'+server.address().port;
});
test.afterAll(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });

const endpoint = '**/license/api/files/audit?limit=50', retry = '[data-audit-retry]';
const row = (transferId, filename = '样例文件.txt') => ({transferId, filename, result:'completed', size:0, startedAt:1780000000000});
const reply = (route, status, json) => route.fulfill({status,json});
async function open(page) {
  await page.context().route("**/*",route => route.request().url().startsWith(base+"/") ? route.continue() : route.abort());
  await page.route('**/license/api/me',r => reply(r,200,{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}));
  await page.route('**/home/api/stats',r => reply(r,200,{ok:true,displayName:'fixture',devices:[]}));
  await page.goto(base+'/index.html#files');
  return page.locator('#auditList');
}
test('non-200 cannot display records; keyboard retry restores loading and completed state focus',async ({page}) => {
  let count = 0, complete;
  await page.route(endpoint,route => ++count === 1 ? reply(route,503,{ok:true,audit:[row('old','不应显示.txt')]}) :
    new Promise(resolve => { complete = () => resolve(reply(route,200,{ok:true,audit:[row('new')]})); }));
  const box = await open(page);
  await expect(box).toContainText('传输记录暂时不可用');
  await expect(box).not.toContainText('不应显示');
  await box.locator(retry).focus();
  await page.keyboard.press('Enter');
  const loading = box.getByRole('status',{name:'正在查询传输记录'});
  await expect(loading).toBeFocused();
  await expect.poll(() => !!complete).toBe(true);
  await complete();
  await expect(box.getByRole('list')).toBeFocused();
  await expect(box.getByRole('listitem')).toContainText('样例文件.txt');
  expect(count).toBe(2);
});
for (const [name,body] of [
  ['null row',{ok:true,audit:[null]}],
  ['unrecognized result',{ok:true,audit:[{...row('x'),result:'unknown'}]}],
  ['duplicate id',{ok:true,audit:[row('dup'),row('dup')]}],
  ['truthy success flag',{ok:'true',audit:[]}]
]) {
  test('malformed result is not an empty or successful audit: '+name,async ({page}) => {
    await page.route(endpoint,route => reply(route,200,body));
    const box = await open(page);
    await expect(box.getByRole('button',{name:'重试'})).toBeVisible();
    await expect(box.getByRole('listitem')).toHaveCount(0);
    await expect(box.getByRole('status')).toHaveText('传输记录暂时不可用。');
  });
}
test('a late read cannot replace a newer confirmed empty result from the same view',async ({page}) => {
  let calls=0, release;
  await page.route(endpoint,route => ++calls === 1 ?
    new Promise(resolve => { release=() => resolve(reply(route,200,{ok:true,audit:[row('old','迟到.txt')]})); }) :
    reply(route,200,{ok:true,audit:[]}));
  const box = await open(page);
  await expect.poll(() => calls).toBe(1);
  await page.evaluate(() => mountAuditList(document.getElementById('view'),renderSeq));
  const lagged = page.waitForResponse(r => r.url().includes('/files/audit?'));
  await release();
  await lagged;
  await expect(box.getByRole('status')).toContainText('暂无');
  await expect(box).not.toContainText('迟到.txt');
});
