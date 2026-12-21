'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://qfr-shots.invalid';
const type={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.png':'image/png','.ico':'image/x-icon','.svg':'image/svg+xml'};

test('all public shot placeholders disclose the absence of real images',async t=>{
  const browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [width,colorScheme,javaScriptEnabled] of [[195,'light',true],[195,'dark',false],[320,'dark',false],[390,'light',true],[1280,'dark',true]])await t.test(width+' '+colorScheme,async()=>{
    const p=await browser.newPage({viewport:{width,height:720},colorScheme,javaScriptEnabled,reducedMotion:'reduce'});
    const external=[];
    await p.route('**/*',async r=>{
      const u=new URL(r.request().url());
      if(u.origin!==origin||r.request().method()!=='GET'){external.push(u.href);return r.abort();}
      const f=path.resolve(root,'.'+(u.pathname.endsWith('/')?u.pathname+'index.html':u.pathname));
      if(!f.startsWith(root+path.sep)||!type[path.extname(f)])return r.abort();
      try{return await r.fulfill({body:await fs.readFile(f),contentType:type[path.extname(f)]});}
      catch{return r.fulfill({status:404,body:''});}
    });
    try{
      for(const [route,prefix,count] of [['/','H',5],['/features/','F',3],['/download/','D',1],['/3.0/','T',8]]){
        await p.goto(origin+route);
        const cards=p.locator('figure[data-slot]');
        assert.deepEqual(await cards.evaluateAll(es=>es.map(e=>e.dataset.slot)),Array.from({length:count},(_,i)=>prefix+'-'+String(i+1).padStart(2,'0')));
        for(const card of await cards.all()){
          const id=await card.getAttribute('data-slot');
          const panel=card.locator('xpath=ancestor::*[@data-panel][1]');
          if(javaScriptEnabled&&await panel.count()&&!await card.isVisible()){
            const id=await panel.getAttribute('id');
            await p.locator('[aria-controls="'+id+'"]').press('Enter');
          }
          const note=card.getByText('新版实拍待验收',{exact:true});
          const explanation=card.getByText('未放入示例图。可先查看本页功能说明和发布状态。',{exact:true});
          const caption=card.getByText('图位 '+id+' · 待新版实拍',{exact:true});
          for(const label of [note,explanation,caption]){
            assert.ok(await label.isVisible(),id+' has missing or hidden text');
            assert.equal(await label.evaluate(el=>Boolean(el.closest('[aria-hidden="true"],[hidden]'))),false);
            assert.ok(await label.evaluate(el=>{
              const range=document.createRange();
              range.selectNodeContents(el);
              const card=el.closest('figure').getBoundingClientRect();
              return [...range.getClientRects()].every(r=>
                r.left>=Math.max(0,card.left)-1&&r.right<=Math.min(innerWidth,card.right)+1);
            }), id+' text must stay inside the card and viewport');
          }
          assert.equal(await card.locator('img,picture,canvas,video,svg,a,button').count(),0,id);
          assert.ok(await card.evaluate(el=>{
            const box=el.getBoundingClientRect();
            return box.left>=-1&&box.right<=innerWidth+1&&
              [...el.querySelectorAll('*'),el].every(child=>getComputedStyle(child).backgroundImage==='none');
          }),id+' must fit horizontally without background artwork');
        }
      }
      const intro=p.getByRole('heading',{name:'四端研发预览',exact:true}).locator('..').locator('p');
      assert.match(await intro.innerText(),/Windows、Android 和网页版.*仅展示文字占位.*iPhone 与 iPad.*暂无.*实拍/s);
      assert.doesNotMatch(await intro.innerText(),/下图是示例/);
      const faq=p.locator('details').filter({has:p.getByText('图中的界面是正式截图吗？',{exact:true})});
      await faq.locator('summary').press('Enter');
      const explanation=await faq.innerText();
      assert.match(explanation,/17 个图位.*仅显示文字.*0 张正式实拍/s);
      assert.doesNotMatch(explanation,/其余.*仍是预览|来自隔离环境|来自 Android 模拟器/);
      assert.equal(await faq.locator('img,a[download]').count(),0);
      assert.deepEqual(external,[]);
    }finally{await p.close();}
  });
});
