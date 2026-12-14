import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml'};
let server,base;
test.beforeAll(async()=>{
  server=createServer((req,res)=>{
    const file=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);
    if(!file.startsWith(root)||!fs.statSync(file,{throwIfNoEntry:false})?.isFile()){res.writeHead(404).end();return;}
    res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'});
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
const send=(route,status,json)=>route.fulfill({status,json});
const input=page=>page.locator('#sup-in');
async function open(page) {
  const f={user:'first-fixture',calls:[],reply:null};
  await page.context().route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  await page.route('**/license/api/me',r=>send(r,200,{ok:true,username:f.user,hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}));
  await page.route('**/home/api/stats',r=>send(r,200,{ok:true,user:f.user,displayName:'Test',devices:[]}));
  await page.route('**/support/api/session',r=>send(r,200,{ok:true,session:'local-synthetic',welcome:'客服夹具就绪'}));
  await page.route('**/support/api/message',r=>{
    f.calls.push(JSON.parse(r.request().postData()).text);
    return f.reply ? f.reply(r) : send(r,200,{ok:true,replies:[{text:'夹具答复'}]});
  });
  await page.goto(base+'/index.html#support');
  await expect(page.locator('#supMsgs')).toContainText('客服夹具就绪');
  return f;
}
async function reloadSupport(page, owner) {
  await page.reload();
  await page.waitForFunction(user => S.auth === 'in' && S.user === user, owner);
  await page.evaluate(() => navigate('support', null, {force:true}));
  await expect(page.locator('#supMsgs')).toContainText('客服夹具就绪');
}
test('same signed-in account restores a draft; another account and guest do not',async ({page})=>{
  await page.addInitScript(()=>sessionStorage.setItem('qf-support-draft','历史无主草稿'));
  const f=await open(page);
  await expect(input(page)).toHaveValue('');
  await input(page).fill('本人尚未发送');
  await expect.poll(()=>page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('qf-support-draft:v2:')).length)).toBe(1);
  await reloadSupport(page, f.user);
  await expect(input(page)).toHaveValue('本人尚未发送');
  f.user='second-fixture';
  await reloadSupport(page, f.user);
  await expect(input(page)).toHaveValue('');
  await input(page).fill('第二账号草稿');
  await expect.poll(()=>page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('qf-support-draft:v2:')).length)).toBe(2);
  await page.evaluate(()=>Views.support(document.getElementById('view'),null,0,{guest:true}));
  await expect(input(page)).toHaveValue('');
  await input(page).fill('游客本次输入');
  await page.evaluate(()=>Views.support(document.getElementById('view'),null,0,{guest:true}));
  await expect(input(page)).toHaveValue('');
  expect(f.calls).toEqual([]);
});
test('failed send restores this account’s original text, including user-entered whitespace',async ({page})=>{
  const f=await open(page);
  f.reply=r=>send(r,503,{ok:false,msg:'合成错误'});
  await input(page).fill('  只在本账号显示  ');
  await page.locator('#sup-send').click();
  await expect(input(page)).toHaveValue('  只在本账号显示  ');
  await expect(input(page)).toBeFocused();
  expect(f.calls).toEqual(['只在本账号显示']);
});
test('a late successful receipt cannot delete the next draft',async ({page})=>{
  const f=await open(page);
  let finish;
  f.reply=r=>new Promise(resolve=>{finish=()=>resolve(send(r,200,{ok:true,replies:[{text:'夹具收到'}]}));});
  await input(page).fill('第一条');
  await page.locator('#sup-send').click();
  await expect.poll(()=>!!finish).toBe(true);
  await input(page).fill('下一条保留');
  await finish();
  await expect(page.locator('#supMsgs')).toContainText('夹具收到');
  await reloadSupport(page, f.user);
  await expect(input(page)).toHaveValue('下一条保留');
  expect(f.calls).toEqual(['第一条']);
});
test('a late failed request cannot resurrect text deliberately cleared while it was pending',async ({page})=>{
  const f=await open(page);
  let finish;
  f.reply=r=>new Promise(resolve=>{finish=()=>resolve(send(r,503,{ok:false,msg:'迟到的合成错误'}));});
  await input(page).fill('刚发出的旧草稿');
  await page.locator('#sup-send').click();
  await expect.poll(()=>!!finish).toBe(true);
  await input(page).fill('新输入');
  await input(page).fill('');
  await finish();
  await expect(page.locator('#supMsgs')).toContainText('迟到的合成错误');
  await expect(input(page)).toHaveValue('');
  expect(f.calls).toEqual(['刚发出的旧草稿']);
});
