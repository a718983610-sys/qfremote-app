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
      await p.waitForURL(u=>u.hash==='#'+id,{timeout:1800});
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
        const failure=answer.locator('xpath=following-sibling::p[@data-install-failure="'+key+'"][1]');
        assert.equal(await failure.count(),1,'installation help also needs a safe path for a failed update');
        const rule=key==='android'
          ? /无法覆盖安装.*保留现有应用和数据.*不要先卸载或清除存储/
          : /更新失败.*保留现有安装.*不要手动删除服务、目录或注册表项/;
        assert.match(await failure.innerText(),rule);
        await follow(failure.getByRole('link',{name:'查看 '+label+' 卸载或重装前须知',exact:true}),'before-uninstall-'+key);
        await p.goto(origin+'/help/#'+key+'-install-answer');
        await focus(key+'-install-answer');
        const recovery=answer.locator('..').getByRole('link',{name:'安装包下载中断或校验不符',exact:true});
        await recovery.press('Enter');
        await focus(key+'-download-recovery');
        await p.keyboard.press('Tab');
        assert.equal(await p.evaluate(()=>document.activeElement.hash),'#'+key+'-checksum-guide');
        const nav=p.locator('#download-recovery').getByRole('navigation',{name:label+' 下载恢复',exact:true});
        await follow(nav.getByRole('link',{name:'查看 '+label+' 校验步骤',exact:true}),key+'-checksum-guide');
        const summary=p.locator('#'+key+'-checksum-guide');
        if(!javaScriptEnabled&&!await summary.locator('..').evaluate(el=>el.open))await summary.press('Enter');
        // With scripts enabled the browser's anchor focus can precede the
        // hash handler. Let the real handler open the guide, without double toggling.
        await summary.locator('..').locator('code').first().waitFor({state:'visible',timeout:1800});
        if(key==='windows'){
          assert.match(await summary.locator('..').innerText(),/Hash.*完整的 64 位十六进制.*大小写不影响比对/s);
        }
        const returnLink=summary.locator('..').getByRole('link',{name:'返回 '+label+' 下载恢复',exact:true});
        assert.equal(await returnLink.count(),1,'checksum guide needs a direct return to its own recovery actions');
        await follow(returnLink,key+'-download-recovery');
        await follow(nav.getByRole('link',{name:'返回 '+label+' 正式下载区',exact:true}),key);
        assert.ok(await p.locator('#'+key).getByRole('heading',{name:label+' 版',exact:true}).isVisible());
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      }
      await p.goto(entry+'#download-recovery');
      const repeat=p.locator('#download-recovery-repeat');
      assert.equal(await repeat.count(),1,'missing instructions for repeated mismatch');
      assert.match(await repeat.innerText(),/重新下载后仍不符.*不要安装.*只记录.*平台.*时间.*大小.*不发安装包或日志/);
      const advice=repeat.getByRole('link',{name:'查看脱敏记录清单',exact:true});
      await advice.press('Enter');
      await p.waitForURL(origin+'/help/#feedback-privacy-checklist');
      assert.ok(await p.locator('#feedback-privacy-checklist').isVisible());
      assert.equal(await p.locator('#contact form').count(),0);
      await p.goBack();
      await p.waitForURL(entry+'#download-recovery');
      assert.equal(await p.locator('#download-recovery a').count(),7);
      assert.ok((await p.locator('#download-recovery a').evaluateAll(es=>es.every(e=>e.getAttribute('href').startsWith('#')||e.getAttribute('href')==='/help/#feedback-privacy-checklist'))));
      assert.deepEqual(unexpected,[]);
    } finally { await p.close(); }
  });
});
