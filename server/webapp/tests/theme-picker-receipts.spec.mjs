import {test,expect} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const web=fileURLToPath(new URL('../',import.meta.url));
const origin='https://fixture.invalid';
const ordinary={id:'classic',name:'经典黑白',mode:'light',tier:'normal',iconStyle:'line',colors:{bg:'#ffffff',surface:'#f7f7f8',accent:'#111113'}};
const night={id:'mono-dark',name:'经典深色',mode:'dark',tier:'normal',iconStyle:'line',colors:{bg:'#0a0a0a',surface:'#191919',accent:'#eaeaea'}};
const license={ok:true,username:'sample',hasKey:true,webEnabled:true,webBy:'paid',decision:{allow:true,code:'OK'}};
const catalog=(selected=ordinary)=>({ok:true,selected:selected.id,theme:selected,themes:[ordinary,night],proActive:false});
const gated=()=>{let release;const promise=new Promise(resolve=>release=resolve);return {promise,release};};
const msg=p=>p.locator('#qfThemeMsg');
const on=(p,id)=>p.locator('[data-theme-id='+id+']');
const route=(p,id)=>p.evaluate(v=>location.hash='#'+v,id);
async function fixture(p,{list=()=>catalog(),save=()=>catalog(night),user=()=>license}={}){
  const gets=[],posts=[];
  await p.route('**/*',async r=>{
    const u=new URL(r.request().url());
    if(u.origin!==origin)return r.abort();
    const name=u.pathname;
    if(name==='/theme/api/list'){
      gets.push(name);
      const result=await list(gets.length);
      return result===null?r.abort():r.fulfill({json:result}).catch(()=>{});
    }
    if(name==='/theme/api/select'){posts.push(r.request().postDataJSON());return r.fulfill({json:await save(posts.length)}).catch(()=>{});}
    if(name==='/license/api/me')return r.fulfill({json:user()});
    if(name==='/home/api/stats')return r.fulfill({json:{ok:true,isAdmin:false,devices:[],displayName:'Sample'}});
    if(name==='/'||/\.(js|mjs|css|png|html|json|ico|svg)$/.test(name)){
      const f=path.resolve(web,name==='/'?'index.html':name.slice(1));
      if(!f.startsWith(web)||!fs.existsSync(f)||!fs.statSync(f).isFile())return r.fulfill({status:404});
      return r.fulfill({path:f});
    }
    return r.fulfill({status:404,json:{ok:false}});
  });
  await p.goto(origin+'/#profile');
  await expect(p.locator('#pf-theme-toggle')).toBeVisible();
  return {gets,posts};
}

test('profile shows a pending catalog then an honest timeout and a manual GET retry',async({page})=>{
  const first=gated();
  await page.clock.install();
  const s=await fixture(page,{list:n=>n===1?first.promise:catalog()});
  try{
    await expect(msg(page)).toContainText('正在读取主题');
    await page.clock.runFor(12550);
    await expect(msg(page)).toContainText('读取主题超时');
    expect(s.gets).toHaveLength(1);
    await page.getByRole('button',{name:'重新加载主题'}).click();
    await expect(on(page,'classic')).toHaveAttribute('aria-pressed','true');
    await expect(on(page,'classic')).toBeFocused();
    expect(s.gets).toHaveLength(2);
    expect(s.posts).toHaveLength(0);
  }finally{first.release(catalog(night));}
  await expect(page.locator('html')).toHaveAttribute('data-qf-theme','classic');
});

test('transport failure uses an actionable message, never a browser exception',async({page})=>{
  const s=await fixture(page,{list:n=>n===1?null:catalog()});
  await expect(msg(page)).toHaveText('主题服务暂不可用，请稍后重试。');
  await expect(page.locator('[data-theme-id]')).toHaveCount(0);
  await page.getByRole('button',{name:'重新加载主题'}).click();
  await expect(on(page,'classic')).toHaveAttribute('aria-pressed','true');
  expect(s.gets).toHaveLength(2);
  expect(s.posts).toHaveLength(0);
});

test('keyboard save retains focus and leaves the old theme until receipt; the slow state is not a retry',async({page})=>{
  const req=gated();
  await page.clock.install();
  const s=await fixture(page,{save:()=>req.promise});
  try{
    await on(page,'mono-dark').focus();
    await on(page,'mono-dark').press('Enter');
    await expect(msg(page)).toContainText('正在保存');
    await expect(on(page,'mono-dark')).toBeFocused();
    await expect(on(page,'classic')).toHaveAttribute('aria-pressed','true');
    await page.clock.runFor(12550);
    await expect(msg(page)).toContainText('尚未确认');
    await on(page,'mono-dark').press('Enter');
    expect(s.posts).toEqual([{themeId:'mono-dark'}]);
    await expect(page.locator('html')).toHaveAttribute('data-qf-theme','classic');
  }finally{req.release(catalog(night));}
  await expect(on(page,'mono-dark')).toHaveAttribute('aria-pressed','true');
  await expect(msg(page)).toContainText('已应用');
  await expect(on(page,'mono-dark')).toBeFocused();
});

test('reopening the profile keeps one pending write, and the current card receives the true result',async({page})=>{
  const req=gated();
  const s=await fixture(page,{save:()=>req.promise});
  try{
    await on(page,'mono-dark').click();
    await expect(msg(page)).toContainText('正在保存');
    await route(page,'home');
    await expect(page.locator('#qfThemeCard')).toHaveCount(0);
    await route(page,'profile');
    await expect(msg(page)).toContainText('正在保存');
    await on(page,'classic').press('Enter');
    expect(s.posts).toHaveLength(1);
  }finally{req.release(catalog(night));}
  await expect(on(page,'mono-dark')).toHaveAttribute('aria-pressed','true');
  await expect(msg(page)).toContainText('已应用');
});

test('negative persistence receipt leaves the selected theme unchanged and restores usable controls',async({page})=>{
  const req=gated();
  const s=await fixture(page,{save:()=>req.promise});
  try{
    await on(page,'mono-dark').click();
    await expect(on(page,'mono-dark')).toBeFocused();
  }finally{req.release({ok:false,msg:'主题保存未确认，请稍后再试。'});}
  await expect(msg(page)).toContainText('未确认');
  await expect(on(page,'classic')).toHaveAttribute('aria-pressed','true');
  await expect(on(page,'mono-dark')).toBeEnabled();
  expect(s.posts).toHaveLength(1);
});
