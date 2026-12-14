import {test,expect} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const web=fileURLToPath(new URL('../',import.meta.url));
const origin='https://fixture.invalid';
const copy=page=>page.getByRole('button',{name:'复制当前页面链接'});
const dialog=page=>page.getByRole('dialog',{name:'复制页面链接'});
const success=page=>page.locator('#toasts').getByText('页面链接已复制。',{exact:true});
async function open(page,mode='defer'){
  const errors=[],writes=[];
  page.on('pageerror',error=>errors.push(String(error)));
  await page.addInitScript(mode=>{
    localStorage.setItem('qf-console-cache',JSON.stringify({user:'sample',displayName:'本地夹具'}));
    window.copyRequests=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:mode==='unavailable'?undefined:{
      writeText(url){
        if(mode==='throw') {window.copyRequests.push({url});throw new Error('fixture only');}
        return new Promise((resolve,reject)=>window.copyRequests.push({url,resolve,reject}));
      }
    }});
  },mode);
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(req.method()!=='GET'){writes.push(p);return route.fulfill({status:405,json:{ok:false}});}
    if(p==='/'||/\.(mjs|js|css|png|html|json|ico|svg)$/.test(p)){
      const file=path.resolve(web,p==='/'?'index.html':p.slice(1));
      if(!file.startsWith(web)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if(p==='/license/api/me')return route.fulfill({json:{ok:true,username:'sample',hasKey:true,webEnabled:true,webBy:'paid',decision:{allow:true,code:'OK'}}});
    if(p==='/home/api/stats')return route.fulfill({json:{ok:true,user:'sample',displayName:'本地夹具',devices:[],isAdmin:false}});
    return route.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/?fixture=excluded#home');
  await expect(page.locator('#homeSec')).toBeVisible();
  await expect(copy(page)).toBeVisible();
  return {errors,writes};
}
const requests=page=>page.evaluate(()=>window.copyRequests.map(r=>r.url));
const clean=r=>{expect(r.errors).toEqual([]);expect(r.writes).toEqual([]);};
test('only a real browser write acknowledgement shows success, after a single request',async({page})=>{
  const r=await open(page);
  await copy(page).press('Enter');
  await expect(copy(page)).toHaveAttribute('aria-busy','true');
  await expect(success(page)).toHaveCount(0);
  await copy(page).press('Enter');
  expect(await requests(page)).toEqual([origin+'/#home']);
  await page.evaluate(()=>window.copyRequests[0].resolve());
  await expect(success(page)).toBeVisible();
  await expect(copy(page)).not.toHaveAttribute('aria-busy','true');
  await expect(dialog(page)).toHaveCount(0);
  await expect(copy(page)).toBeFocused();
  clean(r);
});
for(const mode of ['unavailable','throw','defer']){
  test('manual, readonly fallback when clipboard '+mode,async({page})=>{
    const r=await open(page,mode);
    await copy(page).press('Enter');
    if(mode==='defer') await page.evaluate(()=>window.copyRequests[0].reject(new Error('rejected fixture')));
    const input=dialog(page).getByRole('textbox',{name:'当前页面链接'});
    await expect(dialog(page)).toContainText('浏览器未确认复制');
    await expect(input).toHaveValue(origin+'/#home');
    await expect(input).toHaveAttribute('readonly','');
    await expect(input).toBeFocused();
    await expect(success(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(copy(page)).toBeFocused();
    clean(r);
  });
}
test('late rejection from the exited route cannot replace the new route’s copy state',async({page})=>{
  const r=await open(page);
  await copy(page).press('Enter');
  await page.evaluate(()=>{location.hash='#devices';});
  await expect(page.locator('#view h1')).toHaveText('我的设备');
  await expect(copy(page)).not.toHaveAttribute('aria-busy','true');
  await copy(page).press('Enter');
  expect(await requests(page)).toEqual([origin+'/#home',origin+'/#devices']);
  await page.evaluate(()=>window.copyRequests[0].reject(new Error('late first fixture')));
  await expect(copy(page)).toHaveAttribute('aria-busy','true');
  await expect(dialog(page)).toHaveCount(0);
  await page.evaluate(()=>window.copyRequests[1].resolve());
  await expect(success(page)).toBeVisible();
  clean(r);
});
test('timeout offers manual copy; late success plus route changes do not reopen or announce the old operation',async({page})=>{
  const r=await open(page);
  await page.clock.install();
  await copy(page).press('Enter');
  await page.clock.runFor(5001);
  await expect(dialog(page)).toContainText('浏览器未确认复制');
  expect(await requests(page)).toEqual([origin+'/#home']);
  await page.evaluate(()=>window.copyRequests[0].resolve());
  await expect(success(page)).toHaveCount(0);
  await page.evaluate(()=>{location.hash='#devices';});
  await expect(page.locator('#view h1')).toHaveText('我的设备');
  await expect(dialog(page)).toHaveCount(0);
  clean(r);
});
test('old success cannot appear for a new account generation on the same route',async({page})=>{
  const r=await open(page);
  await copy(page).press('Enter');
  await page.evaluate(()=>{S.sessGen++;window.copyRequests[0].resolve();});
  await expect(copy(page)).not.toHaveAttribute('aria-busy','true');
  await expect(success(page)).toHaveCount(0);
  await expect(dialog(page)).toHaveCount(0);
  clean(r);
});
