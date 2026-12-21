'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://ordinary-login-layout.invalid';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('ordinary sign-in help stays operable on a narrow screen with doubled text',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const asset=JSON.parse(await fs.readFile(path.join(root,'ASSETS.json'),'utf8')).files['app.js'];
  for(const [width,colorScheme,unlabelled] of [[195,'light',false],[320,'dark',false],[195,'dark',true]])await t.test(width+' '+colorScheme+(unlabelled?' without build mark':''),async()=>{
    const p=await browser.newPage({viewport:{width,height:660},colorScheme,reducedMotion:'reduce'});
    t.after(()=>p.close());
    p.setDefaultTimeout(2500);
    const external=[],writes=[],errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',async r=>{
      const u=new URL(r.request().url());
      if(u.origin!==origin){external.push(u.href);return r.abort();}
      if(r.request().method()!=='GET'){writes.push(u.pathname);return r.abort();}
      if(u.pathname==='/license/api/me')return r.fulfill({status:401,json:{ok:false,code:'SIGN_IN_REQUIRED'}});
      const f=path.resolve(root,'.'+(u.pathname==='/app-without-build-marker.js'?'/'+asset:u.pathname));
      if(!f.startsWith(root+path.sep)||!mime[path.extname(f)])return r.fulfill({status:404});
      try{
        const body=unlabelled&&u.pathname==='/index.html'?(await fs.readFile(f,'utf8')).replace(asset,'app-without-build-marker.js'):await fs.readFile(f);
        return await r.fulfill({body,contentType:mime[path.extname(f)]});
      }
      catch{return r.fulfill({status:404});}
    });
    await p.goto(origin+'/index.html');
    await p.locator('#loginForm').waitFor();
    // Scale text rather than using a high-density device emulation.
    await p.addStyleTag({content:'#authRoot .kf-btn,#authRoot .kf-btn small,#authRoot .authlinks a,#authRoot .auth-feedback,#authRoot #auth-public-addresses,#authRoot #auth-web-build,#authRoot #auth-web-build button{font-size:28px!important}'});
    const help=p.locator('#authRoot [data-act="go-support"]');
    const guide=p.getByRole('link',{name:'查看账号恢复说明',exact:true});
    const feedback=p.getByRole('link',{name:'查看官方反馈说明',exact:true});
    assert.ok(await guide.isVisible());
    assert.ok(await feedback.isVisible());
    assert.match(await p.locator('#auth-feedback-note').innerText(),/截图非必需.*另存处理后的副本.*重新打开.*不要发送原图/s);
    assert.match(await p.locator('#auth-feedback-note').innerText(),/公开论坛不能代替私密反馈；不要发账号、订单凭证或完整密钥。/);
    assert.match(await p.locator('#auth-feedback-note').innerText(),/无法确认截图已脱敏时，改用文字描述，不附图。/);
    const checklist=p.getByRole('link',{name:'查看反馈资料与脱敏清单',exact:true});
    assert.equal(await checklist.count(),1,'guest login must expose the checklist directly');
    assert.equal(await checklist.getAttribute('href'),'https://qfremote.top/help/#feedback-privacy-checklist');
    assert.equal(await checklist.getAttribute('target'),'_blank');
    assert.match(await checklist.getAttribute('rel'),/noreferrer/);
    await feedback.focus();
    await p.keyboard.press('Tab');
    assert.ok(await checklist.evaluate(el=>el===document.activeElement));

    const shape=await help.evaluate(el=>({
      room:el.clientWidth, rendered:el.scrollWidth, height:el.getBoundingClientRect().height,
      page:document.documentElement.scrollWidth,
      overlaps:(()=>{
        const text=el.querySelector('small'), glyph=el.querySelector('.chev');
        if(!text||!glyph)return true;
        const r=text.getBoundingClientRect(),b=glyph.getBoundingClientRect();
        return r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom;
      })(),
    }));
    assert.ok(shape.rendered<=shape.room,JSON.stringify(shape));
    assert.equal(shape.page,width);
    assert.ok(shape.height>=44);
    assert.equal(shape.overlaps,false);
    await guide.focus();
    await p.keyboard.press('Tab');
    const apiPreview=p.getByText('在本页阅读 API 通用预览',{exact:true});
    assert.ok(await apiPreview.evaluate(el=>el===document.activeElement));
    await p.keyboard.press('Tab');
    assert.ok(await help.evaluate(el=>el===document.activeElement));
    assert.match(await feedback.getAttribute('aria-describedby'),/auth-feedback-note/);
    const manual=p.locator('#auth-public-addresses');
    const summary=manual.locator('summary');
    assert.equal(await summary.count(),1);
    assert.equal(await manual.getByRole('textbox').count(),0);
    await summary.press('Enter');
    assert.ok((await summary.boundingBox()).height>=44);
    for(const [label,url] of [
      ['官网账号恢复说明地址',await guide.getAttribute('href')],
      ['官网反馈说明地址',await feedback.getAttribute('href')],
      ['官网反馈脱敏清单地址',await checklist.getAttribute('href')],
    ]){
      const field=manual.getByRole('textbox',{name:label,exact:true});
      await p.keyboard.press('Tab');
      assert.ok(await field.evaluate(el=>el.readOnly&&el===document.activeElement));
      assert.equal(await field.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),url);
    }
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
    const addressClose=manual.getByRole('button',{name:'收起官网帮助地址',exact:true});
    assert.equal(await addressClose.count(),1,'guest support addresses need a close control after the last address');
    assert.ok((await addressClose.boundingBox()).height>=44);
    await p.keyboard.press('Tab');
    assert.ok(await addressClose.evaluate(el=>el===document.activeElement));
    await p.keyboard.press('Enter');
    assert.ok(await summary.evaluate(el=>el===document.activeElement));
    assert.equal(await manual.getByRole('textbox').count(),0);
    assert.equal(await addressClose.count(),0);
    const build=p.locator('#auth-web-build');
    const buildSummary=build.locator('summary'), close=build.getByRole('button',{name:'收起网页构建标识',exact:true});
    const field=build.getByRole('textbox',{name:'当前网页构建标识',exact:true});
    await p.locator('#li-user').fill('fixture');
    assert.equal(await close.count(),0);
    await buildSummary.press('Enter');
    assert.equal(await close.count(),1,'guest needs an explicit way to dismiss the build panel');
    assert.ok((await close.boundingBox()).height>=44);
    if(unlabelled){
      assert.match(await build.innerText(),/未读取/);
      assert.equal(await field.count(),0);
    }else{
      await p.keyboard.press('Tab');
      assert.ok(await field.evaluate(el=>el===document.activeElement&&el.readOnly));
    }
    await p.keyboard.press('Tab');
    assert.ok(await close.evaluate(el=>el===document.activeElement));
    await p.keyboard.press('Enter');
    assert.ok(await buildSummary.evaluate(el=>el===document.activeElement));
    assert.equal(await close.count(),0);
    assert.equal(await p.locator('#li-user').inputValue(),'fixture');
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
    assert.equal(p.context().pages().length,1);
    assert.deepEqual(writes,[]);
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
  });
});
