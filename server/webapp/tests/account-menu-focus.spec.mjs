import {test,expect} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const web=fileURLToPath(new URL('../',import.meta.url));
const origin='https://fixture.invalid';
async function open(page){
  const errors=[], writes=[];
  page.on('pageerror',error=>errors.push(String(error)));
  await page.addInitScript(()=>localStorage.setItem('qf-console-cache',JSON.stringify({user:'sample',displayName:'本地夹具'})));
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url()),p=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(request.method()!=='GET'){writes.push(p);return route.fulfill({status:405,json:{ok:false}});}
    if(p==='/'||/\.(mjs|js|css|png|html|json|ico|svg)$/.test(p)){
      const file=path.resolve(web,p==='/'?'index.html':p.slice(1));
      if(!file.startsWith(web)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if(p==='/license/api/me')return route.fulfill({json:{ok:true,username:'sample',hasKey:true,webEnabled:true,webBy:'paid',decision:{allow:true,code:'OK'}}});
    if(p==='/home/api/stats')return route.fulfill({json:{ok:true,user:'sample',displayName:'本地夹具',devices:[],isAdmin:false}});
    return route.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/#home');
  await expect(page.locator('#homeSec')).toBeVisible();
  return {errors,writes};
}
const clean=r=>{expect(r.errors).toEqual([]);expect(r.writes).toEqual([]);};
const chip=page=>page.locator('#acctChip');
const menu=page=>page.locator('#acctMenu');
const items=page=>menu(page).getByRole('menuitem');
async function activeID(page){
  return page.evaluate(()=>document.activeElement.id || document.activeElement.outerHTML.slice(0,90));
}
for(const key of ['Tab','Shift+Tab']){
  test(key+' leaves from the trigger and does not step through popup items',async({page})=>{
    const r=await open(page);
    await chip(page).focus();
    await page.keyboard.press(key);
    const outside=await activeID(page);
    await chip(page).focus();
    await page.keyboard.press('ArrowDown');
    await expect(items(page).first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(items(page).nth(1)).toBeFocused();
    await page.keyboard.press(key);
    await expect(menu(page)).toBeHidden();
    await expect(chip(page)).toHaveAttribute('aria-expanded','false');
    expect(await activeID(page)).toBe(outside);
    await expect(page).toHaveURL(/#home$/);
    clean(r);
  });
}
test('arrow, Home, End, Escape and Enter continue to work without extra Tab stops',async({page})=>{
  const r=await open(page);
  await chip(page).press('ArrowUp');
  await expect(items(page).last()).toBeFocused();
  expect(await items(page).evaluateAll(els=>els.every(el=>el.tabIndex===-1))).toBe(true);
  await page.keyboard.press('Home');
  await expect(items(page).first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(items(page).last()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(chip(page)).toBeFocused();
  await expect(menu(page)).toBeHidden();
  await chip(page).press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(menu(page).locator('[data-nav=profile]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#profile$/);
  await expect(menu(page)).toBeHidden();
  clean(r);
});
test('activating the official link closes the menu without taking over native link behaviour',async({page})=>{
  const r=await open(page);
  await chip(page).click();
  const link=menu(page).getByRole('menuitem',{name:'官方网站'});
  await expect(link).toHaveAttribute('href','https://qfremote.top/');
  await expect(link).toHaveAttribute('target','_blank');
  await link.evaluate(el=>el.addEventListener('click',e=>{
    // Observe the real activation but suppress outbound navigation in this fixture.
    document.documentElement.dataset.linkBefore=String(e.defaultPrevented);
    e.preventDefault();
  },{once:true}));
  await link.click();
  await expect(menu(page)).toBeHidden();
  await expect(chip(page)).toHaveAttribute('aria-expanded','false');
  await expect(chip(page)).toBeFocused();
  await expect(page.locator('html')).toHaveAttribute('data-link-before','false');
  clean(r);
});
test.describe('narrow account menu',()=>{
  test.use({viewport:{width:360,height:640},hasTouch:true,isMobile:true});
  test('tap opens and closes once; keyboard exit follows the existing toolbar order',async({page})=>{
    const r=await open(page);
    await chip(page).focus();
    await page.keyboard.press('Shift+Tab');
    const outside=await activeID(page);
    await chip(page).tap();
    await expect(menu(page)).toBeVisible();
    await expect(items(page).first()).toBeFocused();
    await chip(page).tap();
    await expect(menu(page)).toBeHidden();
    await chip(page).tap();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+Tab');
    await expect(menu(page)).toBeHidden();
    expect(await activeID(page)).toBe(outside);
    clean(r);
  });
});
