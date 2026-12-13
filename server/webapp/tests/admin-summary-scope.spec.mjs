import {test,expect} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const web=fileURLToPath(new URL('../',import.meta.url));
const origin='https://fixture.invalid';
const paid={ok:true,username:'sample',hasKey:true,webEnabled:true,webBy:'paid',decision:{allow:true,code:'OK'}};
const adminDefaults = {
  '/admin/api/license/overview': {ok:true,deviceReviews:[]},
  '/admin/api/appeals': {ok:true,pending:[],recent:[]},
  '/admin/api/assistant': {ok:true,counts:{order:0,appeal:0,rebind:0,device_review:0,forum:0,support:0,profile_mod:0,growth:0,owner_notice:0},token:{status:'none'},recentDone:[]},
  '/admin/api/users': {ok:true,users:[{login:'sample',exists:true}]},
  '/admin/api/orders': {ok:true,orders:[],enabled:true},
};
async function open(page,responses={},isAdmin=true){
  const calls=[],writes=[],errors=[];
  page.on('pageerror',error=>errors.push(String(error)));
  await page.clock.setFixedTime(new Date('2026-12-14T16:05:00Z'));
  await page.addInitScript(isAdmin=>localStorage.setItem('qf-console-cache',JSON.stringify({user:'sample',isAdmin})),isAdmin);
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    const pathname=url.pathname;
    if(pathname==='/api/forum/sso-token'&&request.method()==='POST')return route.fulfill({status:403,json:{ok:false}}); // existing SSO bootstrap, no data mutation
    if(request.method()!=='GET'){writes.push(url.pathname);return route.fulfill({status:405,json:{ok:false}});}
    if(pathname==='/'||/\.(mjs|js|css|png|html|json|ico|svg)$/.test(pathname)){
      const file=path.resolve(web,pathname==='/'?'index.html':pathname.slice(1));
      if(!file.startsWith(web)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    calls.push(pathname);
    if(pathname in responses){
      const answer=typeof responses[pathname]==='function'?await responses[pathname]():responses[pathname];
      return route.fulfill(answer?.status?answer:{json:answer}).catch(()=>{});
    }
    if(pathname==='/license/api/me')return route.fulfill({json:paid});
    if(pathname in adminDefaults)return route.fulfill({json:adminDefaults[pathname]});
    if(pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'Sample',user:'sample',devices:[],isAdmin}});
    return route.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/#home');
  await expect(page.locator('#shellRoot')).toBeVisible();
  await page.evaluate(()=>{location.hash='#admin';});
  await expect(page.locator('#view h1')).toHaveText('站长管理');
  return {calls,writes,errors};
}

const before = Date.parse('2026-12-14T15:59:00Z');
const after = Date.parse('2026-12-14T16:00:00Z');
const metric = (page,label) => page.locator('#admBody .stat > div').filter({has:page.getByText(label,{exact:true})}).locator('b');
const noMutation = s => {expect(s.errors).toEqual([]);expect(s.writes).toEqual([]);};
test('a capped order/device reply is explicitly a summary, and today follows Beijing midnight',async({page})=>{
  const orders=Array.from({length:80},(_,i)=>({id:'o'+i,status:i<2?'reviewing':'paid',stage:1,createdAt:i===0?after:before}));
  const deviceReviews=Array.from({length:20},(_,i)=>({status:i<3?'pending':'approved'}));
  const s=await open(page,{'/admin/api/orders':{ok:true,orders,enabled:true},'/admin/api/license/overview':{ok:true,deviceReviews}});
  await expect(page.locator('#admBody')).toContainText('两项均非全量');
  await expect(page.locator('#admBody')).toContainText('订单待一审仅统计最近 80 条返回记录');
  await expect(metric(page,'摘要中的今日订单')).toHaveText('1');
  await expect(metric(page,'新订单待一审')).toHaveText('2');
  await expect(metric(page,'摘要中的异常登录待复核')).toHaveText('3');
  await expect(metric(page,'列表中的账号')).toHaveText('1');
  noMutation(s);
});
test('an empty successful summary keeps a real summary zero without claiming a full ledger',async({page})=>{
  const s=await open(page);
  await expect(metric(page,'摘要中的今日订单')).toHaveText('0');
  await expect(metric(page,'摘要中的异常登录待复核')).toHaveText('0');
  await expect(page.locator('#admBody')).toContainText('两项均非全量');
  noMutation(s);
});
for(const value of [undefined,String(after),8640000000000001]){
  test('invalid submission time leaves today unknown without hiding known review status: '+String(value),async({page})=>{
    const s=await open(page,{'/admin/api/orders':{ok:true,enabled:true,orders:[{id:'bad',status:'reviewing',stage:1,createdAt:value},{id:'valid',status:'paid',createdAt:after}]}});
    await expect(metric(page,'摘要中的今日订单')).toHaveText('—');
    await expect(metric(page,'新订单待一审')).toHaveText('1');
    await expect(page.locator('#admBody [role=status]').filter({hasText:'部分订单没有有效提交时间'})).toBeVisible();
    noMutation(s);
  });
}
test('a failed order response stays unknown even with a success-shaped payload',async({page})=>{
  const s=await open(page,{'/admin/api/orders':{status:503,json:{ok:true,orders:[],enabled:true}}});
  await expect(metric(page,'摘要中的今日订单')).toHaveText('—');
  await expect(metric(page,'新订单待一审')).toHaveText('—');
  await expect(metric(page,'摘要中的异常登录待复核')).toHaveText('0');
  noMutation(s);
});
test('ordinary account cannot fetch the summary',async({page})=>{
  const s=await open(page,{},false);
  await expect(page.locator('#view')).toContainText('无权访问');
  expect(s.calls.filter(p=>p.startsWith('/admin/'))).toEqual([]);
  noMutation(s);
});
test('summary notes and labels fit a narrow viewport without page-level sideways scroll',async({page})=>{
  await page.setViewportSize({width:360,height:640});
  const s=await open(page);
  const notes=page.locator('#admBody .grid3 p').filter({hasText:/订单待一审仅统计|两项均非全量/});
  await expect(notes).toHaveCount(2);
  for(const note of await notes.all()){
    await expect(note).toBeVisible();
    expect(await note.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  noMutation(s);
});
