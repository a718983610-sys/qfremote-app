'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const longName='演示电脑'+('WorkstationGroup'.repeat(7)), longId='DEMO-'+('0123456789'.repeat(8));
const origin='https://renderer-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('after cancelling before the first frame, manual refresh is accessible without moving unrelated focus',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [outcome,move,forcedColors='none'] of [['unavailable',false],['error',false],['stopped',false],['stopped',true],['stopped',false,'active']])
    await t.test(outcome+'; focus moved='+move+'; forced colors='+forcedColors,async()=>{
      const p=await browser.newPage({viewport:{width:320,height:480},colorScheme:'dark',forcedColors});
      p.setDefaultTimeout(4500);
      await p.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin||req.method()!=='GET')return route.abort();
        const f=path.resolve(root,'.'+u.pathname);
        if(!f.startsWith(root+path.sep))return route.abort();
        try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
        catch{return route.fulfill({status:404,body:''});}
      });
      await p.addInitScript(({longName,longId})=>{
        const counters=window.counters={lists:0,views:0,stops:0};
        window.qfrProduct={
          list:async()=>{counters.lists++;return {state:'directory',more:false,devices:[
            {name:longName,id:longId,slot:'demo-slot',platform:'Windows',available:true,online:true,busy:false}
          ]};},
          view:()=>{counters.views++;return new Promise(resolve=>{window.finishOldView=()=>resolve(
            {state:'frame',width:1,height:1,pixels:new Uint8Array([100,100,100,255]),id:longId,turn:'demo'}
          );});},
          pull:async()=>({state:'ended'}),
          stop:()=>{counters.stops++;return new Promise((resolve,reject)=>{window.finishStop=result=>
            result==='error'?reject(new Error('fixture')):resolve({state:result});});},
          onReset:()=>{},
        };
      },{longName,longId});
      try{
        await p.goto(origin+'/product-desktop.html');
        const row=p.getByRole('button',{name:/只读查看 演示电脑/});
        const refresh=p.locator('#refresh'),heading=p.locator('h1');
        await row.press('Enter');
        const stop=p.getByRole('button',{name:'取消查看'});
        assert.equal(await stop.evaluate(el=>el===document.activeElement),true);
        const selected=p.locator('#view-target');
        assert.ok((await selected.innerText()).includes(longName));
        assert.equal(await selected.locator('.qf-target-name').count(),1);
        assert.equal(await selected.locator('.qf-target-id bdi').textContent(),longId);
        assert.ok(await selected.evaluate(el=>{
          const n=el.querySelector('.qf-target-name').getBoundingClientRect();
          const i=el.querySelector('.qf-target-id').getBoundingClientRect();
          return i.top>=n.bottom-.5 && document.documentElement.scrollWidth<=innerWidth;
        }));
        const waitNote=p.locator('#view-wait-note');
        assert.equal(await waitNote.isVisible(),true);
        assert.match(await waitNote.innerText(),/画面尚未显示.*随时取消/);
        assert.deepEqual((await stop.getAttribute('aria-describedby')).split(' '),['view-target','view-wait-note']);
        const compact=await stop.evaluate(el=>{
          const a=el.parentElement.getBoundingClientRect(), b=el.getBoundingClientRect();
          return a.width>=innerWidth*.75 && b.width>=a.width-1 && b.height>=44 &&
            el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
        });
        assert.equal(compact,true,'compact stop should occupy a reachable full action row');
        const contrast=await stop.evaluate(el=>{
          const css=getComputedStyle(el);
          return {outline:parseFloat(css.outlineWidth), outlineStyle:css.outlineStyle,
            offset:parseFloat(css.outlineOffset), border:parseFloat(css.borderTopWidth)};
        });
        assert.ok(contrast.outline>=3 && contrast.outlineStyle==='solid' && contrast.offset>=2,JSON.stringify(contrast));
        if(forcedColors==='active')assert.ok(contrast.border>=2,JSON.stringify(contrast));
        await p.keyboard.press('Escape');
        await p.getByText('正在取消查看',{exact:true}).waitFor();
        assert.equal(await selected.isVisible(),false);
        assert.equal(await selected.textContent(),'');
        assert.equal(await waitNote.isVisible(),false);
        if(move)await heading.evaluate(el=>{el.tabIndex=-1;el.focus();});
        await p.evaluate(value=>{window.finishStop(value);window.finishOldView();},outcome);
        await p.getByText(outcome==='stopped'?'已取消查看':'未能确认远端已停止',{exact:true}).waitFor();
        assert.equal(await p.locator('canvas').isVisible(),false,'late frame must not reappear');
        assert.equal(await refresh.isEnabled(),true);
        assert.equal(await (move?heading:refresh).evaluate(el=>el===document.activeElement),true,'retry focus lost or unrelated focus stolen');
        assert.deepEqual(await p.evaluate(()=>window.counters),{lists:1,views:1,stops:1});
        if(!move){
          await p.keyboard.press('Enter');
          await row.waitFor();
          assert.deepEqual(await p.evaluate(()=>window.counters),{lists:2,views:1,stops:1});
        }
      }finally{await p.close();}
    });
});
