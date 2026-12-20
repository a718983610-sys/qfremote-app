'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WINDOWS_ROOT||path.join(__dirname,'..'));
const origin='https://windows-installed-version.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('Windows reads the local app version only on request, independently of the device directory',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const mode of ['valid','format-invalid','bridge-missing','older-shell','repeat-read','timeout-late','long-visible','copy-rejected','copy-late-reread','copy-late-close','old-markup'])await t.test(mode,async()=>{
    const p=await browser.newPage({viewport:{width:mode==='older-shell'?960:mode==='long-visible'?195:320,height:610}});
    p.setDefaultTimeout(1800);
    const known=['valid','repeat-read','long-visible','copy-rejected','copy-late-reread','copy-late-close','old-markup'].includes(mode);
    const renderedVersion=mode==='long-visible'?'12345.12345.12345-'+ 'r'.repeat(36)+'+'+'b'.repeat(36):'3.8.1-preview.2';
    const external=[],faults=[];
    if(mode==='timeout-late')await p.clock.install();
    p.on('pageerror',e=>faults.push(e.message));
    await p.addInitScript(({mode,renderedVersion})=>{
      window.calls={list:0,version:0,view:0,writes:0};
      Object.defineProperty(navigator,'clipboard',{value:{
        writeText:async value=>{
          calls.writes++;
          window.lastCopiedAddress=value;
          if(mode==='copy-rejected')throw new Error('clipboard refused');
          if(mode.startsWith('copy-late-'))return new Promise(resolve=>{window.finishCopy=resolve;});
        },
      }});
      if(mode==='bridge-missing')return;
      window.qfrProduct={
        list:async()=>{calls.list++;return {state:'unavailable'};},
        stop:async()=>({state:'stopped'}),
        view:async()=>{calls.view++;return {state:'unavailable'};},
        onReset:()=>{},
      };
      if(mode!=='older-shell')qfrProduct.installedVersion=async()=>{
        calls.version++;
        if(mode==='timeout-late'&&calls.version===1){
          return new Promise(resolve=>{window.finishLate=()=>resolve('9.9.9');});
        }
        if(mode==='timeout-late')return '3.8.1-preview.2';
        if(mode==='repeat-read'&&calls.version===2){
          return new Promise(resolve=>{window.finishRead=()=>resolve(null);});
        }
        if(mode==='copy-late-reread'&&calls.version===2)return '3.8.2';
        return ['valid','repeat-read','long-visible','copy-rejected','copy-late-reread','copy-late-close','old-markup'].includes(mode)?renderedVersion:'未验证版本';
      };
    },{mode,renderedVersion});
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET'){external.push(u.href);return route.abort();}
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{
        let body=await fs.readFile(f);
        if(mode==='old-markup'&&u.pathname==='/product-desktop.html'){
          body=body.toString().replace(/<button type="button" data-help-copy>复制本机版本<\/button>\s*<p role="status" data-help-copy-status><\/p>/,'');
        }
        return await route.fulfill({body,contentType:types[path.extname(f)]});
      }
      catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await p.goto(origin+'/product-desktop.html');
      await p.locator('#bridge-help').waitFor();
      const button=p.locator('#installed-version-check');
      const result=p.locator('#installed-version-status');
      const selected=p.locator('#installed-version-select');
      const returnNav=p.getByRole('navigation',{name:'本机安装版本相关指引'});
      const returnWithoutVersion=async({update=false}={})=>{
        assert.equal(await selected.isVisible(),false);
        assert.equal(await returnNav.count(),1,'missing guide return when installed version is unavailable');
        const back=returnNav.getByRole('link',{name:update?'返回 Windows 更新失败排查':'返回反馈准备说明',exact:true});
        assert.ok((await back.boundingBox()).height>=44);
        const callsBefore=await p.evaluate(()=>JSON.stringify(calls));
        await p.keyboard.press('Tab');
        if(update)await p.keyboard.press('Tab');
        assert.ok(await back.evaluate(el=>el===document.activeElement));
        if(mode==='format-invalid'&&process.env.QFR_VERSION_FALLBACK_SHOT)
          await p.screenshot({path:process.env.QFR_VERSION_FALLBACK_SHOT});
        await p.keyboard.press('Enter');
        const id=update?'windows-update-title':'official-feedback-note';
        await p.waitForURL(u=>u.hash==='#'+id);
        await p.waitForFunction(id=>document.activeElement.id===id,id);
        assert.equal(await p.evaluate(()=>JSON.stringify(calls)),callsBefore);
        const close=returnNav.getByRole('button',{name:'收起版本提示',exact:true});
        assert.equal(await close.count(),1,'version failure needs a way to dismiss its status');
        assert.ok((await close.boundingBox()).height>=44);
        await button.focus();
        await p.keyboard.press('Tab');
        await p.keyboard.press('Tab');
        await p.keyboard.press('Tab');
        assert.ok(await close.evaluate(el=>el===document.activeElement));
        await p.keyboard.press('Enter');
        assert.ok(await button.evaluate(el=>el===document.activeElement));
        assert.equal(await result.innerText(),'');
        assert.equal(await button.innerText(),'查看本机安装版本');
        assert.equal(await returnNav.isVisible(),false);
        assert.equal(await selected.inputValue(),'');
        assert.equal(await p.evaluate(()=>JSON.stringify(calls)),callsBefore,'dismissing does not read version, copy or open a session');
      };
      await button.waitFor();
      assert.equal(await result.innerText(),'');
      assert.equal(await selected.isVisible(),false);
      assert.equal(await p.evaluate(()=>calls.version),0);
      const guide=p.locator('#windows-removal-help');
      const summary=guide.locator('summary');
      if(mode==='valid'){
        assert.ok((await summary.boundingBox()).height>=44,'uninstall disclosure needs a 44px target');
        await summary.focus();
        assert.equal(await summary.evaluate(el=>getComputedStyle(el).outlineStyle),'solid');
      }
      await guide.locator('summary').press('Enter',{timeout:1300});
      const address=guide.getByRole('textbox');
      await address.focus();
      assert.equal(await address.inputValue(),'https://qfremote.top/download/#before-uninstall-windows');
      assert.equal(await address.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),await address.inputValue());
      assert.equal(await p.evaluate(()=>calls.writes),0);
      if(mode==='valid'){
        await guide.getByRole('button',{name:'复制 Windows 卸载前指引地址'}).press('Enter');
        await guide.getByRole('status').getByText('已复制官方地址。',{exact:true}).waitFor();
        assert.equal(await p.evaluate(()=>lastCopiedAddress),await address.inputValue());
        assert.equal(await p.evaluate(()=>calls.version),0);
      }
      await guide.locator('summary').press('Enter');
      if(['valid','format-invalid','timeout-late'].includes(mode)){
        const update=p.locator('#windows-update-help');
        const updateTitle=update.locator('summary');
        await updateTitle.press('Enter');
        const updateJump=update.getByRole('link',{name:'跳到本机版本按钮',exact:true});
        assert.equal(await updateJump.count(),1,'update help must lead to the installed version button');
        const updateStart=await p.evaluate(()=>JSON.stringify(calls));
        await updateJump.press('Enter');
        await p.waitForURL(u=>u.hash==='#installed-version-check');
        assert.ok(await button.evaluate(el=>document.activeElement===el));
        assert.equal(await p.evaluate(()=>JSON.stringify(calls)),updateStart);
        if(mode==='valid')await updateTitle.press('Enter');
      }
      if(mode==='valid'||mode==='bridge-missing'){
        const feedback=p.locator('#official-feedback');
        await feedback.locator('summary').press('Enter');
        const jump=feedback.getByRole('link',{name:'跳到本机版本按钮',exact:true});
        const before=await p.evaluate(()=>JSON.stringify(calls));
        await jump.press('Enter',{timeout:1000});
        await p.waitForURL(u=>u.hash==='#installed-version-check');
        await p.waitForFunction(()=>document.activeElement.id==='installed-version-check');
        assert.equal(await p.evaluate(()=>JSON.stringify(calls)),before,'navigation must not read, view or copy');
        assert.equal(await result.innerText(),'');
      }
      await button.press('Enter');
      if(mode==='timeout-late'){
        await result.getByText('正在读取本机安装版本…',{exact:true}).waitFor();
        await p.clock.fastForward(5200);
        await result.getByText('读取本机安装版本超时。可重新读取。',{exact:true}).waitFor();
        assert.equal(await button.innerText(),'重新读取本机安装版本','timeout must give the visible control its promised retry label');
        await p.getByRole('button',{name:'重新读取本机安装版本',exact:true}).press('Enter');
        await result.getByText('本机安装版本：3.8.1-preview.2。',{exact:true}).waitFor();
        assert.equal(await button.innerText(),'查看本机安装版本');
        await p.evaluate(()=>window.finishLate());
        await p.waitForFunction(()=>document.getElementById('installed-version-select').value.includes('3.8.1-preview.2'));
        assert.doesNotMatch(await result.innerText(),/9\.9\.9/);
        assert.equal(await p.evaluate(()=>calls.version),2);
        assert.deepEqual(external,[]);
        return;
      }
      await result.getByText(known?'本机安装版本：'+renderedVersion+'。':'本机安装版本：未读取。',{exact:true}).waitFor();
      assert.equal(await button.innerText(),mode==='format-invalid'?'重新读取本机安装版本':'查看本机安装版本');
      assert.ok(await button.evaluate(el=>document.activeElement===el));
      if(known){
        await selected.waitFor();
        assert.equal(await returnNav.getByRole('button',{name:'收起版本提示',exact:true}).count(),0,'known versions retain a single close action');
        await p.keyboard.press('Tab');
        assert.ok(await selected.evaluate(el=>document.activeElement===el&&el.readOnly));
        assert.equal(await selected.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),
          'QFRemote Windows 本机安装版本：'+renderedVersion);
        if(mode==='valid'){
          const backToUpdate=returnNav.getByRole('link',{name:'返回 Windows 更新失败排查',exact:true});
          const before=await p.evaluate(()=>JSON.stringify(calls));
          await backToUpdate.press('Enter');
          await p.waitForURL(u=>u.hash==='#windows-update-title');
          assert.equal(await p.evaluate(()=>document.activeElement.id),'windows-update-title');
          assert.equal(await p.evaluate(()=>JSON.stringify(calls)),before);
          await selected.focus();
        }
        const label=p.getByText('只含本机安装版本，不含账号、设备编号或日志。',{exact:true});
        assert.equal(await label.isVisible(),true);
        if(['valid','copy-rejected','copy-late-reread','copy-late-close'].includes(mode)){
          const copy=p.getByRole('button',{name:'复制本机版本',exact:true});
          const note=p.locator('#installed-version-copy').getByRole('status');
          assert.equal(await copy.count(),1,'no explicit version-only copy action');
          const before=await p.evaluate(()=>calls.writes);
          await copy.press('Enter');
          if(mode==='copy-late-reread'){
            await note.getByText(/正在复制/).waitFor();
            await button.press('Enter');
            await result.getByText('本机安装版本：3.8.2。',{exact:true}).waitFor();
            assert.equal(await selected.inputValue(),'QFRemote Windows 本机安装版本：3.8.2');
            assert.equal(await copy.getAttribute('aria-disabled'),'true');
            await p.evaluate(()=>window.finishCopy());
            await p.waitForFunction(()=>!document.querySelector('#installed-version-copy button').hasAttribute('aria-disabled'));
            assert.equal(await note.innerText(),'');
          }else if(mode==='copy-late-close'){
            await note.getByText(/正在复制/).waitFor();
            const close=p.getByRole('button',{name:'收起本机版本',exact:true});
            assert.equal(await close.count(),1);
            assert.ok((await close.boundingBox()).height>=44);
            await p.keyboard.press('Tab');
            assert.ok(await close.evaluate(el=>el===document.activeElement));
            await p.keyboard.press('Enter');
            assert.ok(await button.evaluate(el=>el===document.activeElement));
            assert.equal(await selected.isVisible(),false);
            assert.equal(await selected.inputValue(),'');
            assert.equal(await result.innerText(),'');
            assert.equal(await p.evaluate(()=>calls.version),1);
            await button.press('Enter');
            await selected.waitFor();
            assert.equal(await copy.getAttribute('aria-disabled'),'true');
            await p.evaluate(()=>window.finishCopy());
            await p.waitForFunction(()=>!document.querySelector('#installed-version-copy [data-help-copy]').hasAttribute('aria-disabled'));
            assert.equal(await note.innerText(),'');
            assert.ok(await button.evaluate(el=>el===document.activeElement));
          }else if(mode==='copy-rejected'){
            await note.getByText(/未能复制/).waitFor();
            assert.equal(await selected.evaluate(el=>document.activeElement===el&&el.selectionEnd===el.value.length),true);
          }else{
            await note.getByText('已复制本机版本。',{exact:true}).waitFor();
            assert.equal(await p.evaluate(()=>lastCopiedAddress),'QFRemote Windows 本机安装版本：'+renderedVersion);
            const back=p.getByRole('link',{name:'返回反馈准备说明',exact:true});
            const beforeReturn=await p.evaluate(()=>JSON.stringify(calls));
            await back.press('Enter',{timeout:1000});
            await p.waitForURL(u=>u.hash==='#official-feedback-note');
            await p.waitForFunction(()=>document.activeElement.id==='official-feedback-note');
            assert.equal(await p.evaluate(()=>JSON.stringify(calls)),beforeReturn);
          }
          assert.equal(await p.evaluate(()=>calls.writes),before+1);
        }

      }else{
        assert.equal(await selected.isVisible(),false);
        if(['format-invalid','bridge-missing','older-shell'].includes(mode))
          await returnWithoutVersion({update:mode==='format-invalid'});
      }
      if(mode==='old-markup')assert.equal(await p.getByRole('button',{name:'复制本机版本',exact:true}).count(),0);
      if(mode==='long-visible'){
        await result.evaluate(el=>{el.style.fontSize='28px';});
        assert.match(await result.innerText(),/12345/);
        const box=await result.evaluate(el=>{
          const css=getComputedStyle(el),r=el.getBoundingClientRect();
          return {width:r.width,height:r.height,clipped:css.clipPath!=='none'||el.scrollWidth>el.clientWidth,inside:r.right<=innerWidth};
        });
        assert.ok(box.width>=48&&box.height>=44&&box.inside&&!box.clipped,JSON.stringify(box));
        assert.equal(await selected.inputValue(),'QFRemote Windows 本机安装版本：'+renderedVersion);
      }
      if(mode==='repeat-read'){
        await button.press('Enter');
        await result.getByText('正在读取本机安装版本…',{exact:true}).waitFor();
        assert.equal(await selected.isVisible(),false);
        assert.equal(await selected.inputValue(),'');
        await p.evaluate(()=>window.finishRead());
        await result.getByText('本机安装版本：未读取。',{exact:true}).waitFor();
        assert.equal(await selected.isVisible(),false);
      }
      assert.deepEqual(await p.evaluate(()=>calls),{
        list:mode==='bridge-missing'?0:1,
        version:['repeat-read','copy-late-reread','copy-late-close'].includes(mode)?2:['valid','format-invalid','long-visible','copy-rejected','old-markup'].includes(mode)?1:0,
        view:0,writes:mode==='valid'?2:['copy-rejected','copy-late-reread','copy-late-close'].includes(mode)?1:0
      });
      assert.equal(await p.locator('canvas').isVisible(),false);
      assert.equal(await p.locator('#bridge-help').isVisible(),true);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.deepEqual(external,[]);
      assert.deepEqual(faults,[]);
    }finally{await p.close();}
  });
});
