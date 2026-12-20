'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WEB_ROOT||path.join(__dirname,'..'));
const origin='https://ordinary-guest-status.invalid';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

test('guest query preserves the active form and retains keyboard focus after its response',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const width of [320,1280])await t.test(width+'px',async()=>{
    const p=await browser.newPage({viewport:{width,height:690}});
    p.setDefaultTimeout(2700);
    let release,posts=0;
    let replyStatus=503;
    const unexpected=[],errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',async r=>{
      const u=new URL(r.request().url()),method=r.request().method();
      if(u.origin!==origin){unexpected.push(u.origin);return r.abort();}
      if(u.pathname==='/license/api/status/query'&&method==='POST'){
        posts++;
        await new Promise(resolve=>{release=resolve;});
        return r.fulfill({status:replyStatus,json:replyStatus===200?{ok:true}:replyStatus===429?{ok:false,msg:'请稍后重试。'}:{ok:false}});
      }
      if(method!=='GET'){unexpected.push(method+' '+u.pathname);return r.abort();}
      if(u.pathname==='/license/api/me')return r.fulfill({status:401,json:{ok:false,code:'SIGN_IN_REQUIRED'}});
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep)||!mime[path.extname(f)])return r.fulfill({status:404});
      try{return await r.fulfill({body:await fs.readFile(f),contentType:mime[path.extname(f)]});}
      catch{return r.fulfill({status:404});}
    });
    try{
      await p.goto(origin+'/index.html');
      const query=p.getByRole('button',{name:'查询密钥',exact:true});
      const account=p.locator('#sq-user'), password=p.locator('#sq-pass');
      const result=p.locator('#sq-out'), submit=p.locator('#sq-btn');
      const active=locator=>locator.evaluate(el=>el===document.activeElement);
      await query.press('Enter');
      assert.equal(await active(account),true);
      await account.fill('Example100');
      await query.press('Enter');
      assert.equal(await account.inputValue(),'Example100','active form draft must not be replaced');
      assert.equal(await active(account),true);
      assert.equal(posts,0);
      await password.fill('dummy-input-only');
      await submit.press('Enter');
      await p.waitForFunction(()=>document.getElementById('sq-btn')?.disabled);
      assert.equal(await password.inputValue(),'');
      await query.press('Enter');
      assert.equal(await active(result),true);
      assert.equal(await result.textContent(),'正在查询…');
      assert.equal(await submit.isDisabled(),true);
      for(let i=0;i<20&&!release;i++)await new Promise(resolve=>setTimeout(resolve,15));
      assert.ok(release);
      assert.equal(posts,1);
      release(); release=null;
      await result.filter({hasText:'查询服务暂时不可用'}).waitFor();
      await query.press('Enter');
      assert.equal(await active(result),true);
      assert.match(await result.textContent(),/账号仍保留在本页/);
      assert.equal(await account.inputValue(),'Example100');
      assert.equal(await password.inputValue(),'');
      assert.equal(posts,1);
      await p.getByRole('button',{name:'关闭密钥查询'}).press('Enter');
      assert.equal(await active(query),true);
      assert.equal(await account.count(),0);
      await query.press('Enter');
      assert.equal(await account.inputValue(),'');
      assert.equal(await result.textContent(),'');
      // A completed response should not leave a keyboard user at the page body.
      for(const [reply,focusMode] of [[200,'submit'],[401,'submit'],[429,'submit'],[200,'external'],[401,'field']]){
        replyStatus=reply;
        await account.fill('Example100');
        await password.fill('dummy-input-only');
        await (focusMode==='field'?password:submit).press('Enter');
        await p.waitForFunction(()=>document.getElementById('sq-btn').disabled);
        assert.equal(await password.inputValue(),'');
        const recovery=p.getByRole('link',{name:'查看账号恢复说明',exact:true});
        if(focusMode==='external')await recovery.focus();
        for(let i=0;i<20&&!release;i++)await new Promise(resolve=>setTimeout(resolve,15));
        assert.ok(release);
        release(); release=null;
        await p.waitForFunction(()=>!document.getElementById('sq-btn').disabled);
        const destination=focusMode==='external'?recovery:
          (focusMode==='field'||reply===401)?password:result;
        assert.equal(await active(destination),true,reply+' '+focusMode+' lost keyboard position');
        if(reply===401)assert.match(await result.textContent(),/查询失败/);
        else if(reply===429)assert.match(await result.textContent(),/请稍后重试/);
        else assert.notEqual(await result.textContent(),'正在查询…');
      }
      assert.equal(posts,6);
      assert.ok(await p.locator('#shellRoot').isHidden());
      assert.deepEqual(unexpected,[]);
      assert.deepEqual(errors,[]);
    }finally{release?.();await p.close();}
  });
});
