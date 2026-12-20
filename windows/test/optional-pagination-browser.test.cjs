'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');

const root=path.resolve(process.env.QF_WINDOWS_ROOT||path.join(__dirname,'..'));
const origin='https://ordinary-directory.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};
test('a directory does not misrepresent what an older preload can show',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const releasePage=await fs.readFile(path.join(root,'../website/official/download/index.html'),'utf8');
  assert.match(releasePage,/<article[^>]+id="windows"/);
  for(const mode of ['first-page-without-next','empty-page-without-next','last-page-without-next','next-supported','verified-empty'])
    await t.test(mode,async()=>{
      const page=await browser.newPage({viewport:{width:mode==='empty-page-without-next'?320:420,height:480}});
      page.setDefaultTimeout(2100);
      const errors=[],external=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.addInitScript(mode=>{
        const seen=window.calls={list:0,page:0,view:0};
        const a={name:'已核对电脑',id:'DEMO-A',slot:'A',available:true,online:true,busy:false,platform:'Windows'};
        const b={...a,name:'第二台电脑',id:'DEMO-B',slot:'B'};
        window.qfrProduct={
          list:async()=>{
            seen.list++;
            return {state:'directory',more:!['last-page-without-next','verified-empty'].includes(mode),devices:(mode==='empty-page-without-next'||(mode==='verified-empty'&&seen.list===1))?[]:[a]};
          },
          onReset:()=>{},
          pull:async()=>({state:'ended'}),
          stop:async()=>({state:'stopped'}),
          view:async()=>{seen.view++;return {state:'unavailable'};},
        };
        if(mode==='next-supported')window.qfrProduct.next=async()=>{
          seen.page++;
          return {state:'directory',more:false,devices:[b]};
        };
      },mode);
      await page.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin||req.method()!=='GET'){external.push(u.pathname);return route.abort();}
        const filename=path.resolve(root,'.'+u.pathname);
        if(!filename.startsWith(root+path.sep))return route.abort();
        try{return await route.fulfill({body:await fs.readFile(filename),contentType:types[path.extname(filename)]});}
        catch{return route.fulfill({status:404,body:''});}
      });
      try{
        await page.goto(origin+'/product-desktop.html');
        const status=page.locator('#status'), detail=page.locator('#detail'), next=page.locator('#next'), refresh=page.locator('#refresh');
        await page.waitForFunction(()=>!document.getElementById('refresh').disabled);
        const guide=page.getByRole('textbox',{name:'官方接入指南地址'});
        const version=page.getByRole('textbox',{name:'Windows 官网版本地址'});
        if(mode==='verified-empty'){
          assert.equal(await version.isVisible(),false);
          assert.equal(await guide.isVisible(),true,'verified empty directory must provide the official first-device guide');
          assert.equal(await guide.inputValue(),'https://qfremote.top/help/#qfcore-guide');
          assert.equal(await page.getByText(/自助登记暂未开放/).isVisible(),true);
          assert.equal(await page.locator('#bridge-help-url').isVisible(),false);
          await page.keyboard.press('Tab');
          assert.equal(await refresh.evaluate(el=>el===document.activeElement),true);
          await page.keyboard.press('Tab');
          assert.equal(await guide.evaluate(el=>el===document.activeElement),true);
          await page.keyboard.press('Control+a');
          assert.equal(await guide.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),await guide.inputValue());
          await page.keyboard.press('Shift+Tab');
          await page.keyboard.press('Enter');
          await page.getByRole('button',{name:/只读查看 已核对电脑/}).waitFor();
          assert.equal(await guide.isVisible(),false);
          assert.deepEqual(await page.evaluate(()=>window.calls),{list:2,page:0,view:0});
        }else if(mode==='next-supported'){
          assert.equal(await version.isVisible(),false);
          assert.equal(await next.isVisible(),true);
          await next.press('Enter');
          await page.getByText('第二台电脑',{exact:true}).waitFor();
          assert.deepEqual(await page.evaluate(()=>window.calls),{list:1,page:1,view:0});
        }else{
          assert.equal(await guide.isVisible(),false,'partial or nonempty directory is not a verified first-device case');
          assert.equal(await next.isVisible(),false,'showing an unavailable next-page action is misleading');
          if(mode==='empty-page-without-next'){
            assert.match(await status.innerText(),/此页暂无可查看的设备/);
            assert.doesNotMatch(await detail.innerText(),/如已在电脑端登记/);
          }else{
            const row=page.getByRole('button',{name:/只读查看 已核对电脑/});
            assert.equal(await row.isEnabled(),true);
          }
          const hint=/当前版本无法加载更多设备/;
          if(mode==='last-page-without-next'){
            assert.doesNotMatch(await detail.innerText(),hint);
            assert.equal(await version.isVisible(),false);
          }else{
            assert.match(await detail.innerText(),hint);
            assert.equal(await version.isVisible(),true,'the version recommendation has no navigable address');
            assert.equal(await version.inputValue(),'https://qfremote.top/download/#windows');
            await refresh.focus();
            await page.keyboard.press('Tab');
            assert.equal(await version.evaluate(el=>el===document.activeElement),true);
            await page.keyboard.press('Control+a');
            assert.equal(await version.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),await version.inputValue());
            assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
          }
          await refresh.press('Enter');
          assert.deepEqual(await page.evaluate(()=>window.calls),{list:2,page:0,view:0});
        }
        assert.equal(await page.locator('canvas').isVisible(),false);
        assert.deepEqual(errors,[]);
        assert.deepEqual(external,[]);
      }finally{await page.close();}
    });
});
