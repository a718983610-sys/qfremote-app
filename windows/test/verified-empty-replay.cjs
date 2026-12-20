const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
(async()=>{
 const w=path.resolve(process.argv[2]), shots=process.argv[3];
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
 try{
   for (const width of [640,960]) {
     const ctx=await browser.newContext({viewport:{width,height:720},reducedMotion:'reduce'});
     await ctx.route('**/*',r=>{
       const u=new URL(r.request().url());
       if(u.origin!=='http://renderer.invalid'||r.request().method()!=='GET')return r.abort();
       const f=path.resolve(w,u.pathname.slice(1));
       if(!f.startsWith(w+'/')||!fs.existsSync(f)||!fs.statSync(f).isFile())return r.fulfill({status:404});
       return r.fulfill({path:f,contentType:{'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'}[path.extname(f)]});
     });
     await ctx.addInitScript(()=>{
       const count={lists:0,opens:0};window.fixtureCounters=count;
       const directory={state:'directory',more:false,devices:[{name:'离线合成电脑',id:'demo-001',slot:'fixture',platform:'Windows',available:true,online:true,busy:false}]};
       window.qfrProduct={
         list:async()=>{count.lists++;return [null,{state:'directory',more:false,devices:[]},{state:'unavailable'},directory][count.lists];},
         view:async()=>{count.opens++;return {state:'unavailable'};},
         stop:async()=>({state:'stopped'}),onReset:()=>{},
       };
     });
     const page=await ctx.newPage();
     await page.goto('http://renderer.invalid/product-desktop.html');
     await page.getByText('暂无可查看的设备',{exact:true}).waitFor();
     assert.match(await page.locator('#detail').innerText(),/同一账号.*重新核对设备/);
     assert.equal(await page.locator('#refresh').getAttribute('aria-describedby'),'detail');
     assert.equal(await page.locator('#devices li').count(),0);
     assert.equal(await page.locator('canvas').isVisible(),false);
     const recheck=page.getByRole('button',{name:'重新核对设备',exact:true});
     assert.ok(await recheck.isEnabled());
     if(shots)await page.screenshot({path:path.join(shots,'windows-empty-'+width+'.png')});
     await recheck.press('Enter');
     await page.getByText('暂时无法核验账号与设备',{exact:true}).waitFor();
     assert.doesNotMatch(await page.locator('#detail').innerText(),/同一账号/);
     assert.equal(await page.locator('#refresh').getAttribute('aria-describedby'),null);
     assert.equal(await page.locator('#devices li').count(),0);
     await page.getByRole('button',{name:'刷新设备',exact:true}).press('Enter');
     await page.getByText('离线合成电脑',{exact:true}).waitFor();
     assert.doesNotMatch(await page.locator('#detail').innerText(),/同一账号/);
     assert.deepEqual(await page.evaluate(()=>window.fixtureCounters),{lists:3,opens:0});
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
     console.log(`PASS ${width}: guidance only for verified empty, keyboard manual refresh, safe failure and recovery, no view opened`);
     await ctx.close();
   }
 }finally{await browser.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
