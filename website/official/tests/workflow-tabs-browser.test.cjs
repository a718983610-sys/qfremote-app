'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');

test('actual official tab groups',async t=>{
  const server=http.createServer(async(req,res)=>{
    const u=new URL(req.url,'http://localhost');
    const file=path.resolve(root,'.'+u.pathname+(u.pathname.endsWith('/')?'index.html':''));
    if(!file.startsWith(root+path.sep)){res.writeHead(404).end();return;}
    try{
      const type={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.png':'image/png','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream';
      let content=await fs.readFile(file);
      if(u.searchParams.has('reordered')){
        let html=content.toString();
        const segment=html.match(/(<div aria-labelledby="install-platform-tab-0"[\s\S]*?(?=<div aria-labelledby="install-platform-tab-1"))(<div aria-labelledby="install-platform-tab-1"[\s\S]*?)(?=<\/div><\/section>)/);
        if(!segment)throw new Error('actual panel layout not found');
        html=html.replace(segment[0],segment[2]+segment[1]);
        content=Buffer.from(html);
      }else if(u.searchParams.has('incomplete')){
        content=Buffer.from(content.toString().replace('aria-controls="install-platform-panel-1"','aria-controls="missing-panel-fixture"'));
      }
      res.writeHead(200,{'Content-Type':type}).end(content);
    }catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  const entry='http://127.0.0.1:'+server.address().port;
  try{
    browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
    const each=async(name,fn,options={})=>await t.test(name,async()=>{
      const p=await browser.newPage(options);
      p.setDefaultTimeout(2600);
      // No external destinations are opened by a fixture.
      if(options.javaScriptEnabled!==false)await p.route('**/*',r=>r.request().url().startsWith(entry+'/')?r.continue():r.abort());
      try{await fn(p);}finally{await p.close();}
    });
    await each('JS off: all three guide areas retain labelled content and no dead tabs',async p=>{
      for(const [url,count] of [['/',3],['/download/',2],['/3.0/',4]]){
        await p.goto(entry+url);
        const group=p.locator('[data-tabs]');
        assert.equal(await group.locator('[data-panel]:visible').count(),count);
        assert.equal(await group.getByRole('tab').count(),0);
        const labels=await group.locator('[data-panel]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label')));
        assert.ok(labels.every(Boolean));
      }
    },{javaScriptEnabled:false});
    await each('text-only panel is next in keyboard order, not skipped',async p=>{
      await p.goto(entry+'/download/');
      const tab=p.getByRole('tab',{name:'Android'});
      await p.getByRole('tab',{name:'Windows'}).focus();
      await p.keyboard.press('ArrowRight');
      assert.equal(await tab.getAttribute('aria-selected'),'true');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'install-platform-panel-1');
      assert.equal(await p.locator('#install-platform-panel-1').evaluate(x=>getComputedStyle(x).outlineStyle),'solid');
      await p.keyboard.press('Shift+Tab');
      assert.equal(await tab.evaluate(x=>x===document.activeElement),true);
    },{viewport:{width:320,height:640},colorScheme:'dark'});
    await each('an explicit install shortcut enters its panel; arrows replace only the existing guide hash',async p=>{
      await p.goto(entry+'/download/');
      await p.locator('a[href="#install-platform-panel-1"]').press('Enter');
      await p.waitForFunction(()=>document.activeElement.id==='install-platform-panel-1');
      assert.equal(new URL(p.url()).hash,'#install-platform-panel-1');
      const length=await p.evaluate(()=>history.length);
      await p.keyboard.press('Shift+Tab');
      await p.keyboard.press('Home');
      assert.equal(new URL(p.url()).hash,'#install-platform-panel-0');
      assert.equal(await p.evaluate(()=>history.length),length);
      assert.equal(await p.getByRole('tab',{name:'Windows'}).getAttribute('aria-selected'),'true');
    });
    await each('history restrictions do not block keyboard selection or focus',async p=>{
      await p.addInitScript(()=>{history.replaceState=()=>{throw new Error('fixture: history unavailable');};});
      await p.goto(entry+'/download/#install-platform-panel-1');
      await p.getByRole('tab',{name:'Android'}).focus();
      await p.keyboard.press('Home');
      assert.equal(await p.getByRole('tab',{name:'Windows'}).evaluate(x=>x===document.activeElement),true);
      assert.equal(await p.locator('#install-platform-panel-0').isVisible(),true);
      assert.equal(await p.locator('#install-platform-panel-1').isVisible(),false);
    });
    await each('permalinks and tab choices follow stable ids even if panels are reordered',async p=>{
      await p.goto(entry+'/download/?reordered#install-platform-panel-1');
      assert.equal(await p.getByRole('tab',{name:'Android'}).getAttribute('aria-selected'),'true');
      assert.equal(await p.locator('#install-platform-panel-1').isVisible(),true);
      await p.getByRole('tab',{name:'Windows'}).click();
      assert.equal(await p.locator('#install-platform-panel-0').isVisible(),true);
      assert.equal(await p.locator('#install-platform-panel-1').isVisible(),false);
      assert.equal(new URL(p.url()).hash,'#install-platform-panel-0');
    });
    await each('incomplete pairing degrades to readable static sections, not a broken set of choices',async p=>{
      await p.goto(entry+'/download/?incomplete');
      const group=p.locator('[data-tabs]');
      assert.equal(await group.locator('[data-panel]:visible').count(),2);
      assert.equal(await group.getByRole('tab').count(),0);
    });
    await each('plain topic arrow selection has no surprise URL change and the narrow tab strip fits',async p=>{
      await p.goto(entry+'/3.0/');
      await p.getByRole('tab',{name:'安装',exact:true}).focus();
      await p.keyboard.press('End');
      assert.equal(new URL(p.url()).hash,'');
      assert.equal(await p.getByRole('tab',{name:'异常恢复'}).getAttribute('aria-selected'),'true');
      assert.ok(await p.locator('[data-tabs]').evaluate(group=>group.scrollWidth<=group.clientWidth));
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'topic-journey-panel-3');
    },{viewport:{width:320,height:620}});
  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
});
