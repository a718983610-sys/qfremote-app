import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml'};
let server, base;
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
async function open(page,reply) {
  const calls=[];
  await page.context().route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  await page.route('**/license/api/me',r=>r.fulfill({status:200,json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}}));
  await page.route('**/home/api/stats',r=>r.fulfill({status:200,json:{ok:true,user:'fixture',displayName:'Fixture',devices:[]}}));
  await page.route('**/appeal',r=>{calls.push('unexpected submission');return r.abort();});
  await page.route('**/appeal/status',r=>{
    calls.push(r.request().method());
    if(!reply) return r.abort();
    return reply(r);
  });
  await page.goto(base+'/index.html#appeal');
  await page.locator('#ap-tab-new').waitFor();
  return calls;
}
const rootView=p=>p.locator('#apRoot');
const tabs=p=>rootView(p).getByRole('tablist',{name:'账号申诉操作'});
test('keyboard switches real labelled tabs without submitting either form',async ({page})=>{
  const calls=await open(page);
  const submit=tabs(page).getByRole('tab',{name:'提交申诉'}), progress=tabs(page).getByRole('tab',{name:'申诉进度'});
  await expect(submit).toHaveAttribute('aria-selected','true');
  await expect(progress).toHaveAttribute('tabindex','-1');
  await submit.focus();
  await page.keyboard.press('ArrowRight');
  await expect(progress).toBeFocused();
  await expect(progress).toHaveAttribute('aria-selected','true');
  await expect(rootView(page).getByRole('tabpanel',{name:'提交申诉'})).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(page.locator('#apq-user')).toBeFocused();
  await expect(page.locator('#apq-user')).toHaveValue('fixture');
  await progress.focus();
  await page.keyboard.press('Home');
  await expect(submit).toBeFocused();
  await expect(submit).toHaveAttribute('aria-selected','true');
  expect(calls).toEqual([]);
});
test('each form control has a matching accessible label even after switching panels',async ({page})=>{
  const calls=await open(page);
  const form=rootView(page).getByRole('tabpanel',{name:'提交申诉'});
  await expect(form.getByLabel('账号',{exact:true})).toHaveValue('fixture');
  await expect(form.getByLabel('账号密码（仅用于核验身份）')).toHaveAttribute('type','password');
  await expect(form.getByLabel('联系邮箱')).toHaveAttribute('type','email');
  await expect(form.getByLabel('情况说明')).toBeVisible();
  await expect(form.getByLabel('新的证据或补充说明',{exact:false})).toBeVisible();
  await tabs(page).getByRole('tab',{name:'申诉进度'}).click();
  await expect(rootView(page).getByRole('tabpanel',{name:'申诉进度'}).getByLabel('账号',{exact:true})).toBeVisible();
  expect(calls).toEqual([]);
});
for (const [status,body] of [[503,'<p class="err">未查询到该账号的申诉记录。</p>'],[200,'<p>不完整的页面</p>']]) {
  test('HTTP '+status+' without a valid progress receipt never means there is no record',async ({page})=>{
    const calls=await open(page,r=>r.fulfill({status,contentType:'text/html; charset=utf-8',body}));
    await page.locator('#ap-tab-q').click();
    await page.locator('#apq-btn').click();
    const feedback=page.locator('#apq-out');
    await expect(feedback).toHaveAttribute('role','status');
    await expect(feedback).toContainText('未能确认申诉进度');
    await expect(feedback).not.toContainText('未查询到');
    expect(calls).toEqual(['POST']);
  });
}
test('an explicit server record remains readable; replacing the result does not duplicate a pending query',async ({page})=>{
  let complete;
  const calls=await open(page,r=>new Promise(resolve=>{complete=()=>resolve(r.fulfill({status:200,contentType:'text/html; charset=utf-8',body:'<div class="ok">审核处理中</div>'}));}));
  await page.locator('#ap-tab-q').click();
  const feedback=page.locator('#apq-out');
  await page.locator('#apq-btn').click();
  await expect(feedback).toHaveAttribute('aria-busy','true');
  await page.locator('#apq-btn').evaluate(btn=>btn.click());
  await expect.poll(()=>!!complete).toBe(true);
  await complete();
  await expect(feedback).not.toHaveAttribute('aria-busy','true');
  await expect(feedback).toHaveText('审核处理中');
  expect(calls).toEqual(['POST']);
});
test('does not attach a delayed progress reply to a different query account',async ({page})=>{
  let complete;
  const calls=await open(page,r=>new Promise(resolve=>{
    complete=()=>resolve(r.fulfill({status:200,contentType:'text/html; charset=utf-8',body:'<div class="ok">上一请求的进度</div>'}));
  }));
  await page.locator('#ap-tab-q').click();
  await page.locator('#apq-btn').click();
  await expect.poll(()=>!!complete).toBe(true);
  await page.locator('#apq-user').fill('another-fixture');
  await complete();
  await expect(page.locator('#apq-out')).toHaveText('查询账号已更改，请重新查询。');
  expect(calls).toEqual(['POST']);
});
