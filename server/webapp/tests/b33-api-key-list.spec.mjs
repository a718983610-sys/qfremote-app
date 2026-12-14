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
    if(!file.startsWith(root)||!fs.statSync(file,{throwIfNoEntry:false})?.isFile()) {res.writeHead(404).end();return;}
    res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'});
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
const key={
  key_id:'fixture-id', account_id:'test', prefix:'fixture-masked', device_scope:null,
  status:'active', created_at:1780000000000, last_used_at:null, expires_at:null, self_bind:false
};
const endpoint='**/api/lea/v1/keys';
const send=(route,status,json)=>route.fulfill({status,json});
async function open(page,reply) {
  const mutations=[];
  await page.context().route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  await page.route('**/license/api/me',r=>send(r,200,{ok:true,username:'test',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}));
  await page.route('**/home/api/stats',r=>send(r,200,{ok:true,user:'test',displayName:'Test',devices:[]}));
  await page.route(endpoint,r=>{
    if(r.request().method()!=='GET') {mutations.push(r.request().method());return r.abort();}
    return reply(r);
  });
  await page.goto(base+'/index.html#apikeys');
  return {body:page.locator('#akBody'),mutations};
}
test('missing keys are not empty; retry by keyboard returns focus to the confirmed list',async ({page})=>{
  let calls=0;
  const {body,mutations}=await open(page,r=>++calls===1?send(r,200,{ok:true}):send(r,200,{ok:true,keys:[]}));
  await expect(body).toContainText('API 密钥列表尚未确认');
  await expect(body).not.toContainText('暂无 API 密钥');
  await expect(body.getByRole('button',{name:'生成 API 密钥'})).toHaveCount(0);
  await body.getByRole('button',{name:'重新加载'}).focus();
  await page.keyboard.press('Enter');
  await expect(body.getByRole('heading',{name:'我的密钥'})).toBeFocused();
  await expect(body).toContainText('暂无 API 密钥');
  expect(mutations).toEqual([]);
});
for(const [name,status,receipt] of [
  ['duplicate IDs',200,{ok:true,keys:[key,key]}],
  ['foreign owner',200,{ok:true,keys:[{...key,account_id:'another-fixture'}]}],
  ['ambiguous self-bind',200,{ok:true,keys:[{...key,self_bind:'false'}]}],
  ['HTTP error with a positive body',503,{ok:true,keys:[key]}],
  ['a truthy success flag',200,{ok:1,keys:[key]}]
]){
  test('does not present actions or foreign content for '+name,async ({page})=>{
    const {body,mutations}=await open(page,r=>send(r,status,receipt));
    await expect(body).toContainText('API 密钥列表尚未确认');
    await expect(body).not.toContainText('fixture-masked');
    await expect(body.locator('[data-revoke]')).toHaveCount(0);
    expect(mutations).toEqual([]);
  });
}
test('confirmed unused and missing use record remain distinct, unknown status has no action',async ({page})=>{
  const hidden={...key,key_id:'new-fixture',status:'unrecognized-receipt',prefix:'unknown-row',last_used_at:undefined};
  const {body,mutations}=await open(page,r=>send(r,200,{ok:true,keys:[key,hidden]}));
  const known=body.locator('#ak-list .row').filter({hasText:'fixture-masked'});
  const unknown=body.locator('#ak-list .row').filter({hasText:'unknown-row'});
  await expect(known).toContainText('未使用过');
  await expect(known.locator('[data-revoke]')).toHaveCount(1);
  await expect(unknown).toContainText('状态未确认');
  await expect(unknown).toContainText('最后使用：时间未确认');
  await expect(unknown.locator('[data-revoke]')).toHaveCount(0);
  expect(mutations).toEqual([]);
});
test('a GET completing after identity generation changes cannot populate the open view',async ({page})=>{
  let release;
  const {body,mutations}=await open(page,r=>new Promise(resolve=>{release=()=>resolve(send(r,200,{ok:true,keys:[key]}));}));
  await expect.poll(()=>!!release).toBe(true);
  await page.evaluate(()=>{S.sessGen++;});
  const arrived=page.waitForResponse(r=>r.url().includes('/api/lea/v1/keys'));
  await release();
  const receipt=await arrived; await receipt.finished();
  await expect(body.locator('[aria-label="正在读取 API 密钥"]')).toBeVisible();
  await expect(body).not.toContainText('fixture-masked');
  expect(mutations).toEqual([]);
});
