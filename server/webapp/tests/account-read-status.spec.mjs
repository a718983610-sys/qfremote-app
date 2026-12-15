import {test,expect} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const web = fileURLToPath(new URL('../',import.meta.url));
const origin = 'https://fixture.invalid';
const login = Date.parse('2026-12-14T01:14:00Z');
const published = {version:'2.4.4',android:{version:'2.4.3'}};
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve=done; });
  return {promise,resolve};
};
async function open(page,{stats={},release=()=>({json:published}),transfer}={}){
  const calls=[],errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  await page.addInitScript(()=>localStorage.setItem('qf-console-cache',JSON.stringify({user:'sample',displayName:'本地夹具'})));
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url()),p=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(p==='/release.json'){
      calls.push({p,method:request.method()});
      return route.fulfill(await release()).catch(()=>{});
    }
    if(p==='/license/api/transfers'){
      calls.push({p,method:request.method()});
      if(transfer) await transfer.promise;
      return route.fulfill({json:{ok:true,incoming:[]}}).catch(()=>{});
    }
    if(p==='/'||/\.(mjs|js|css|png|html|json|ico|svg)$/.test(p)){
      const file=path.resolve(web,p==='/'?'index.html':p.slice(1));
      if(!file.startsWith(web)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if(p==='/license/api/me')return route.fulfill({json:{ok:true,username:'sample',hasKey:true,webEnabled:true,webBy:'paid',decision:{allow:true,code:'OK'}}});
    if(p==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'本地夹具',user:'sample',lastLoginMs:login,devices:[],isAdmin:false,...stats}});
    return route.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/#home');
  await expect(page.locator('#homeSec')).toBeVisible();
  return {calls,errors};
}
const openProfile = async page => {
  await page.evaluate(()=>{ location.hash='#profile'; });
  await expect(page.locator('#pfSec')).toBeVisible();
};
const status = page => page.locator('#pf-release-status');
const button = page => page.locator('#pf-release-check');
const clean = run => {expect(run.errors).toEqual([]);expect(run.calls.every(x=>x.method==='GET')).toBe(true);};

test('homepage and profile agree on the account timestamp, never imply this device or a history link',async({page})=>{
  const r=await open(page);
  await expect(page.locator('#homeSec')).toContainText('2026-12-14 09:14');
  await expect(page.locator('#homeSec')).toContainText('不含设备来源');
  await expect(page.locator('#homeSec')).not.toContainText('本设备');
  await openProfile(page);
  await expect(page.locator('#pfSec')).toContainText('2026-12-14 09:14');
  await expect(page.locator('#pfSec')).toContainText('本页不提供完整登录历史');
  await expect(page.locator('#pfSec').getByRole('button',{name:/登录历史|以前的登录/})).toHaveCount(0);
  clean(r);
});
for(const stats of [{user:'not-current'},{lastLoginMs:String(login)},{lastLoginMs:null}]){
  test('unconfirmed last-login data is withheld on both surfaces: '+JSON.stringify(stats),async({page})=>{
    const r=await open(page,{stats});
    await expect(page.locator('#homeSec')).toContainText('最近登录时间尚未确认');
    await openProfile(page);
    await expect(page.locator('#pfSec')).toContainText('最近登录时间尚未确认');
    await expect(page.locator('#pfSec')).not.toContainText('2026-12-14 09:14');
    clean(r);
  });
}

test('security help and release lookup work while unrelated transfers are stalled',async({page})=>{
  const transfer=deferred();
  try{
    const r=await open(page,{transfer});
    await openProfile(page);
    await expect.poll(()=>r.calls.some(x=>x.p==='/license/api/transfers')).toBe(true);
    await page.locator('#pfSec [data-action=change-password]').press('Enter');
    const help=page.locator('#modalRoot');
    // Owner rule, docs/qa/EIGHTEENTH-BATCH-021-20261214.md: password help is
    // manual verification, not a self-service change. The retired sentence
    // 「网页暂不支持自助改密」 is not the current explanation.
    await expect(help).toContainText('暂无自助改密入口');
    await expect(help).toContainText('转人工');
    await expect(help).toContainText('核验身份');
    const support=help.getByRole('button',{name:'联系客服'});
    await expect(support).toBeVisible();
    await expect(support).toBeEnabled();
    await support.focus();
    await expect(support).toBeFocused();
    await help.getByRole('button',{name:'知道了'}).click();
    await button(page).press('Enter');
    await expect(status(page)).toContainText('Windows：2.4.4；Android：2.4.3');
    await expect(status(page)).toContainText('不是本机安装版本');
    clean(r);
  }finally{transfer.resolve();}
});
test('success-shaped 503, empty JSON and non-version fields do not announce up to date',async({page})=>{
  let attempt=0;
  const r=await open(page,{release:()=>[
    {status:503,json:published},{json:{}},{json:{latest:'9.9.9',version:'unverified',android:{version:244}}},{json:{android:{version:'2.4.3'}}},
  ][attempt++]});
  await openProfile(page);
  for(let i=1;i<=3;i++){
    await button(page).click();
    await expect.poll(()=>attempt).toBe(i);
    await expect(status(page)).toHaveText('暂时无法确认软件发布版本。可以重新查看。');
  }
  await button(page).click();
  await expect(status(page)).toContainText('Windows：未确认；Android：2.4.3');
  await expect(page.locator('#pfSec')).not.toContainText('已是最新');
  clean(r);
});
test('a late release receipt cannot paint a new account-page render or accept another click while waiting',async({page})=>{
  const hold=deferred();
  let attempt=0;
  try{
    const r=await open(page,{release:()=>++attempt===1?hold.promise:({json:{version:'2.5.0'}})});
    await openProfile(page);
    await button(page).press('Enter');
    await expect(status(page)).toContainText('正在读取');
    await button(page).press('Enter');
    expect(attempt).toBe(1);
    await page.evaluate(()=>{location.hash='#home';});
    await expect(page.locator('#homeSec')).toBeVisible();
    await openProfile(page);
    await button(page).click();
    await expect(status(page)).toContainText('Windows：2.5.0');
    const late = page.waitForResponse(u => u.url().endsWith('/release.json'));
    hold.resolve({json:published});
    const received = await late;
    await received.finished();
    await expect(status(page)).toHaveText('Windows：2.5.0；Android：未确认。这是发布版本，不是本机安装版本。');
    clean(r);
  }finally{hold.resolve({json:published});}
});
