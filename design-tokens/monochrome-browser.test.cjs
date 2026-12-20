'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const roots={'https://mono-web.invalid':'server/webapp','https://mono-win.invalid':'windows','https://mono-site.invalid':'website/official'};
const type={'.html':'text/html','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
async function fixture(page){
 await page.route('**/*',async r=>{
  const u=new URL(r.request().url()),sub=roots[u.origin];
  if(!sub||r.request().method()!=='GET')return r.abort();
  if(u.pathname==='/license/api/me')return r.fulfill({status:503,json:{ok:false}});
  const base=path.join(root,sub),f=path.resolve(base,'.'+u.pathname+(u.pathname.endsWith('/')?'index.html':''));
  if(!f.startsWith(base+path.sep))return r.abort();
  try{return await r.fulfill({body:await fs.readFile(f),contentType:type[path.extname(f)]});}
  catch{return r.fulfill({status:404,body:''});}
 });
}
const rgb=s=>s.match(/\d+(?:\.\d+)?/g)?.slice(0,3).map(Number);
const neutral=s=>{const [r,g,b]=rgb(s)||[];return Number.isFinite(r)&&r===g&&g===b;};
test('rendered ordinary screens use neutral controls; Pro website uses black with gold only in its heading',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN,args:['--no-sandbox']}); t.after(()=>b.close());
 for(const colorScheme of ['light','dark'])await t.test(colorScheme,async()=>{
  const p=await b.newPage({colorScheme,viewport:{width:390,height:820},reducedMotion:'reduce'});
  try{
   await fixture(p);
   await p.goto('https://mono-web.invalid/');
   const retry=p.getByRole('button',{name:'重新检查登录',exact:true});
   await retry.waitFor({timeout:5000});
   const state=await retry.evaluate(e=>{e.focus();const c=getComputedStyle(e);return {bg:c.backgroundColor,ink:c.color,ring:c.outlineColor};});
   for(const c of Object.values(state))assert.ok(neutral(c),c);
   const help=p.getByRole('link',{name:'查看账号恢复说明'});
   assert.ok(neutral(await help.evaluate(e=>getComputedStyle(e).color)));
   await p.evaluate(async mode=>{
    const {applyTheme}=await import('/theme-picker.mjs');
    applyTheme(document,{id:'historical',name:'old',mode,tier:'normal',colors:mode==='dark'?{bg:'#111743',surface:'#161e48',accent:'#2470e0',text:'#f9f6ff'}:{bg:'#eef1ff',surface:'#f2f9ff',accent:'#2470e0',text:'#060622'}});
   },colorScheme);
   for(const name of ['bg','surface','accent','text'])assert.match(await p.locator('html').evaluate((el,key)=>el.style.getPropertyValue('--qf-theme-'+key),name),/^#([a-f0-9]{2})\1\1$/);
   await p.goto('https://mono-win.invalid/product-desktop.html');
   const refresh=p.locator('#refresh');
   assert.equal(await refresh.isVisible(),true);
   assert.ok(neutral(await refresh.evaluate(e=>getComputedStyle(e).backgroundColor)));
   await p.locator('#official-feedback summary').press('Enter');
   const field=p.getByRole('textbox',{name:'官方反馈说明地址'});
   await field.focus();
   assert.ok(neutral(await field.evaluate(e=>getComputedStyle(e).outlineColor)));
   await p.goto('https://mono-site.invalid/pricing/#pricing-pro');
   const banner=p.locator('#pricing-pro > .section-head');
   assert.equal(await banner.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(21, 21, 21)');
   assert.equal(await banner.locator('.eyebrow').evaluate(e=>getComputedStyle(e).color),'rgb(201, 164, 92)');
   if(process.env.MONO_EVIDENCE)await banner.screenshot({path:path.join(process.env.MONO_EVIDENCE,'官网-Pro-'+colorScheme+'.png')});
   for(const [url,slots] of [['/',['H-01','H-03']],['/features/',['F-01','F-03']],['/3.0/',['T-01']]]){
    await p.goto('https://mono-site.invalid'+url);
    for(const slot of slots){
     const figure=p.locator('[data-slot="'+slot+'"]');
     assert.equal(await figure.locator('img').count(),0);
     assert.match(await figure.innerText(),/新版画面待验收/);
    }
   }
  }finally{await p.close();}
 });
});
