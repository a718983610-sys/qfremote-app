'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');

test('download checksum uses the actual public card',async t=>{
  const server=http.createServer(async(req,res)=>{
    const {pathname}=new URL(req.url,'http://localhost');
    const file=path.resolve(root,'.'+(pathname==='/download/'?'/download/index.html':pathname));
    if(!file.startsWith(root+path.sep)){res.writeHead(404).end();return;}
    try{
      const bytes=await fs.readFile(file);
      const contentType={'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png'}[path.extname(file)]||'application/octet-stream';
      res.writeHead(200,{'Content-Type':contentType}).end(bytes);
    }catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
    const entry='http://127.0.0.1:'+server.address().port+'/download/';
    const each=async(name,fn,options={})=>await t.test(name,async()=>{
      const {stub='api',...pageOptions}=options;
      const p=await browser.newPage(pageOptions);
      p.setDefaultTimeout(2500);
      if(pageOptions.javaScriptEnabled!==false)await p.addInitScript(kind=>{
        window.attempts=[];window.operations=[];window.legacy=0;
        Object.defineProperty(navigator,'clipboard',{value:kind==='legacy'?undefined:{
          writeText(value){
            window.attempts.push(value);
            return new Promise((resolve,reject)=>window.operations.push({resolve,reject}));
          }
        }});
        document.execCommand=command=>{
          if(command!=='copy')return false;
          window.legacy++;
          window.attempts.push(document.activeElement?.value);
          return true;
        };
      },stub);
      try{
        await p.goto(entry);
        const rows=p.locator('details:has([data-copy])');
        // Expose the real checksum via its native summary only when it starts closed.
        for(const detail of await rows.all()){
          if(!await detail.evaluate(x=>x.open))await detail.locator('summary').click();
        }
        const a=rows.nth(0),b=rows.nth(1);
        const c=d=>d.locator('[data-copy]');
        const status=d=>d.locator('[data-copy-status]');
        await fn(p,a,b,c,status);
      }finally{await p.close();}
    });
    await each('copy is attributed to the requesting card only and cannot race another package',async (p,a,b,c,status)=>{
      const sha=await a.locator('.sha-value').textContent();
      await c(a).focus();
      await c(a).press('Enter');
      assert.deepEqual(await p.evaluate(()=>attempts),[sha]);
      await c(b).press('Enter');
      assert.deepEqual(await p.evaluate(()=>attempts),[sha]);
      assert.equal(await c(a).getAttribute('aria-disabled'),'true');
      assert.equal(await c(b).getAttribute('aria-disabled'),'true');
      assert.equal(await c(a).getAttribute('aria-label'),'复制 Windows 安装包 SHA-256');
      assert.equal(await c(b).getAttribute('aria-label'),'复制 Android 安装包 SHA-256');
      await p.evaluate(()=>operations[0].resolve());
      assert.equal(await status(a).textContent(),'已复制完整 SHA-256。');
      assert.equal(await status(b).textContent(),'');
      assert.equal(await c(b).evaluate(x=>x===document.activeElement),true);
      await c(b).press('Enter');
      const second=await b.locator('.sha-value').textContent();
      assert.deepEqual(await p.evaluate(()=>attempts),[sha,second]);
    });
    await each('a new package copy clears the previous receipt but keeps manual recovery available',async(p,a,b,c,status)=>{
      const windows=await a.locator('.sha-value').textContent();
      const android=await b.locator('.sha-value').textContent();
      const manual=a.getByRole('button',{name:'选择 Windows 安装包校验值'});
      await p.clock.install();
      await c(a).press('Enter');
      await p.clock.runFor(8100);
      await p.evaluate(()=>operations[0].resolve());
      assert.match(await status(a).textContent(),/已复制/);
      await c(b).press('Enter');
      assert.equal(await status(a).textContent(),'','the old receipt cannot describe the current clipboard request');
      assert.ok(await manual.isVisible(),'the previous package can still be manually selected');
      await manual.press('Enter');
      assert.equal(await p.evaluate(()=>getSelection().toString()),windows);
      await p.evaluate(()=>operations[1].reject(new Error('simulated denial')));
      assert.doesNotMatch(await status(a).textContent(),/已复制/);
      assert.match(await status(b).textContent(),/未能复制/);
      assert.deepEqual(await p.evaluate(()=>attempts),[windows,android]);
    },{viewport:{width:320,height:620},colorScheme:'dark',reducedMotion:'reduce'});
    await each('a rejected modern receipt never performs a late fallback, jumps focus or claims success',async(p,a,b,c,status)=>{
      await c(a).click();
      await b.locator('summary').focus();
      await p.evaluate(()=>operations[0].reject(new Error('simulated denial')));
      assert.equal(await p.evaluate(()=>legacy),0);
      assert.equal(await b.locator('summary').evaluate(x=>x===document.activeElement),true);
      assert.match(await status(a).textContent(),/未能复制/);
      assert.equal(await c(a).getAttribute('aria-disabled'),null);
    });
    await each('while the browser has not confirmed, report an unknown result and never retry automatically',async(p,a,b,c,status)=>{
      await p.clock.install();
      await c(a).click();
      await p.clock.runFor(8100);
      assert.match(await status(a).textContent(),/尚未确认/);
      assert.equal(await c(b).getAttribute('aria-disabled'),'true');
      assert.equal(await p.evaluate(()=>attempts.length),1);
      await p.evaluate(()=>operations[0].resolve());
      assert.equal(await status(a).textContent(),'已复制完整 SHA-256。');
    });
    await each('a stalled clipboard still allows keyboard users to select either package without a second write',async(p,a,b,c,status)=>{
      await p.clock.install();
      await c(a).press('Enter');
      await p.clock.runFor(8100);
      for(const [row,platform] of [[a,'Windows'],[b,'Android']]){
        const manual=row.getByRole('button',{name:'选择 '+platform+' 安装包校验值',exact:true});
        assert.equal(await manual.isVisible(),true,platform+' manual alternative must be available');
        await c(row).focus();
        await p.keyboard.press('Tab');
        assert.equal(await manual.evaluate(x=>x===document.activeElement),true);
        await p.keyboard.press('Enter');
        assert.equal(await p.evaluate(()=>getSelection().toString()),await row.locator('.sha-value').textContent());
      }
      assert.deepEqual(await p.evaluate(()=>[attempts.length,legacy]),[1,0]);
      assert.doesNotMatch(await status(a).textContent(),/已复制/);
      if(process.env.EVIDENCE_DIR){
        await b.locator('[data-copy-status]').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        await p.screenshot({path:process.env.EVIDENCE_DIR+'/checksum-stall-320.png'});
      }
    },{viewport:{width:320,height:620},colorScheme:'dark'});
    await each('a late successful receipt does not hide the already focused manual alternative',async(p,a,b,c,status)=>{
      await p.clock.install();
      await c(a).press('Enter');
      await p.clock.runFor(8100);
      const manual=a.getByRole('button',{name:'选择 Windows 安装包校验值',exact:true});
      assert.equal(await manual.isVisible(),true);
      await manual.focus();
      await p.evaluate(()=>operations[0].resolve());
      assert.equal(await manual.evaluate(x=>x===document.activeElement),true);
      assert.equal(await status(a).textContent(),'已复制完整 SHA-256。');
      assert.equal(await c(b).getAttribute('aria-disabled'),null);
    });
    await each('closing and reopening a checksum card discards its previous receipt, not the write lock',async(p,a,b,c,status)=>{
      await p.clock.install();
      const windows=await a.locator('.sha-value').textContent();
      const android=await b.locator('.sha-value').textContent();
      await c(a).press('Enter');
      // A native close/reopen can be coalesced into one browser toggle event.
      await a.evaluate(el=>{el.open=false;el.open=true;});
      assert.equal(await status(a).textContent(),'');
      await p.clock.runFor(8100);
      assert.equal(await status(a).textContent(),'');
      assert.equal(await c(b).getAttribute('aria-disabled'),'true');
      assert.equal(await b.getByRole('button',{name:'选择 Android 安装包校验值'}).isVisible(),true);
      await c(b).press('Enter');
      assert.deepEqual(await p.evaluate(()=>attempts),[windows]);
      await p.evaluate(()=>operations[0].resolve());
      assert.equal(await status(a).textContent(),'');
      assert.equal(await c(b).getAttribute('aria-disabled'),null);
      await c(b).press('Enter');
      await p.evaluate(()=>operations[1].resolve());
      assert.deepEqual(await p.evaluate(()=>attempts),[windows,android]);
      assert.equal(await status(b).textContent(),'已复制完整 SHA-256。');
    });
    await each('reopening after the wait notice preserves a keyboard-only route to the checksum',async(p,a,b,c,status)=>{
      await p.clock.install();
      await c(a).press('Enter');
      await p.clock.runFor(8100);
      const manual=a.getByRole('button',{name:'选择 Windows 安装包校验值'});
      assert.ok(await manual.isVisible());
      // Leave using the same native disclosure that an ordinary user opens.
      await a.locator('summary').press('Enter');
      await a.locator('summary').press('Enter');
      assert.equal(await status(a).textContent(),'');
      assert.equal(await c(a).getAttribute('aria-disabled'),'true');
      assert.ok(await manual.isVisible(),'manual selection must remain usable after reopening a stalled card');
      await c(a).focus();
      await p.keyboard.press('Tab');
      assert.ok(await manual.evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Enter');
      assert.equal(await p.evaluate(()=>getSelection().toString()),await a.locator('.sha-value').textContent());
      await p.evaluate(()=>operations[0].resolve());
      assert.doesNotMatch(await status(a).textContent(),/已复制/);
      assert.deepEqual(await p.evaluate(()=>[attempts.length,legacy]),[1,0]);
    });
    await each('a changed checksum cannot inherit a successful copy receipt',async(p,a,b,c,status)=>{
      await c(a).press('Enter');
      const old=await a.locator('.sha-value').textContent();
      await a.evaluate(el=>{
        el.querySelector('.sha-value').textContent='a'.repeat(64);
        el.querySelector('[data-copy]').dataset.copy='a'.repeat(64);
      });
      await p.evaluate(()=>operations[0].resolve());
      assert.deepEqual(await p.evaluate(()=>attempts),[old]);
      assert.match(await status(a).textContent(),/校验值已变化/);
      assert.doesNotMatch(await status(a).textContent(),/已复制/);
      assert.equal(await c(b).getAttribute('aria-disabled'),null);
    });
    await each('reopening after clipboard denial retains manual recovery for both packages',async(p,a,b,c,status)=>{
      for(const [card,label] of [[a,'Windows'],[b,'Android']]){
        await c(card).press('Enter');
        await p.evaluate(()=>operations.at(-1).reject(new Error('simulated denial')));
        const manual=card.getByRole('button',{name:'选择 '+label+' 安装包校验值'});
        await manual.waitFor();
        const summary=card.locator('summary');
        await summary.press('Enter');
        await summary.press('Enter');
        assert.equal(await status(card).textContent(),'');
        assert.ok(await manual.isVisible(),'reopening must not discard the manual alternative');
        await p.keyboard.press('Tab');
        await p.keyboard.press('Tab');
        assert.ok(await manual.evaluate(el=>el===document.activeElement));
        await p.keyboard.press('Enter');
        assert.equal(await p.evaluate(()=>getSelection().toString()),await card.locator('.sha-value').textContent());
      }
      assert.deepEqual(await p.evaluate(()=>[attempts.length,legacy]),[2,0]);
    });
    await each('an invalid manual selection keeps keyboard focus within the same card',async(p,a,b,c,status)=>{
      await c(a).press('Enter');
      await p.evaluate(()=>operations[0].reject(new Error('simulated denial')));
      const manual=a.getByRole('button',{name:'选择 Windows 安装包校验值',exact:true});
      await manual.waitFor();
      await a.locator('.sha-value').evaluate(el=>{el.textContent='obsolete';});
      await manual.press('Enter');
      assert.match(await status(a).textContent(),/校验码未确认/);
      assert.equal(await manual.isVisible(),false);
      assert.equal(await a.locator('summary').evaluate(el=>el===document.activeElement),true);
      assert.deepEqual(await p.evaluate(()=>[attempts.length,legacy]),[1,0]);
    });
    await each('a late clipboard result with an invalid value returns focus only from its own fallback',async(p,a,b,c,status)=>{
      await p.clock.install();
      for(const [row,other,platform] of [[a,b,'Windows'],[b,a,'Android']]){
        await c(row).press('Enter');
        await p.clock.runFor(8100);
        const manual=row.getByRole('button',{name:'选择 '+platform+' 安装包校验值',exact:true});
        const expected=(row===a?row:other).locator('summary');
        if(row===a)await manual.focus();else await expected.focus();
        await row.locator('.sha-value').evaluate(el=>{el.textContent='obsolete';});
        await p.evaluate(()=>operations.at(-1).resolve());
        assert.match(await status(row).textContent(),/校验值已变化/);
        assert.equal(await manual.isVisible(),false);
        assert.equal(await expected.evaluate(el=>el===document.activeElement),true);
      }
      assert.deepEqual(await p.evaluate(()=>[attempts.length,legacy]),[2,0]);
    });
    await each('mismatched or malformed checksum never reaches a copy method',async(p,a,b,c,status)=>{
      await c(a).evaluate(x=>{x.dataset.copy='a'.repeat(64)});
      await c(a).click();
      assert.deepEqual(await p.evaluate(()=>attempts),[]);
      assert.match(await status(a).textContent(),/校验码未确认/);
      await b.locator('.sha-value').evaluate(x=>{x.textContent='not-confirmed'});
      await c(b).click();
      assert.match(await status(b).textContent(),/校验码未确认/);
      assert.deepEqual(await p.evaluate(()=>attempts),[]);
    });
    await each('an immediate legacy copy preserves the keyboard focus and the displayed value',async(p,a,b,c,status)=>{
      await c(a).focus();
      await c(a).press('Enter');
      assert.deepEqual(await p.evaluate(()=>attempts),[await a.locator('.sha-value').textContent()]);
      assert.equal(await c(a).evaluate(x=>x===document.activeElement),true);
      assert.equal(await status(a).textContent(),'已复制完整 SHA-256。');
    },{stub:'legacy'});
    await each('narrow large-text view gives each checksum action at least a 44px target',async(p,a,b,c)=>{
      for(const size of [null,24]){
        if(size)await p.addStyleTag({content:'.download-product .copy-btn{font-size:24px}'});
        for(const d of [a,b]){
          const bounds=await c(d).boundingBox();
          assert.ok(bounds&&bounds.height>=44, JSON.stringify(bounds));
        }
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
    },{viewport:{width:320,height:620},colorScheme:'dark'});
    await each('manual selection distinguishes both platforms and selects the exact visible value',async(p,a,b,c,status)=>{
      for(const [i, row, platform] of [[0,a,'Windows'],[1,b,'Android']]){
        const code=row.locator('.sha-value');
        const sha=await code.textContent();
        await c(row).press('Enter');
        await p.evaluate(n=>operations[n].reject(new Error('simulated clipboard denial')),i);
        const manual=row.getByRole('button',{name:'选择 '+platform+' 安装包校验值',exact:true});
        assert.equal(await manual.count(),1,'manual button must name its platform');
        assert.ok((await manual.boundingBox()).height>=44);
        await p.keyboard.press('Tab');
        assert.equal(await manual.evaluate(x=>x===document.activeElement),true);
        await p.keyboard.press('Enter');
        assert.equal(await code.evaluate(x=>x===document.activeElement),true);
        assert.equal(await p.evaluate(()=>getSelection().toString()),sha);
        assert.match(await status(row).textContent(),/请手动复制/);
        assert.equal(await p.evaluate(()=>legacy),0);
        assert.equal(await p.evaluate(()=>attempts.length),i+1);
        if(platform==='Android'&&process.env.EVIDENCE_DIR)
          await p.screenshot({path:process.env.EVIDENCE_DIR+'/checksum-manual-320.png'});
      }
    },{viewport:{width:320,height:560},colorScheme:'dark',reducedMotion:'reduce'});
    for(const scripts of [true,false])await each('interrupted installers have an explicit safe return by platform; JS='+scripts,async p=>{
      const traffic=[];
      await p.route('**/*',r=>{
        const u=new URL(r.request().url());
        if(u.origin===new URL(entry).origin&&!u.pathname.startsWith('/dl/'))return r.continue();
        traffic.push(u.pathname);
        return r.abort();
      });
      for(const platform of ['Windows','Android']){
        const id=platform.toLowerCase();
        const retry=p.locator('#'+id).getByRole('link',{name:'下载中断或校验不符？',exact:true});
        await retry.press('Enter');
        await p.waitForURL(u=>u.hash==='#'+id+'-download-recovery');
        await p.waitForFunction(id=>document.activeElement.id===id,id+'-download-recovery');
        const guide=p.locator('#download-recovery');
        assert.match(await guide.innerText(),/下载完成.*不要打开未下完的文件.*不要安装/s);
        assert.equal(await guide.locator('a[href*="/dl/"],button,form').count(),0);
        await guide.getByRole('link',{name:'返回 '+platform+' 正式下载区',exact:true}).press('Enter');
        await p.waitForURL(u=>u.hash==='#'+id);
        await p.waitForFunction(id=>document.activeElement.id===id,id);
      }
      assert.deepEqual(traffic,[]);
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    },{javaScriptEnabled:scripts,viewport:{width:320,height:690}});
    await each('Windows verification explains where to start and returns to the exact checksum without scripts',async(p,a,b)=>{
      const guide=p.locator('details').filter({has:p.getByText('怎样校验 Windows 安装包？',{exact:true})});
      assert.match(await guide.textContent(),/文件资源管理器.*下载文件所在的文件夹.*地址栏.*powershell/);
      assert.match(await guide.locator('.code-line').textContent(),/^Get-FileHash -Algorithm SHA256 -LiteralPath /);
      const destination=guide.getByRole('link',{name:'对照 Windows 安装包校验值',exact:true});
      await a.locator('summary').click();
      assert.equal(await a.locator('.sha-value').isVisible(),false);
      if(process.env.GUIDE_EVIDENCE)
        await guide.screenshot({path:process.env.GUIDE_EVIDENCE+'/windows-verification-320.png'});
      await destination.press('Enter');
      await p.waitForURL('**/download/#windows-checksum');
      assert.equal(await a.locator('summary').evaluate(x=>x===document.activeElement),true);
      if(!await a.evaluate(el=>el.open))await p.keyboard.press('Enter');
      assert.match(await a.locator('.sha-value').textContent(),/^[a-f0-9]{64}$/i);
      assert.equal(await a.locator('.sha-value').isVisible(),true);
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    },{javaScriptEnabled:false,viewport:{width:320,height:680},reducedMotion:'reduce'});
    for(const scripts of [true,false])await each('Android verification gives executable desktop steps and exactly the APK checksum; JS='+scripts,async(p,a,b)=>{
      const from=p.locator('#install-platform-panel-1');
      await p.locator('#android').getByRole('link',{name:'查看 Android 安装说明',exact:true}).press('Enter',{timeout:1100});
      await from.getByRole('link',{name:'查看 Android 校验步骤',exact:true}).press('Enter',{timeout:1100});
      await p.waitForURL('**/download/#android-checksum-guide');
      const summary=p.locator('#android-checksum-guide'),guide=summary.locator('..');
      assert.ok(await summary.evaluate(el=>document.activeElement===el));
      if(!await guide.evaluate(el=>el.open))await p.keyboard.press('Enter');
      assert.deepEqual(await guide.locator('.code-line').allTextContents(),[
        'Get-FileHash -Algorithm SHA256 -LiteralPath ".\\QFRemote-v2.4.4.apk"',
        'shasum -a 256 "./QFRemote-v2.4.4.apk"',
        'sha256sum "./QFRemote-v2.4.4.apk"',
      ]);
      assert.match(await guide.innerText(),/没有电脑.*不等于已校验/s);
      await b.locator('summary').click();
      assert.equal(await b.locator('.sha-value').isVisible(),false);
      await guide.getByRole('link',{name:'对照 Android 安装包校验值',exact:true}).press('Enter');
      await p.waitForURL('**/download/#android-checksum');
      assert.ok(await b.locator('summary').evaluate(el=>document.activeElement===el));
      if(!await b.evaluate(el=>el.open))await p.keyboard.press('Enter');
      assert.match(await b.locator('.sha-value').innerText(),/^[a-f0-9]{64}$/i);
      assert.notEqual(await b.locator('.sha-value').innerText(),await a.locator('.sha-value').innerText());
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    },{javaScriptEnabled:scripts,viewport:{width:320,height:680},reducedMotion:'reduce'});
    await each('without scripts the checksum is still readable and unusable copy controls are hidden',async(p,a,b,c)=>{
      assert.equal(await a.locator('.sha-value').isVisible(),true);
      assert.equal(await c(a).isVisible(),false);
    },{javaScriptEnabled:false});
  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
});
