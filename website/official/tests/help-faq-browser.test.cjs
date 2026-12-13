'use strict';
// Run with Node's test runner and Playwright available on NODE_PATH.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
const publicRoot=path.resolve(__dirname,'..');

test('official help search and shortcuts',async t=>{
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const relative=url.pathname==='/help/'?'help/index.html':url.pathname.slice(1);
    const filename=path.resolve(publicRoot,relative);
    if(!filename.startsWith(publicRoot+path.sep)){res.writeHead(404).end();return;}
    try{
      const type={'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png','.svg':'image/svg+xml'}[path.extname(filename)]||'application/octet-stream';
      res.writeHead(200,{'Content-Type':type}).end(await fs.readFile(filename));
    }catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
    const entry='http://127.0.0.1:'+server.address().port+'/help/';
    const each=async(name,fn)=>await t.test(name,async()=>{
      const page=await browser.newPage();
      page.setDefaultTimeout(2500);
      try{await page.goto(entry);await fn(page);}
      finally{await page.close();}
    });
    await each('搜索有明确名称，分词可跨标题与正文，状态区给出实际条数',async p=>{
      const search=p.getByRole('searchbox',{name:'搜索常见问题'});
      await search.fill('  SHA-256　安装包  ',{timeout:2000});
      assert.deepEqual(await p.locator('#faq-list details:visible').evaluateAll(ns=>ns.map(n=>n.id)),['checksum']);
      assert.equal(await p.locator('#faq-feedback').textContent(),'找到 1 条相关问题。');
      assert.equal(await p.locator('#faq-feedback').getAttribute('role'),'status');
      const distance=await p.evaluate(()=>{
        const status=document.getElementById('faq-feedback').getBoundingClientRect();
        return document.getElementById('faq-list').getBoundingClientRect().top-status.bottom;
      });
      assert.ok(distance>=0&&distance<=32);
    });
    await each('零结果不冒充空 FAQ，键盘清空复原并将焦点留给搜索',async p=>{
      const search=p.locator('#faq-search');
      await search.fill('不存在的一项');
      assert.equal(await p.locator('#no-results').isVisible(),true);
      assert.equal(await p.locator('#faq-feedback').textContent(),'未找到相关问题。');
      await p.getByRole('button',{name:'清空搜索'}).press('Enter',{timeout:2000});
      assert.equal(await search.inputValue(),'');
      assert.equal(await p.locator('#faq-list details:visible').count(),8);
      assert.equal(await p.locator('#no-results').isVisible(),false);
      assert.equal(await p.evaluate(()=>document.activeElement.id),'faq-search');
    });
    await each('中文输入法尚未选字时保留已有结果，提交后才过滤',async p=>{
      const search=p.locator('#faq-search');
      await search.evaluate(el=>{
        el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
        el.value='lianjie';
        el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
      });
      assert.equal(await p.locator('#faq-list details:visible').count(),8);
      await search.evaluate(el=>{
        el.value='连接中断';
        el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
      });
      assert.deepEqual(await p.locator('#faq-list details:visible').evaluateAll(ns=>ns.map(n=>n.id)),['connection']);
    });
    await each('从窄屏搜索的零结果跳至现有深链，恢复列表且打开对应答案',async p=>{
      await p.setViewportSize({width:320,height:590});
      await p.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
      await p.addStyleTag({content:'.faq-tools{font-size:200%}'});
      await p.locator('#faq-search').fill('不存在的一项');
      const inputBox=await p.locator('#faq-search').boundingBox();
      assert.ok(inputBox&&inputBox.width>=44);
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const box=await p.getByRole('button',{name:'清空搜索'}).boundingBox({timeout:2000});
      assert.ok(box&&box.height>=44);
      await p.locator('.support-shortcuts a[href="#connection"]').click();
      await p.waitForFunction(()=>document.getElementById('connection').open,{},{timeout:2500});
      assert.equal(await p.locator('#faq-search').inputValue(),'');
      assert.equal(await p.locator('#faq-list details:visible').count(),8);
      assert.equal(await p.locator('#faq-feedback').textContent(),'已显示全部 8 条问题。');
    });
    await t.test('JS 关闭仍能浏览所有原生问答且不展示无效搜索',async()=>{
      const page=await browser.newPage({javaScriptEnabled:false});
      try{
        await page.goto(entry);
        assert.equal(await page.locator('#faq-search').isVisible(),false);
        assert.equal(await page.locator('#faq-list details:visible').count(),8);
        await page.locator('#connection summary').click();
        assert.equal(await page.locator('#connection p').isVisible(),true);
      }finally{await page.close();}
    });
  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
});
