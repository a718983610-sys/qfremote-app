'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');

const root=path.resolve(process.env.QFR_SITE_ROOT||path.join(__dirname,'..'));
const origin='https://qfr-static.test';
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'application/javascript','.png':'image/png','.ico':'image/x-icon'};

test('public release paths reflow at 320px with enlarged text',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const route of ['/','/features/','/pricing/','/download/','/changelog/','/help/','/3.0/'])await t.test(route,async()=>{
    const p=await browser.newPage({viewport:{width:320,height:680},reducedMotion:'reduce'});
    t.after(()=>p.close());
    await p.route('**/*',async r=>{
      const u=new URL(r.request().url());
      if(u.origin!==origin)return r.abort();
      const f=path.resolve(root,'.'+u.pathname+(u.pathname.endsWith('/')?'index.html':''));
      if(!f.startsWith(root+path.sep)||!mime[path.extname(f)])return r.abort();
      try{return await r.fulfill({body:await fs.readFile(f),contentType:mime[path.extname(f)]});}
      catch{return r.fulfill({status:404,body:''});}
    });
    await p.goto(origin+route);
    const layout=await p.evaluate(()=>{
      // Scale rendered text, including px rules, without changing the viewport.
      const selectors='main h1,main h2,main h3,main p,main a,main button,main summary,main small,main figcaption,main .download-meta b,main .stage-bar>span,main .stage-center>span,main .stage-center>strong';
      const nodes=[...document.querySelectorAll(selectors)];
      const sizes=nodes.map(el=>parseFloat(getComputedStyle(el).fontSize));
      nodes.forEach((el,i)=>el.style.fontSize=sizes[i]*2+'px');
      return {
        page:document.documentElement.scrollWidth,
        clipped:nodes.filter(e=>{
          const b=e.getBoundingClientRect();
          return b.width&&(b.right>innerWidth+1||b.left< -1||
            ((e.matches('a,button,summary'))&&e.clientWidth&&e.scrollWidth>e.clientWidth+2));
        }).map(e=>e.textContent.trim().slice(0,48))
      };
    });
    assert.deepEqual(layout,{page:320,clipped:[]});
    if(route==='/download/'){
      const lines=await p.locator('#windows h2').evaluate(el=>{
        const text=el.firstChild;
        const start=text.textContent.indexOf('Windows');
        const word=document.createRange();
        word.setStart(text,start);
        word.setEnd(text,start+'Windows'.length);
        return word.getClientRects().length;
      });
      assert.equal(lines,1,'Windows must stay on one line when the card has room');
    }
    if(route==='/3.0/'){
      const entry=p.getByRole('link',{name:'2.4.4 正式下载和现有控制台入口',exact:true});
      await entry.press('Enter');
      await p.waitForURL('**/download/');
      assert.match(await p.locator('#android').innerText(),/2\.4\.4/);
    }
  });
});
