'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..')), origin='https://quota-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};
test('ordinary account separates verified usage from the device list and opens the list from profile',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [name,slots,expected] of [
    ['missing',undefined,'设备名额尚未核对'],
    ['invalid',{pc:1,mobile:1,pcMax:'unknown',mobileMax:null},'设备名额尚未核对'],
    ['partial',{pc:1,mobile:1,pcMax:2},'设备名额尚未核对'],
    ['standard',{pc:1,mobile:2,pcMax:2,mobileMax:2},'电脑 1 / 2 · 移动设备 2 / 2'],
    ['pro',{pc:3,mobile:4,pcMax:null,mobileMax:null},'电脑 3 / 不限 · 移动设备 4 / 不限'],
  ]) await t.test(name,async()=>{
    const p=await browser.newPage({viewport:{width:390,height:790}});
    p.setDefaultTimeout(4000);
    const events=[];
    let currentSlots=slots;
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin)return route.abort();
      if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'},slots:currentSlots}});
      if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,user:'fixture',displayName:'普通用户',isAdmin:false,devices:[]}});
      if(u.pathname==='/license/api/transfers')return route.fulfill({json:{ok:true,incoming:[]}});
      if(u.pathname==='/license/api/qfcore/directory'){
        events.push('directory');
        return route.fulfill({headers:{'cache-control':'no-store'},json:{ok:true,schema:'qfr.product-session.v1',nextAfter:null,devices:[
          {id:'FIXTURE-1',name:'演示电脑',platform:'Windows',online:true,busy:false}]}});
      }
      if(u.pathname.startsWith('/license/api/qfcore/')){events.push(u.pathname);return route.abort();}
      if(req.method()!=='GET')return route.abort();
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await p.goto(origin+'/index.html#profile');
      await p.locator('[data-slot-text]').waitFor();
      assert.equal(await p.locator('[data-slot-text]').innerText(),expected);
      assert.equal(await p.locator('[data-slot-seat]').innerText(),name==='standard'?'3 / 4':name==='pro'?'7 / 不限':'—');
      if(name==='standard'){
        currentSlots=undefined;
        await p.evaluate(()=>checkSession(true,{force:true}));
        await p.getByText('设备名额尚未核对',{exact:true}).waitFor();
        assert.equal(await p.locator('[data-slot-seat]').innerText(),'—');
      }
      const entry=p.locator('#profile-devices-entry');
      assert.equal(await entry.getByRole('link',{name:'打开我的设备'}).isVisible(),true);
      assert.match(await entry.innerText(),/名额不是设备列表数量|清单数量与名额是两回事/);
      await entry.getByRole('link',{name:'打开我的设备'}).press('Enter');
      await p.waitForURL(/#devices$/);
      await p.getByRole('list',{name:'已核对的设备'}).waitFor();
      assert.match(await p.locator('#qfDirectoryPageCount').innerText(),/本页已核对 1 台.*不是账号设备总数，也不代表套餐名额/);
      assert.deepEqual(events,['directory']);
    }finally{await p.close();}
  });
});
