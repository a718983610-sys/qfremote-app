import {test,expect} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const web=fileURLToPath(new URL('../',import.meta.url));
const origin='https://fixture.invalid';
const search=page=>page.getByRole('combobox',{name:'搜索功能'});
const list=page=>page.locator('#topSearchList');
const files=(page)=>list(page).locator('[data-route="files"]');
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
  await expect(search(page)).toBeVisible();
  await expect(page.locator('#homeSec')).toBeVisible();
  return {errors,writes};
}
const clean=r=>{expect(r.errors).toEqual([]);expect(r.writes).toEqual([]);};
test('pressing and then dragging off a suggestion does not navigate; completed click does',async({page})=>{
  const r=await open(page);
  await search(page).fill('我的文件');
  await expect(files(page)).toBeVisible();
  const box=await files(page).boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.down();
  await expect(page).toHaveURL(/#home$/);
  await expect(search(page)).toBeFocused();
  await page.mouse.move(7,7);
  await page.mouse.up();
  await expect(page).toHaveURL(/#home$/);
  await files(page).click();
  await expect(page).toHaveURL(/#files$/);
  await expect(search(page)).toHaveValue('');
  clean(r);
});
test('option buttons do not create extra tab stops in the combobox',async({page})=>{
  const r=await open(page);
  await search(page).fill('我的文件');
  await expect(files(page)).toHaveAttribute('tabindex','-1');
  await search(page).press('Tab');
  await expect(search(page)).not.toBeFocused();
  await expect(search(page)).toHaveAttribute('aria-expanded','false');
  await expect(page.locator('#topSearchList :focus')).toHaveCount(0);
  await expect(page).toHaveURL(/#home$/);
  clean(r);
});
test('refocusing before the old blur window ends cannot lose the reopened suggestion',async({page})=>{
  const r=await open(page);
  await search(page).fill('我的文件');
  await page.evaluate(()=>{
    document.querySelector('#acctChip').focus();
    document.querySelector('#topSearchIn').focus();
  });
  // Wait beyond the previous 120 ms delayed close, even under a busy renderer.
  await page.evaluate(()=>new Promise(done=>setTimeout(done,220)));
  await expect(search(page)).toHaveAttribute('aria-expanded','true');
  await expect(files(page)).toBeVisible();
  clean(r);
});
test('IME candidate confirmation and cancellation are not treated as route actions',async({page})=>{
  const r=await open(page);
  const input=search(page);
  await input.fill('我的文件');
  await input.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true})));
  await expect(page).toHaveURL(/#home$/);
  await input.dispatchEvent('compositionstart',{data:'wen'});
  await input.dispatchEvent('keydown',{key:'Escape',isComposing:true});
  await input.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})));
  await expect(page).toHaveURL(/#home$/);
  await expect(input).toHaveAttribute('aria-expanded','false');
  await input.dispatchEvent('compositionend',{data:'文件'});
  await expect(files(page)).toBeVisible();
  await input.press('Enter');
  await expect(page).toHaveURL(/#files$/);
  clean(r);
});
test('keyboard arrow can start from the last result and Escape closes without changing route',async({page})=>{
  const r=await open(page);
  await search(page).fill('我的');
  const results=list(page).getByRole('option');
  await expect.poll(()=>results.count()).toBeGreaterThan(1);
  const lastId=await results.last().getAttribute('id');
  await search(page).press('ArrowUp');
  await expect(search(page)).toHaveAttribute('aria-activedescendant',lastId);
  await expect(results.last()).toHaveAttribute('aria-selected','true');
  await search(page).press('Escape');
  await expect(search(page)).not.toHaveAttribute('aria-activedescendant',/./);
  await expect(search(page)).toBeFocused();
  await expect(page).toHaveURL(/#home$/);
  clean(r);
});
test('late input or composition events after focus leaves cannot reopen the menu',async({page})=>{
  const r=await open(page);
  await search(page).fill('我的文件');
  await expect(files(page)).toBeVisible();
  await page.locator('#acctChip').focus();
  await search(page).dispatchEvent('compositionend',{data:'文件'});
  await search(page).dispatchEvent('input');
  await expect(search(page)).toHaveAttribute('aria-expanded','false');
  await expect(page.locator('#acctChip')).toBeFocused();
  clean(r);
});
test('ordinary account never receives the admin suggestion',async({page})=>{
  const r=await open(page);
  await search(page).fill('站长管理');
  await expect(list(page)).toContainText('未找到相关功能');
  await expect(list(page).locator('[data-route=admin]')).toHaveCount(0);
  await search(page).press('Enter');
  await expect(page).toHaveURL(/#home$/);
  clean(r);
});
test.describe('narrow touch search',()=>{
  test.use({hasTouch:true,isMobile:true,viewport:{width:390,height:690}});
  test('tap activates the intended option and never on touch start',async({page})=>{
    const r=await open(page);
    await search(page).fill('我的文件');
    await expect(files(page)).toBeVisible();
    const box=await files(page).boundingBox();
    const session=await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+25,y:box.y+15}]});
    await expect(page).toHaveURL(/#home$/);
    await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await expect(page).toHaveURL(/#files$/);
    clean(r);
  });
});
