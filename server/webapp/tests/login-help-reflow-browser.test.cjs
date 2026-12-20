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
  for(const [width,colorScheme] of [[195,'light'],[320,'dark']])await t.test(width+' '+colorScheme,async()=>{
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
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep)||!mime[path.extname(f)])return r.fulfill({status:404});
      try{return await r.fulfill({body:await fs.readFile(f),contentType:mime[path.extname(f)]});}
      catch{return r.fulfill({status:404});}
    });
    await p.goto(origin+'/index.html');
    await p.locator('#loginForm').waitFor();
    // Scale text rather than using a high-density device emulation.
    await p.addStyleTag({content:'#authRoot .kf-btn,#authRoot .kf-btn small,#authRoot .authlinks a,#authRoot .auth-feedback{font-size:28px!important}'});
    const help=p.locator('#authRoot [data-act="go-support"]');
    const guide=p.getByRole('link',{name:'查看账号恢复说明',exact:true});
    const feedback=p.getByRole('link',{name:'查看官方反馈说明',exact:true});
    assert.ok(await guide.isVisible());
    assert.ok(await feedback.isVisible());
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
    assert.ok(await help.evaluate(el=>el===document.activeElement));
    assert.match(await feedback.getAttribute('aria-describedby'),/auth-feedback-note/);
    assert.deepEqual(writes,[]);
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
  });
});
