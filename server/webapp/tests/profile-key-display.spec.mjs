import {test,expect} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const web=fileURLToPath(new URL('../',import.meta.url));
const origin='https://fixture.invalid';
const masked='FIXTURE-••••';
const alpha='FIXTURE-DISPLAY-A';
const beta='FIXTURE-DISPLAY-B';
const reveal=page=>page.locator('#pf-reveal');
const shown=page=>page.locator('#pf-masked');
const modal=page=>page.getByRole('dialog',{name:'查看完整密钥'});
async function open(page,answer=()=>({json:{ok:true,key:alpha}}),transferHold=null){
  const errors=[], requests=[], otherWrites=[];
  page.on('pageerror',error=>errors.push(String(error)));
  await page.addInitScript(()=>localStorage.setItem('qf-console-cache',JSON.stringify({user:'sample',displayName:'隔离夹具'})));
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(p==='/license/api/status/reveal'){
      requests.push({method:req.method(),body:req.postDataJSON()});
      return route.fulfill(await answer(requests.length)).catch(()=>{});
    }
    if(p==='/points/api/heartbeat'&&req.method()==='POST')return route.fulfill({status:405,json:{ok:false}});
    if(req.method()!=='GET'){otherWrites.push(p);return route.fulfill({status:405,json:{ok:false}});}
    if(p==='/'||/\.(mjs|js|css|png|html|json|ico|svg)$/.test(p)){
      const file=path.resolve(web,p==='/'?'index.html':p.slice(1));
      if(!file.startsWith(web)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if(p==='/license/api/me')return route.fulfill({json:{ok:true,username:'sample',hasKey:true,webEnabled:true,webBy:'paid',maskedKey:masked,decision:{allow:true,code:'OK'}}});
    if(p==='/home/api/stats')return route.fulfill({json:{ok:true,user:'sample',displayName:'隔离夹具',devices:[],isAdmin:false}});
    if(p==='/license/api/transfers'){
      if(transferHold) await transferHold;
      return route.fulfill({json:{ok:true,incoming:[]}}).catch(()=>{});
    }
    return route.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/#home');
  await expect(page.locator('#homeSec')).toBeVisible();
  await page.evaluate(()=>{location.hash='#profile';});
  await expect(shown(page)).toHaveText(masked);
  if(!transferHold) await expect(page.locator('#pf-transfers')).toContainText('暂无待领取的转赠');
  return {requests,errors,otherWrites};
}
const clean=r=>{expect(r.errors).toEqual([]);expect(r.otherWrites).toEqual([]);};
async function verify(page){
  await reveal(page).press('Enter');
  const field=modal(page).getByLabel('请输入账号密码核验');
  await expect(field).toBeFocused();
  await field.fill('fixture-not-a-password');
  await modal(page).getByRole('button',{name:'核验'}).click();
}
test('native keyboard action can verify, reveal, then conceal without a second request',async({page})=>{
  const r=await open(page);
  await expect(reveal(page)).toHaveRole('button');
  await verify(page);
  await expect(shown(page)).toHaveText(alpha);
  await expect(reveal(page)).toHaveText('隐藏完整密钥');
  await expect(reveal(page)).toBeFocused();
  await reveal(page).press('Enter');
  await expect(shown(page)).toHaveText(masked);
  await expect(reveal(page)).toHaveText('查看完整密钥（输密码核验）');
  expect(r.requests).toEqual([{method:'POST',body:{username:'sample',password:'fixture-not-a-password'}}]);
  clean(r);
});
test('empty password, HTTP failure and non-string acknowledgement cannot disclose a key',async({page})=>{
  const r=await open(page,n=>n===1?{status:503,json:{ok:true,key:alpha}}:{json:{ok:true,key:{text:beta}}});
  await reveal(page).press('Enter');
  const action=modal(page).getByRole('button',{name:'核验'});
  await action.click();
  await expect(modal(page).getByRole('status')).toHaveText('请输入账号密码。');
  expect(r.requests).toHaveLength(0);
  for(let attempt=1;attempt<=2;attempt++){
    await modal(page).getByLabel('请输入账号密码核验').fill('fixture-not-a-password');
    await action.click();
    await expect(modal(page).getByRole('status')).toHaveText('暂时无法确认密钥核验结果，请稍后重试。');
    await expect(modal(page).getByLabel('请输入账号密码核验')).toHaveValue('');
    await expect(shown(page)).toHaveText(masked);
    expect(r.requests).toHaveLength(attempt);
  }
  await expect(page.locator('#toasts').getByText(/已显示完整密钥/)).toHaveCount(0);
  clean(r);
});
test('manual conceal cancels the old expiry; second display expires only on its own deadline',async({page})=>{
  const r=await open(page,n=>({json:{ok:true,key:n===1?alpha:beta}}));
  await page.clock.install();
  await verify(page);
  await expect(shown(page)).toHaveText(alpha);
  await page.clock.runFor(45000);
  await reveal(page).click();
  await expect(shown(page)).toHaveText(masked);
  await verify(page);
  await expect(shown(page)).toHaveText(beta);
  await page.clock.runFor(16000);
  await expect(shown(page)).toHaveText(beta);
  await page.clock.runFor(45000);
  await expect(shown(page)).toHaveText(masked);
  clean(r);
});
test('hidden page immediately remasks and does not restore after becoming visible',async({page})=>{
  const r=await open(page);
  await verify(page);
  await expect(shown(page)).toHaveText(alpha);
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(shown(page)).toHaveText(masked);
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:false});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(shown(page)).toHaveText(masked);
  expect(r.requests).toHaveLength(1);
  clean(r);
});
test('a holdover response across route roundtrip cannot disclose or announce its old result',async({page})=>{
  let give;
  const promise=new Promise(resolve=>{give=resolve;});
  const r=await open(page,()=>promise);
  try{
    await verify(page);
    await expect.poll(()=>r.requests.length).toBe(1);
    await page.evaluate(()=>{location.hash='#home';});
    await expect(page.locator('#homeSec')).toBeVisible();
    await page.evaluate(()=>{location.hash='#profile';});
    await expect(shown(page)).toHaveText(masked);
    const response=page.waitForResponse(u=>u.url().endsWith('/license/api/status/reveal'));
    give({json:{ok:true,key:alpha}});
    await (await response).finished();
    await expect(modal(page)).toHaveCount(0);
    await expect(shown(page)).toHaveText(masked);
    await expect(page.locator('#toasts').getByText(/已显示完整密钥/)).toHaveCount(0);
    clean(r);
  } finally {give({json:{ok:true,key:alpha}});}
});
test('unrelated transfer lookup cannot delay the keyboard-accessible reveal action',async({page})=>{
  let release;
  const transferHold=new Promise(done=>{release=done;});
  try{
    const r=await open(page,undefined,transferHold);
    await expect(page.locator('#pf-transfers .skel')).toBeVisible();
    await verify(page);
    await expect(shown(page)).toHaveText(alpha);
    expect(r.requests).toHaveLength(1);
    clean(r);
  } finally {release();}
});
test.describe('narrow account page',()=>{
  test.use({viewport:{width:360,height:640},hasTouch:true,isMobile:true});
  test('a long disclosed value does not stretch the viewport and can be hidden',async({page})=>{
    const r=await open(page,()=>({json:{ok:true,key:alpha.repeat(5)}}));
    await verify(page);
    await expect(shown(page)).toHaveText(alpha.repeat(5));
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await reveal(page).tap();
    await expect(shown(page)).toHaveText(masked);
    clean(r);
  });
});
