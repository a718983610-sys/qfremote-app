// Exercise the actual Web entry, with no accounts, invitations or grants outside these fixtures.
import {test,expect} from '@playwright/test';
import {statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const origin='https://friends.invalid';
const snapshot={ok:true,user:'fixture',friends:[{name:'alice'}],requestsIn:[],requestsOut:[],sharesIn:[],sharesOut:[],myGroups:[{meshid:'group-fixture',name:'示例设备组'}]};
const yes={ok:true,found:true,name:'bob'};
async function fixture(page,o={}) {
  const calls=[];
  await page.routeWebSocket('**/*',s=>s.close());
  await page.addInitScript(()=>localStorage.setItem('qf-console-cache',JSON.stringify({user:'fixture',displayName:'fixture'})));
  await page.route('**/*',r=>{
    const u=new URL(r.request().url());
    if(u.origin!==origin)return r.abort();
    const p=u.pathname;
    if(p==='/license/api/me')return r.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
    if(p==='/home/api/stats')return r.fulfill({json:{ok:true,displayName:'fixture',devices:o.devices??[]}});
    if(p==='/lock/devices')return r.fulfill({json:{ok:true,devices:[]}});
    if(p==='/api/friends/me')return o.me?.(r)??r.fulfill({json:snapshot});
    if(p==='/api/friends/search'){calls.push([p,r.request().postDataJSON()]);return o.search?.(r)??r.fulfill({json:yes});}
    if(p==='/api/friends/request'||p==='/api/friends/share'){
      calls.push([p,r.request().postDataJSON()]);
      return o.write?.(r)??r.fulfill({json:{ok:true}});
    }
    const f=path.resolve(root,p==='/'?'index.html':'.'+p);
    if(f.startsWith(root)&&statSync(f,{throwIfNoEntry:false})?.isFile())return r.fulfill({path:f});
    return r.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/#home');
  await page.waitForFunction(()=>!waitingForColdIdentity && _lastSessionOkAt>0 && S.license?.username==='fixture');
  await page.evaluate(route=>navigate(route),o.route??'friends');
  if(!o.route)await expect(page.getByRole('heading',{name:'好友',exact:true})).toBeVisible();
  const input=page.locator('#fr-q'), submit=page.getByRole('button',{name:'发送好友申请'});
  return {calls, input, submit, async send(){await input.fill('bob');await submit.click();}};
}

test('好友快照业务失败不清成空列表，客服入口可用且可重试',async({page})=>{
  let broken=true;
  await fixture(page,{me:r=>r.fulfill({json:broken?{...snapshot,ok:false,friends:[]}:snapshot})});
  const box=page.locator('#frList');
  await expect(box).toContainText('好友服务暂时不可用');
  await expect(box).not.toContainText('暂无好友');
  await expect(box.getByRole('button',{name:/官方客服/})).toBeVisible();
  broken=false;
  await box.getByRole('button',{name:'重试'}).click();
  await expect(box.getByText('alice',{exact:true})).toBeVisible();
});
test('设备共享读失败不伪装成没有共享',async({page})=>{
  await fixture(page,{route:'devices',me:r=>r.fulfill({status:503,json:{ok:false}})});
  const box=page.locator('#devList');
  await expect(box).toContainText('暂时无法确认好友共享的设备');
  await expect(box).not.toContainText('未添加设备');
});
for(const [title,status,reply,message] of [
  ['查无此账号',200,{ok:true,found:false},'未找到该账号'],
  ['异常响应伪称命中',502,yes,'暂时无法核对账号'],
  ['结果属于其他账号',200,{ok:true,found:true,name:'not-bob'},'查询结果与输入账号不一致']
]){
  test(title+'不发好友申请',async({page})=>{
    const f=await fixture(page,{search:r=>r.fulfill({status,json:reply})});
    await f.send();
    await expect(page.locator('#fr-msg')).toContainText(message);
    expect(f.calls.map(c=>c[0])).toEqual(['/api/friends/search']);
  });
}
test('用户修改账号后，返回的旧查询不会发送原申请',async({page})=>{
  let release, seen;
  const started=new Promise(r=>{seen=r;});
  const ready=new Promise(r=>{release=r;});
  const f=await fixture(page,{search:async r=>{seen();await ready;return r.fulfill({json:yes});}});
  await f.send();
  await started;
  await f.input.fill('charlie');
  const reply=page.waitForResponse(r=>r.url().endsWith('/api/friends/search'));
  release();
  await (await reply).finished();
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  await expect(f.submit).toBeEnabled();
  expect(f.calls.map(c=>c[0])).toEqual(['/api/friends/search']);
  await expect(page.locator('#fr-msg')).not.toContainText('已发送');
});
test('有效的精确查询后只发送一次，收到正确 HTTP 回执才显示已发送',async({page})=>{
  const f=await fixture(page);
  await f.send();
  await expect(page.locator('#fr-msg')).toContainText('好友申请已发送');
  expect(f.calls).toEqual([['/api/friends/search',{username:'bob'}],['/api/friends/request',{username:'bob'}]]);
});
test('换身份后老共享弹窗不可写入新身份',async({page})=>{
  const f=await fixture(page);
  await page.getByRole('button',{name:'共享设备',exact:true}).click();
  const confirm=page.getByRole('button',{name:'确认共享',exact:true});
  await expect(confirm).toBeVisible();
  await page.evaluate(()=>{S.sessGen++;});
  await confirm.click();
  await expect(confirm).toHaveCount(0);
  expect(f.calls).toEqual([]);
});
test('共享的非 2xx 响应不能显示成功',async({page})=>{
  const f=await fixture(page,{write:r=>r.fulfill({status:503,json:{ok:true,msg:'已共享。'}})});
  await page.getByRole('button',{name:'共享设备',exact:true}).click();
  await page.getByRole('button',{name:'确认共享',exact:true}).click();
  await expect(page.locator('#toasts')).toContainText('操作未确认');
  expect(f.calls).toEqual([['/api/friends/share',{username:'alice',meshid:'group-fixture',tier:'view'}]]);
});
