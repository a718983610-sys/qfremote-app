'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'), origin='https://qfr-install-return.invalid';
const types={'.html':'text/html','.css':'text/css','.js':'application/javascript','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};

test('official download recovery offers same-platform recheck and resume',async t=>{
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
    try {
      for (const [label,key] of [['Windows','windows'],['Android','android']]) {
        await p.goto(origin+'/help/#'+key+'-install-answer');
        const answer=p.locator('#'+key+'-install-answer');
        assert.ok(await answer.isVisible());
        const recovery=answer.locator('xpath=following-sibling::p[a[@href="/download/#download-recovery"]][1]').getByRole('link');
        await recovery.press('Enter');
        await focus('download-recovery');
        const nav=p.locator('#download-recovery').getByRole('navigation',{name:label+' 下载恢复',exact:true});
        await follow(nav.getByRole('link',{name:'查看 '+label+' 校验步骤',exact:true}),key+'-checksum-guide');
        const summary=p.locator('#'+key+'-checksum-guide');
        if(!javaScriptEnabled&&!await summary.locator('..').evaluate(el=>el.open))await summary.press('Enter');
        // With scripts enabled the browser's anchor focus can precede the
        // hash handler. Let the real handler open the guide, without double toggling.
        await summary.locator('..').locator('code').first().waitFor({state:'visible',timeout:1800});
        const returnLink=summary.locator('..').getByRole('link',{name:'返回 '+label+' 下载恢复',exact:true});
        assert.equal(await returnLink.count(),1,'checksum guide needs a direct return to its own recovery actions');
        await follow(returnLink,key+'-download-recovery');
        await follow(nav.getByRole('link',{name:'返回 '+label+' 正式下载区',exact:true}),key);
        assert.ok(await p.locator('#'+key).getByRole('heading',{name:label+' 版',exact:true}).isVisible());
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      }
      await p.goto(entry+'#download-recovery');
      assert.equal(await p.locator('#download-recovery a').count(),4);
      assert.ok((await p.locator('#download-recovery a').evaluateAll(es=>es.every(e=>e.getAttribute('href').startsWith('#')))));
      assert.deepEqual(unexpected,[]);
    } finally { await p.close(); }
  });
});
