'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://web-directory-jump.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('Web keyboard users can skip a directory page without automatically loading the next one',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [locale,width,mode] of [['zh-CN',320,'offline-recovery'],['en',1280,'page'],['zh-CN',390,'single-page'],['zh-CN',320,'retry-next'],['en',1280,'back-to-first']])
    await t.test(locale+' '+width+'px '+mode,async()=>{
      const p=await browser.newPage({viewport:{width,height:620}});
      p.setDefaultTimeout(3500);
      const calls=[], faults=[];
      p.on('pageerror',e=>faults.push(e.message));
      await p.addInitScript(()=>{
        let online=true;
        Object.defineProperty(navigator,'onLine',{get:()=>online,configurable:true});
        window.reviewNetwork=value=>{online=value;window.dispatchEvent(new Event(value?'online':'offline'));};
      });
      await p.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin)return route.abort();
        if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
        if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,user:'fixture',displayName:'fixture',devices:[]}});
        if(u.pathname==='/license/api/qfcore/directory'){
          const body=req.postDataJSON();
          calls.push(body);
          const second=Object.hasOwn(body,'after');
          if(second&&calls.length===2&&mode!=='page')return route.fulfill({status:503,json:{ok:false,code:'UNAVAILABLE'}});
          const count=second||mode==='single-page'?1:32;
          const devices=Array.from({length:count},(_,i)=>({
            id:second?'DEMO-99':'DEMO-'+String(i).padStart(2,'0'),
            name:second?'Second fixture page':'Fixture '+i,platform:'Windows',online:true,busy:false
          }));
          return route.fulfill({headers:{'cache-control':'no-store'},
            json:{ok:true,schema:'qfr.product-session.v1',devices,nextAfter:count===32?'DEMO-31':null}});
        }
        if(u.pathname.startsWith('/license/api/qfcore/')){calls.push(u.pathname);return route.abort();}
        if(req.method()!=='GET')return route.abort();
        const f=path.resolve(root,'.'+u.pathname);
        if(!f.startsWith(root+path.sep))return route.abort();
        try {
          const body=u.pathname==='/index.html'?
            (await fs.readFile(f,'utf8')).replace(/(<html[^>]+lang=")[^"]+"/,'$1'+locale+'"'):
            await fs.readFile(f);
          return await route.fulfill({body,contentType:types[path.extname(f)]});
        }catch{return route.fulfill({status:404,body:''});}
      });
      try{
        await p.goto(origin+'/index.html#devices');
        const panel=p.locator('#qfProductDirectory'), status=panel.locator('#qfProductStatus');
        const rows=panel.locator('[data-qf-product-row]');
        const jump=panel.locator('#qfProductJumpNext'),next=panel.locator('#qfProductNext'),refresh=panel.locator('#qfProductRefresh');
        await rows.first().waitFor();
        assert.equal(await jump.count(),1);
        if(mode==='single-page'){
          assert.equal(await jump.isVisible(),false);
          assert.equal(await next.isVisible(),false);
          assert.deepEqual(calls,[{}]);
          return;
        }
        assert.equal(await jump.innerText(),locale==='en'?'Move to the Next page button':'跳到下一页按钮');
        // Starting at the directory status, this is the first Tab, before all 64 row actions.
        const focusJump=async()=>{
          await status.evaluate(el=>{el.tabIndex=-1;el.focus();});
          await p.keyboard.press('Tab');
          assert.ok(await jump.evaluate(el=>document.activeElement===el));
        };
        await focusJump();
        const box=await jump.boundingBox();
        assert.ok(box.width>=44&&box.height>=44);
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await p.keyboard.press('Enter');
        assert.ok(await next.evaluate(el=>document.activeElement===el));
        assert.deepEqual(calls,[{}]);
        assert.equal(await rows.count(),32);
        assert.equal(await panel.locator('#qfProductCanvas').isVisible(),false);
        if(mode==='offline-recovery'){
          await focusJump();
          await p.evaluate(()=>window.reviewNetwork(false));
          assert.equal(await jump.isVisible(),false);
          await p.evaluate(()=>window.reviewNetwork(true));
          await rows.first().waitFor();
          assert.ok(await refresh.evaluate(el=>document.activeElement===el));
          assert.deepEqual(calls,[{},{}]);
        }else if(mode==='retry-next'||mode==='back-to-first'){
          await p.keyboard.press('Enter');
          await status.getByText(/暂未核对下一页|Could not verify the next page/i).waitFor();
          assert.match(await status.innerText(),/设备列表暂不显示.*不代表.*删除或解绑|Device rows are temporarily hidden.*does not mean.*removed or unlinked/i);
          assert.equal(await rows.count(),0);
          assert.equal(await jump.isVisible(),false);
          assert.equal(await next.getAttribute('aria-describedby'),'qfProductStatus');
          assert.equal(await refresh.getAttribute('aria-describedby'),'qfProductStatus');
          assert.ok(await next.evaluate(el=>document.activeElement===el));
          assert.deepEqual(calls,[{},{after:'DEMO-31'}]);
          if(mode==='retry-next'){
            await p.keyboard.press('Enter');
            await rows.getByText('Second fixture page',{exact:true}).waitFor();
            assert.deepEqual(calls,[{},{after:'DEMO-31'},{after:'DEMO-31'}]);
          }else{
            await refresh.press('Enter');
            await rows.getByText('Fixture 0',{exact:true}).waitFor();
            assert.deepEqual(calls,[{},{after:'DEMO-31'},{}]);
          }
          assert.equal(await refresh.getAttribute('aria-describedby'),null);
          assert.equal(await next.getAttribute('aria-describedby'),null);
          assert.equal(await panel.locator('#qfProductCanvas').isVisible(),false);
        }else{
          await p.keyboard.press('Enter');
          await rows.getByText('Second fixture page',{exact:true}).waitFor();
          assert.equal(await jump.isVisible(),false);
          assert.equal(await next.isVisible(),false);
          assert.deepEqual(calls,[{},{after:'DEMO-31'}]);
          const back=panel.locator('#qfProductDirectoryTop');
          await back.press('Enter',{timeout:1400});
          assert.ok(await status.evaluate(el=>document.activeElement===el));
          assert.deepEqual(calls,[{},{after:'DEMO-31'}]);
        }
        assert.deepEqual(faults,[]);
      }finally{await p.close();}
    });
});
