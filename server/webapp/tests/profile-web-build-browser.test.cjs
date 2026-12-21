'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT || path.join(__dirname,'..'));
const origin='https://ordinary-web-build.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('ordinary Web profile distinguishes the actually loaded web build from installed client releases',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const asset=JSON.parse(await fs.readFile(path.join(root,'ASSETS.json'),'utf8')).files['app.js'];
  const build=asset.match(/^app-([a-f0-9]{8})\.js$/)[1];
  for(const [width,unlabelled,storage] of [[390,false,'writable'],[1280,true,'writable'],[390,false,'quota'],[390,false,'denied'],[390,false,'slow-denied'],[1280,false,'slow-success']]) await t.test(width+'px '+storage,async()=>{
    const page=await browser.newPage({viewport:{width,height:800},colorScheme:storage==='denied'?'dark':'light'});
    page.setDefaultTimeout(2200);
    if(storage.startsWith('slow-')) await page.clock.install();
    await page.addInitScript(storage=>{
      const read=Storage.prototype.getItem,write=Storage.prototype.setItem;
      Storage.prototype.getItem=function(key){
        if(key==='qf-theme'&&storage==='denied')throw new DOMException('Not available','SecurityError');
        return read.call(this,key);
      };
      Storage.prototype.setItem=function(key,value){
        if(key==='qf-theme'&&storage!=='writable')throw new DOMException('Not saved','QuotaExceededError');
        return write.call(this,key,value);
      };
      window.copyWrites=0;
      window.copyValues=[];
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{
        window.copyWrites++;
        window.copyValues.push(value);
        if(storage==='denied')throw new Error('clipboard denied');
        if(storage==='quota')return new Promise(resolve=>{window.finishBuildCopy=resolve;});
        if(storage.startsWith('slow-'))return new Promise((resolve,reject)=>{
          window.finishBuildCopy=()=>storage==='slow-denied'?reject(new Error('Late denial')):resolve();
        });
      }}});
    },storage);
    const releases=[],errors=[],requests=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url()),p=u.pathname;
      if(u.origin!==origin)return route.abort();
      requests.push(p);
      if(req.method()!=='GET')return route.fulfill({status:405,json:{ok:false}});
      if(p==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,webBy:'paid',maskedKey:'FIXTURE-PREVIEW-ONLY',keyId:'FIXTURE-ID-ONLY',decision:{allow:true,code:'OK'}}});
      if(p==='/home/api/stats')return route.fulfill({json:{ok:true,user:'fixture',displayName:'普通用户夹具',devices:[],isAdmin:false}});
      if(p==='/license/api/transfers')return route.fulfill({json:{ok:true,incoming:[]}});
      if(p==='/release.json'){
        releases.push(req.method());
        return route.fulfill({json:JSON.parse(await fs.readFile(path.join(__dirname,'../../meshcentral/public/release.json'),'utf8'))});
      }
      const file=path.resolve(root,'.'+(p==='/app-without-build-marker.js'?'/'+asset:p));
      if(!file.startsWith(root+path.sep)||!types[path.extname(file)])return route.fulfill({status:404,body:''});
      try{
        const body=unlabelled&&p==='/index.html'?(await fs.readFile(file,'utf8')).replace(asset,'app-without-build-marker.js'):await fs.readFile(file);
        return await route.fulfill({body,contentType:types[path.extname(file)]});
      }catch{return route.fulfill({status:404,body:''});}
    });
    try{
      await page.goto(origin+'/index.html#home');
      await page.locator('#homeSec').waitFor();
      await page.waitForFunction(()=>S.license?.username==='fixture'&&S.stats?.user==='fixture');
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await page.evaluate(()=>{location.hash='#profile';});
      const section=page.locator('#pfSec'), buildTitle=section.getByText('当前网页构建',{exact:true});
      const button=page.locator('#pf-release-check'), status=page.locator('#pf-release-status');
      await button.waitFor();
      assert.deepEqual(releases,[]);
      await buildTitle.waitFor();
      const line=buildTitle.locator('..');
      const before=await line.innerText();
      assert.match(before,unlabelled?/未读取/:new RegExp('标识：'+build));
      assert.match(before,/不是电脑或手机的安装版本/);
      const buildRecovery=/先保存输入并结束当前会话，再手动刷新一次。仍看不到就记录“未读取”/;
      if(unlabelled)assert.match(before,buildRecovery);
      else assert.doesNotMatch(before,buildRecovery);
      assert.doesNotMatch(before,/2\.4\.4|3\.0\.0|最新/);
      const theme=section.getByRole('switch',{name:'深色模式'});
      const initial=storage==='denied'?'dark':'light', next=initial==='dark'?'light':'dark';
      assert.equal(await page.locator('html').getAttribute('data-theme'),initial);
      await theme.press('Space');
      assert.equal(await page.locator('html').getAttribute('data-theme'),next);
      assert.equal(await theme.getAttribute('aria-checked'),String(next==='dark'));
      if(storage!=='writable'){
        await section.getByText('当前页面已切换；浏览器未保存，刷新后可能恢复。',{exact:true}).waitFor();
        await page.emulateMedia({colorScheme:initial});
        assert.equal(await page.locator('html').getAttribute('data-theme'),next);
      }else assert.equal(await page.evaluate(()=>localStorage.getItem('qf-theme')),next);
      await theme.press('Space');
      assert.equal(await page.locator('html').getAttribute('data-theme'),initial);
      assert.equal(await theme.getAttribute('aria-checked'),String(initial==='dark'));
      await page.evaluate(mode=>window.dispatchEvent(new CustomEvent('qf-theme-state',{detail:{resolved:mode,mode}})),next);
      assert.equal(await theme.isDisabled(),true);
      assert.equal(await page.locator('html').getAttribute('data-theme'),next);
      await page.evaluate(mode=>window.dispatchEvent(new CustomEvent('qf-theme-state',{detail:{resolved:mode,mode:'system'}})),initial);
      assert.equal(await theme.isDisabled(),false);
      assert.equal(await page.locator('html').getAttribute('data-theme'),initial);
      const selectBuild=section.getByRole('button',{name:'选取网页构建标识',exact:true});
      const picker=section.locator('#pf-web-build-picker');
      const field=section.locator('#pf-web-build-value');
      assert.equal(await picker.isVisible(),false);
      if(unlabelled){
        assert.equal(await selectBuild.count(),0);
        assert.equal(await section.getByRole('button',{name:'选取当前网页构建',exact:true}).count(),0);
        assert.equal(await section.getByRole('button',{name:'复制网页构建标识',exact:true}).count(),0);
      }else{
        await selectBuild.waitFor();
        await selectBuild.press('Enter');
        const close=section.getByRole('button',{name:'收起网页构建标识',exact:true});
        assert.equal(await close.getAttribute('aria-expanded'),'true');
        assert.ok(await field.evaluate(el=>document.activeElement===el&&el.readOnly));
        assert.equal(await field.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),build);
        assert.equal(await section.getByText('只包含这次加载的网页构建标识，不含账号或设备编号。',{exact:true}).isVisible(),true);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await field.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,isComposing:true})));
        assert.equal(await picker.isVisible(),true);
        for(const keys of ['Control+Escape','Alt+Escape','Shift+Escape','Meta+Escape']){
          await field.press(keys);
          assert.equal(await picker.isVisible(),true,keys+' must not close this panel');
        }
        await field.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,repeat:true})));
        assert.equal(await picker.isVisible(),true);
        await field.press('Escape');
        assert.equal(await picker.isVisible(),false);
        assert.ok(await selectBuild.evaluate(el=>document.activeElement===el));
        await selectBuild.press('Enter');
        await page.keyboard.press('Shift+Tab');
        assert.ok(await close.evaluate(el=>document.activeElement===el));
        await page.keyboard.press('Enter');
        assert.equal(await picker.isVisible(),false);
        assert.equal(await selectBuild.getAttribute('aria-expanded'),'false');
        assert.ok(await selectBuild.evaluate(el=>document.activeElement===el));
        assert.equal(await page.evaluate(()=>window.copyWrites),0);
        await selectBuild.press('Enter');
        const copy=section.getByRole('button',{name:'复制网页构建标识',exact:true});
        const inlineClose=picker.getByRole('button',{name:'关闭构建标识详情',exact:true});
        assert.equal(await inlineClose.count(),1);
        assert.ok((await inlineClose.boundingBox()).height>=44);
        await page.keyboard.press('Tab');
        assert.ok(await copy.evaluate(el=>el===document.activeElement));
        await page.keyboard.press('Tab');
        assert.ok(await inlineClose.evaluate(el=>el===document.activeElement));
        await page.keyboard.press('Enter');
        assert.equal(await picker.isVisible(),false);
        assert.ok(await selectBuild.evaluate(el=>el===document.activeElement));
        assert.equal(await page.evaluate(()=>window.copyWrites),0);
        await selectBuild.press('Enter');
        const copyStatus=section.locator('#pf-web-build-copy-status');
        assert.equal(await copy.count(),1,'missing explicit copy action for the loaded build');
        await copy.press('Enter');
        if(storage==='quota'){
          await copyStatus.getByText(/正在等待/).waitFor();
          await copy.press('Enter');
          assert.equal(await page.evaluate(()=>window.copyWrites),1);
          await inlineClose.press('Enter');
          assert.equal(await picker.isVisible(),false);
          await selectBuild.press('Enter');
          await page.evaluate(()=>window.finishBuildCopy());
          await page.waitForFunction(()=>!document.getElementById('pf-web-build-copy').hasAttribute('aria-disabled'));
          assert.equal(await copyStatus.textContent(),'');
          assert.ok(await field.evaluate(el=>el===document.activeElement));
        }else if(storage.startsWith('slow-')){
          await copyStatus.getByText(/正在等待/).waitFor();
          await page.clock.fastForward(5200);
          await copyStatus.getByText(/尚未收到复制确认/).waitFor();
          assert.equal(await copy.getAttribute('aria-disabled'),'true');
          await copy.press('Enter');
          assert.equal(await page.evaluate(()=>window.copyWrites),1);
          await page.evaluate(()=>window.finishBuildCopy());
          await page.waitForFunction(()=>!document.getElementById('pf-web-build-copy').hasAttribute('aria-disabled'));
          assert.equal(await copyStatus.textContent(),storage==='slow-success'?'已复制网页构建标识。':'未能复制，可手动复制上面的标识。');
          assert.ok(await copy.evaluate(el=>el===document.activeElement));
          await page.keyboard.press('Shift+Tab');
          assert.ok(await field.evaluate(el=>el===document.activeElement));
          assert.equal(await field.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),build);
        }else if(storage==='denied'){
          await copyStatus.getByText(/未能复制/).waitFor();
          assert.ok(await field.evaluate(el=>el===document.activeElement&&el.selectionEnd===el.value.length));
        }else await copyStatus.getByText('已复制网页构建标识。',{exact:true}).waitFor();
        assert.deepEqual(await page.evaluate(()=>window.copyValues),[build]);
      }
      assert.equal(await page.evaluate(()=>window.copyWrites),unlabelled?0:1);
      if(storage==='writable'){
        const diag=page.locator('details.lic-diag');
        await diag.locator('summary').press('Enter');
        assert.match(await diag.innerText(),/不含账号、许可 ID、密钥或硬件指纹/);
        const diagnostic=diag.getByRole('button',{name:'复制最小诊断摘要',exact:true});
        const before=await page.evaluate(()=>window.copyValues.length);
        await diagnostic.press('Enter');
        await page.waitForFunction(n=>window.copyValues.length===n+1,before);
        const summary=await page.evaluate(()=>window.copyValues.at(-1));
        assert.equal(summary,'网页构建：'+(unlabelled?'未读取':build)+'\n网页开通记录：已标记开通');
        assert.doesNotMatch(summary,/FIXTURE|密钥|许可 ID|设备|指纹/);
        assert.ok(await diagnostic.evaluate(el=>document.activeElement===el));
        assert.deepEqual(releases,[]);
      }
      await button.press('Enter');
      await status.getByText(/Android：2\.4\.4/).waitFor();
      assert.equal(await line.innerText(),before);
      assert.deepEqual(releases,['GET']);
      assert.equal(requests.filter(p=>p==='/ASSETS.json'||p==='/version.json').length,0);
      if(unlabelled){
        const copies=await page.evaluate(()=>window.copyWrites);
        await page.locator('#pfSec [data-action="feedback"]').press('Enter');
        const feedback=page.locator('#qfFeedbackStatus');
        await feedback.waitFor();
        assert.match(await feedback.innerText(),/当前网页构建标识：未读取/);
        assert.match(await feedback.innerText(),/不要用官网发布版本替代/);
        assert.equal(await feedback.locator('input').count(),0);
        assert.equal(await page.evaluate(()=>window.copyWrites),copies);
        assert.deepEqual(releases,['GET']);
      }
      assert.deepEqual(errors,[]);
    }finally{await page.close();}
  });
});
