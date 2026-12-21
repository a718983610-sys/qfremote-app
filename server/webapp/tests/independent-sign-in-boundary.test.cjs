'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://independent-sign-in.invalid';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.json':'application/json'};

test('ordinary signed-out visitor in the independent package cannot land on the old credential form',async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
 t.after(()=>browser.close());
 for (const [width,status,hash] of [[390,401,'devices'],[1280,503,'register']])await t.test(width+' / '+status,async()=>{
  const page=await browser.newPage({viewport:{width,height:780}});
  const methods=[],faults=[];
  page.on('pageerror',e=>faults.push(e.message));
  await page.route('**/*',async route=>{
   const request=route.request(),u=new URL(request.url());
   if(u.origin!==origin||request.method()!=='GET'){methods.push(request.method()+':'+u.pathname);return route.abort();}
   if(u.pathname==='/license/api/me')return route.fulfill({status,json:{ok:false,code:status===401?'SIGN_IN_REQUIRED':'WEB_LOGIN_UNAVAILABLE'}});
   if(u.pathname==='/'){
    let html=await fs.readFile(path.join(root,'index.html'),'utf8');
    if(process.env.QFR_WEB_ROOT)assert.ok(html.includes('data-qfr-login-authority="external-unwired"'),'staged candidate must emit the marker');
    else if(!html.includes('data-qfr-login-authority='))html=html.replace('data-qfr-readonly-view="view-v1"','data-qfr-readonly-view="view-v1" data-qfr-login-authority="external-unwired"');
    return route.fulfill({body:html,contentType:mime['.html']});
   }
   const file=path.resolve(root,'.'+u.pathname);
   if(!file.startsWith(root+path.sep))return route.abort();
   try{return route.fulfill({body:await fs.readFile(file),contentType:mime[path.extname(file)]});}
   catch{return route.fulfill({status:404,body:''});}
  });
  try{
   await page.goto(origin+'/?from=fixture#'+hash);
   await page.getByRole('heading',{name:'暂时无法登录'}).waitFor({timeout:2500});
   assert.match(await page.locator('#authRoot [role=status]').first().textContent(),/独立候选未接入登录服务/);
   assert.equal(await page.locator('#loginForm,#regForm,input[type=password]').count(),0);
   assert.ok(await page.locator('#shellRoot').isHidden());
   const guide=page.getByRole('link',{name:'查看登录服务排查说明',exact:true});
   assert.equal(await guide.getAttribute('href'),'https://qfremote.top/help/#login-service-unavailable');
   await page.getByRole('button',{name:'重新检查登录'}).press('Enter');
   await page.getByRole('heading',{name:'暂时无法登录'}).waitFor({timeout:2500});
   assert.equal(new URL(page.url()).search,'?from=fixture');
   assert.equal(await page.locator('#loginForm,#regForm,input[type=password]').count(),0);
   assert.deepEqual(methods,[]);assert.deepEqual(faults,[]);
  }finally{await page.close();}
 });
});
