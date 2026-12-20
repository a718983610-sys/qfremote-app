'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_SITE_ROOT||path.join(__dirname,'..'));
const origin='https://qfr-download-directory.invalid';
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'application/javascript','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon'};

test('each public download card returns keyboard users to its own platform shortcut',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [width,scripts] of [[320,true],[1280,true],[320,false]])await t.test(width+'px JS='+scripts,async()=>{
    const p=await browser.newPage({viewport:{width,height:680},
      javaScriptEnabled:scripts,reducedMotion:'reduce',colorScheme:width===320?'dark':'light'});
    t.after(()=>p.close());
    const unexpected=[];
    await p.route('**/*',async r=>{
      const req=r.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET'){unexpected.push(req.method()+' '+u.origin);return r.abort();}
      const f=path.resolve(root,'.'+u.pathname+(u.pathname.endsWith('/')?'index.html':''));
      if(!f.startsWith(root+path.sep)||!types[path.extname(f)])return r.abort();
      try{return await r.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return r.fulfill({status:404});}
    });
    await p.goto(origin+'/download/');
    const nav=p.getByRole('navigation',{name:'按平台查看下载与使用状态',exact:true});
    const entries=[
      ['#windows','Windows · 正式版 2.4.4'],
      ['#android','Android · 正式版 2.4.4'],
      ['#apple','iPhone / iPad · 暂无下载'],
      ['#web-access','网页 · 现有控制台'],
    ];
    const shortcut=i=>nav.getByRole('link',{name:entries[i][1],exact:true});
    await shortcut(0).focus();
    for(const [i,[hash]] of entries.entries()){
      const entry=shortcut(i);
      assert.ok(await entry.evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Enter');
      await p.waitForURL(u=>u.hash===hash);
      const card=p.locator(hash);
      await p.waitForFunction(id=>document.activeElement.id===id,hash.slice(1));
      const back=card.getByRole('link',{name:'返回下载平台目录',exact:true});
      assert.equal(await back.count(),1,'missing platform return from '+hash);
      assert.ok((await back.boundingBox()).height>=44);
      assert.match(await back.getAttribute('href'),/^#download-platform-/);
      await back.press('Enter');
      await p.waitForURL(u=>u.hash!==hash);
      assert.equal(await entry.evaluate(el=>el===document.activeElement),true,'must return to the same platform shortcut');
      const entryId=await entry.getAttribute('id');
      assert.equal(new URL(p.url()).hash,'#'+entryId);
      await p.waitForFunction(id=>{
        const r=document.getElementById(id).getBoundingClientRect();
        const header=document.querySelector('.site-head').getBoundingClientRect();
        return r.top>=Math.max(0,header.bottom)+2&&r.bottom<=innerHeight;
      },entryId,{timeout:1500});
      if(i===2&&scripts&&width===320&&process.env.QFR_DOWNLOAD_RETURN_SHOT)
        await p.screenshot({path:process.env.QFR_DOWNLOAD_RETURN_SHOT});
      await p.keyboard.press('Tab');
    }
    assert.ok(await nav.getByRole('link',{name:'安装与校验',exact:true}).evaluate(el=>el===document.activeElement));
    assert.equal(await p.locator('#apple a[href$=".ipa"]').count(),0);
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
    assert.deepEqual(unexpected,[]);
  });
});
