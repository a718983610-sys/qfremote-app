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
    await each('without scripts the checksum is still readable and unusable copy controls are hidden',async(p,a,b,c)=>{
      assert.equal(await a.locator('.sha-value').isVisible(),true);
      assert.equal(await c(a).isVisible(),false);
    },{javaScriptEnabled:false});
  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
});
