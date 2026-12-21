'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_SITE_ROOT||path.join(__dirname,'..'));
const origin='https://qfr-preview-compare.invalid';
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'application/javascript','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon'};

test('a public visitor can compare the current option and 3.0 status for the same platform',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [width,scripts] of [[320,true],[1280,true],[320,false]])await t.test(width+'px JS='+scripts,async()=>{
    const p=await browser.newPage({viewport:{width,height:690},javaScriptEnabled:scripts,reducedMotion:'reduce',
      colorScheme:width===320?'dark':'light'});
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
    await p.goto(origin+'/3.0/');
    assert.match(await p.title(),/QFRemote 3\.0.*预览.*未发布/);
    const robots=await p.locator('meta[name="robots"]').getAttribute('content');
    assert.deepEqual(robots.split(',').map(flag=>flag.trim()).sort(),['nofollow','noindex']);
    const upgrade=p.getByRole('link',{name:'查看核心升级',exact:true});
    await upgrade.press('Enter');
    await p.waitForURL('**/3.0/#topic-features');
    const features=p.getByRole('region',{name:'把改进落到每一次操作。'});
    assert.equal(await features.count(),1,'core upgrades destination needs a named landmark');
    assert.ok(await features.evaluate(el=>document.activeElement===el));
    await p.goto(origin+'/3.0/#topic-platforms');
    const platforms=p.getByRole('region',{name:'四端研发预览'});
    assert.equal(await platforms.count(),1,'four-platform destination needs a named landmark');
    assert.ok(await platforms.evaluate(el=>document.activeElement===el));
    await p.goto(origin+'/download/');
    const previewNames=['查看 Windows 3.0 预览（未发布）','查看 Android 3.0 预览（未发布）',
      '查看 iPhone 与 iPad 3.0 预览（未发布）','查看网页版 3.0 预览（未发布）'];
    await p.goto(origin+'/3.0/#preview-release-windows');
    for(const platform of ['windows','android']){
      const notice=p.locator('#preview-release-'+platform+' [data-current-release-boundary]');
      assert.equal(await notice.count(),1,'current download must not read like a preview installer');
      assert.match(await notice.innerText(),/2\.4\.4.*现有正式版.*不是.*3\.0.*安装包/);
    }
    await p.goto(origin+'/download/');
    for(const name of previewNames){
      assert.equal(await p.getByRole('link',{name,exact:true}).count(),1,name);
    }
    for(const [index,[current,platform]] of [['windows','windows'],['android','android'],['apple','apple'],['web-access','web']].entries()){
      await p.goto(origin+'/download/#'+current);
      const card=p.locator('#'+current);
      const preview=card.getByRole('link',{name:previewNames[index],exact:true});
      assert.equal(await preview.count(),1,current+' is missing a clearly labeled preview route');
      assert.ok((await preview.boundingBox()).height>=44);
      const id='preview-release-'+platform;
      assert.equal(await preview.getAttribute('href'),'/3.0/#'+id);
      await preview.press('Enter');
      await p.waitForURL('**/3.0/#'+id);
      await p.waitForFunction(id=>document.activeElement.id===id,id);
      const entry=p.locator('#'+id);
      assert.match(await entry.innerText(),/尚未开放|未开放/);
      assert.equal(await entry.locator('a[href$=".exe"],a[href$=".apk"],a[href$=".ipa"],a[href="https://app.qfremote.top"]').count(),0);
      await p.keyboard.press('Tab');
      const back=entry.locator('a[href="/download/#'+current+'"]');
      assert.equal(await back.evaluate(el=>el===document.activeElement),true);
      if(platform==='apple'&&width===320&&scripts&&process.env.QFR_PREVIEW_FOCUS_SHOT)
        await p.screenshot({path:process.env.QFR_PREVIEW_FOCUS_SHOT});
      await p.keyboard.press('Enter');
      await p.waitForURL('**/download/#'+current);
      await p.waitForFunction(id=>document.activeElement.id===id,current);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
    }
    assert.deepEqual(unexpected,[]);
  });
});
