'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://directory-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('offline and busy guidance names the actual recovery action on the current page',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [language,width] of [['zh-CN',390],['en',1280]])
    await t.test(language+' '+width+'px',async()=>{
      const p=await browser.newPage({viewport:{width,height:820}});
      p.setDefaultTimeout(4500);
      const calls=[];
      await p.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin)return route.abort();
        if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
        if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
        if(u.pathname==='/license/api/qfcore/directory'){
          const body=req.postDataJSON();
          calls.push(body);
          const second=Object.hasOwn(body,'after');
          const devices=Array.from({length:second?2:32},(_,i)=>({
            id:second?'DEMO-'+(98+i):'DEMO-'+String(i).padStart(2,'0'),
            name:second?(i===0?'PAST':'BUSY-LATER'):'DEMO-'+String(i).padStart(2,'0'),
            platform:'Windows',online:i!==0,busy:i===1
          }));
          return route.fulfill({headers:{'cache-control':'no-store'},
            json:{ok:true,schema:'qfr.product-session.v1',devices,nextAfter:second?null:'DEMO-31'}});

        }
        if(u.pathname.startsWith('/license/api/qfcore/')){calls.push(u.pathname);return route.abort();}
        if(req.method()!=='GET')return route.abort();
        const f=path.resolve(root,'.'+u.pathname);
        if(!f.startsWith(root+path.sep))return route.abort();
        try{
          const body=u.pathname==='/index.html'?
            (await fs.readFile(f,'utf8')).replace(/(<html[^>]+lang=")[^"]+"/,'$1'+language+'"'):
            await fs.readFile(f);
          return await route.fulfill({body,contentType:types[path.extname(f)]});
        }
        catch{return route.fulfill({status:404,body:''});}
      });
      const row=p.locator('[data-qf-product-row]');
      const refresh=p.locator('#qfProductRefresh'),next=p.locator('#qfProductNext');
      const checkStatus=async(name,expected,{enabled=false,busy=false}={})=>{
        const item=row.filter({has:p.getByText(name,{exact:true})});
        await item.waitFor();
        const view=item.getByRole('button',{name:/只读|read only/i});
        assert.equal(await view.isEnabled(),enabled);
        const hint=item.locator('.qf-device-presence-hint');
        assert.match(await hint.innerText(),expected);
        if(busy)assert.match(await hint.innerText(),/查看前会重新核对|Availability is checked again/i);
        assert.ok((await view.getAttribute('aria-describedby')).split(' ').includes(await hint.getAttribute('id')));
      };
      try{
        const english=language==='en';
        await p.goto(origin+'/index.html#devices');
        const refreshName=english?'Refresh directory':'刷新目录';
        await checkStatus('DEMO-00',new RegExp(english?'Refresh (?:the )?directory':refreshName,'i'));
        assert.equal(await refresh.innerText(),refreshName);
        await checkStatus('DEMO-01',new RegExp(refreshName,'i'),{enabled:true,busy:true});
        await next.press('Enter');
        const backName=english?'Back to first page':'返回第一页';
        await checkStatus('PAST',new RegExp(backName,'i'));
        assert.equal(await refresh.innerText(),backName);
        await checkStatus('BUSY-LATER',new RegExp(backName,'i'),{enabled:true,busy:true});
        for(const [name,id] of [['PAST','DEMO-98'],['BUSY-LATER','DEMO-99']]){
          const device=row.filter({has:p.getByText(name,{exact:true})});
          const disclosure=device.locator('summary');
          assert.equal(await disclosure.count(),1,'a later-page device needs a keyboard way to read and select its full ID');
          assert.match(await device.locator('.qf-device-presence-hint').innerText(),/先核对.*设备编号|check its device ID/i);
          await disclosure.press('Enter');
          const field=device.getByRole('textbox',{name:english?'Full device ID':'完整设备编号'});
          assert.equal(await field.inputValue(),id);
          await disclosure.press('Tab');
          assert.equal(await field.evaluate(el=>el===document.activeElement && el.selectionStart===0 && el.selectionEnd===el.value.length),true);
          await device.getByRole('button',{name:new RegExp(english?'Hide ID':'收起编号')}).press('Enter');
          assert.equal(await disclosure.evaluate(el=>el===document.activeElement && !el.parentElement.open),true);
        }
        assert.equal(await row.count(),2);
        assert.equal(await p.locator('#qfProductCanvas').isVisible(),false);
        assert.deepEqual(calls,[{}, {after:'DEMO-31'}]);
        await refresh.press('Enter');
        await checkStatus('DEMO-00',new RegExp(english?'Refresh (?:the )?directory':refreshName,'i'));
        await checkStatus('DEMO-01',new RegExp(refreshName,'i'),{enabled:true,busy:true});
        assert.deepEqual(calls,[{}, {after:'DEMO-31'}, {}]);
      }finally{await p.close();}
    });
});
