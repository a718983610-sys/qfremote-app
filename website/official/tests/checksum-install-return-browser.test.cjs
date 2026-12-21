'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'), origin='https://qfr-install-return.invalid';
const types={'.html':'text/html','.css':'text/css','.js':'application/javascript','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};

test('official checksum readers can resume the same platform installation guide',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [width,javaScriptEnabled] of [[320,false],[320,true],[1280,true]])await t.test(width+' JS='+javaScriptEnabled,async()=>{
    const p=await browser.newPage({viewport:{width,height:720},javaScriptEnabled,reducedMotion:'reduce',colorScheme:width===320?'dark':'light'});
    const unexpected=[];
    await p.route('**/*',async r=>{
      const req=r.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET'){unexpected.push(u.href);return r.abort();}
      const f=path.resolve(root,'.'+(u.pathname.endsWith('/')?u.pathname+'index.html':u.pathname));
      if(!f.startsWith(root+path.sep)||!types[path.extname(f)])return r.abort();
      try{return await r.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return r.fulfill({status:404,body:''});}
    });
    const entry=origin+'/download/';
    const focus=async id=>{
      await p.waitForURL(u=>u.hash==='#'+id);
      await p.waitForFunction(id=>document.activeElement.id===id,id,{timeout:1800});
    };
    const follow=async (link,id)=>{
      assert.equal(await link.count(),1,'missing return or guide link to '+id);
      assert.ok((await link.boundingBox()).height>=44);
      await link.press('Enter',{timeout:1500});
      await focus(id);
    };
    try{
      for(const [platform,key,i] of [['Windows','windows',0],['Android','android',1]]){
        const panelId='install-platform-panel-'+i, guideId=key+'-checksum-guide', checksumId=key+'-checksum';
        await p.goto(entry+'#'+panelId);
        const panel=p.locator('#'+panelId);
        const shortcut=panel.getByRole('link',{name:'对照 '+platform+' 安装包校验值',exact:true});
        await follow(shortcut,checksumId);
        await p.goto(entry+'#'+panelId);
        await follow(panel.getByRole('link',{name:'查看 '+platform+' 校验步骤',exact:true}),guideId);
        const guide=p.locator('#'+guideId).locator('..');
        if(!await guide.evaluate(el=>el.open))await p.keyboard.press('Enter');
        const toChecksum=guide.getByRole('link',{name:'对照 '+platform+' 安装包校验值',exact:true});
        await follow(toChecksum,checksumId);
        const details=p.locator('#'+checksumId).locator('..');
        assert.match(await details.locator('.sha-value').innerText(),/^[a-f0-9]{64}$/i);
        const backToGuide=details.getByRole('link',{name:'返回 '+platform+' 校验步骤',exact:true});
        await follow(backToGuide,guideId);
        await follow(guide.getByRole('link',{name:'返回 '+platform+' 安装指引',exact:true}),panelId);
        assert.ok(await panel.getByRole('heading',{name:platform+' 安装指引',exact:true}).isVisible());
        if(javaScriptEnabled)assert.equal(await p.getByRole('tab',{name:platform,exact:true}).getAttribute('aria-selected'),'true');
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      }
      assert.deepEqual(unexpected,[]);
    }finally{await p.close();}
  });
});
