import {test,expect} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const web=fileURLToPath(new URL('../',import.meta.url));
const origin='https://fixture.invalid';
const paid={ok:true,username:'sample',hasKey:true,webEnabled:true,webBy:'paid',decision:{allow:true,code:'OK'}};
const points={ok:true,user:'sample',points:0,totalSeconds:0,earn:{balance:0,checkinDone:false,todayGranted:0,todayCap:10}};
const offer={plan:'d1',planName:'1 日密钥',cost:200};
const empty={ok:true,offers:[],records:[]};
const record={at:1730000000000,note:'定向记录',delta:-200};
const key={keyId:'key-fixture',lifecycle:'unactivated',canRedeem:true,activated:false,masked:'QF••••018'};
async function open(page,responses={}){
  const calls=[],writes=[];
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(request.method()!=='GET'){writes.push(url.pathname);return route.fulfill({status:405,json:{ok:false}});}
    const pathname=url.pathname;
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
    if(pathname==='/points/api/me')return route.fulfill({json:points});
    if(pathname==='/points/api/welfare')return route.fulfill({json:empty});
    if(pathname==='/license/api/mykeys')return route.fulfill({json:{ok:true,keys:[]}});
    if(pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'Sample',devices:[],isAdmin:false}});
    return route.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/#points');
  await expect(page.locator('#shellRoot')).toBeVisible();
  return {calls,writes};
}

test('a real zero and three confirmed empty sections still render as available',async({page})=>{
  const s=await open(page);
  await expect(page.locator('#pt-balance')).toHaveText('0');
  await expect(page.locator('#ptsBody')).toContainText('暂无可兑换福利');
  await expect(page.locator('#ptsBody')).toContainText('暂无兑换记录');
  await expect(page.locator('#pt-pending')).toContainText('暂无待兑换密钥');
  await expect(page.locator('#pt-sign')).toBeEnabled();
  expect(s.writes).toEqual([]);
});

test('a successful read marker does not make conflicting balances, string seconds or an unknown check-in real',async({page})=>{
  const s=await open(page,{'/points/api/me':{...points,points:55,totalSeconds:'0',earn:{balance:0,checkinDone:'false',todayGranted:-1,todayCap:10,nextPointInSec:'0'}}});
  await expect(page.locator('#pt-balance')).toHaveText('—');
  await expect(page.locator('#ptsBody .stat b')).toHaveText(['—','—','— / 10']);
  await expect(page.locator('#pt-sign')).toBeDisabled();
  await expect(page.locator('#pt-sign')).toHaveText('状态待核对');
  await expect(page.locator('#ptsBody')).not.toContainText('距下一分约');
  expect(s.writes).toEqual([]);
});

test('invalid welfare records and pending keys fail independently, with confirmed and unknown costs still distinct',async({page})=>{
  const broken={...key,activated:true};
  const s=await open(page,{
    '/points/api/welfare':{ok:true,offers:[offer,{plan:'d7',planName:'7 日密钥',cost:'500'}],records:[null]},
    '/license/api/mykeys':{ok:true,keys:[broken]}
  });
  await expect(page.locator('[data-redeem=d1]')).toHaveAttribute('data-cost','200');
  await expect(page.locator('[data-redeem=d7]')).toBeDisabled();
  await expect(page.locator('#ptsBody')).toContainText('兑换记录加载失败');
  await expect(page.locator('#pt-pending')).toContainText('待兑换列表加载失败');
  await expect(page.locator('[data-keyredeem]')).toHaveCount(0);
  expect(s.writes).toEqual([]);
});

test('non-200 success-looking lists show failure, while a retry uses an actual valid receipt',async({page})=>{
  let first=true;
  const s=await open(page,{'/points/api/welfare':()=>first?{status:503,json:{...empty,offers:[offer]}}:{ok:true,offers:[offer],records:[record]}});
  await expect(page.locator('#ptsBody')).toContainText('福利列表加载失败');
  await expect(page.locator('#ptsBody')).toContainText('兑换记录加载失败');
  await expect(page.locator('[data-redeem=d1]')).toHaveCount(0);
  first=false;
  await page.locator('[data-pts-retry]').first().click();
  await expect(page.locator('[data-redeem=d1]')).toHaveCount(1);
  await expect(page.locator('#ptsBody')).toContainText('定向记录');
  expect(s.writes).toEqual([]);
});

test('a positive delta cannot be labelled as a redemption debit on the spend-only list',async({page})=>{
  const s=await open(page,{'/points/api/welfare':{...empty,records:[{...record,delta:200}]}});
  await expect(page.locator('#ptsBody')).toContainText('兑换记录加载失败');
  await expect(page.locator('#ptsBody')).not.toContainText('仅记录扣分');
  expect(s.writes).toEqual([]);
});

test('record status only follows explicit refund or pending evidence; other spend never implies delivery',async({page})=>{
  const s=await open(page,{'/points/api/welfare':{...empty,records:[
    {...record,welfareState:'refunded'},{...record,welfareState:'pending'},{...record,welfareState:'unverified'},record
  ]}});
  await expect(page.locator('[data-welfare-state]')).toHaveText(['积分已退回','兑换结果待核对','仅记录扣分','仅记录扣分']);
  expect(s.writes).toEqual([]);
});

for(const attempted of [{user:'other'},{persisted:false},{forceLogout:true}]){
  test('unconfirmed points snapshot must not display a success balance: '+Object.keys(attempted)[0],async({page})=>{
    const s=await open(page,{'/points/api/me':{...points,...attempted}});
    await expect(page.locator('#ptsBody')).toContainText('积分服务暂时不可用');
    await expect(page.locator('#pt-balance,#pt-sign')).toHaveCount(0);
    expect(s.writes).toEqual([]);
  });
}
