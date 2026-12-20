'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://color-role-review.invalid';

test('the shipped styles keep ordinary avatar surfaces neutral and gold limited to Pro',async t=>{
  const assets=JSON.parse(await fs.readFile(path.join(root,'ASSETS.json'),'utf8')).files;
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [theme,viewport] of [['light',{width:320,height:600}],['dark',{width:1280,height:720}]])await t.test(theme,async()=>{
    const page=await browser.newPage({viewport,reducedMotion:'reduce'});
    t.after(()=>page.close());
    const outbound=[];
    await page.route('**/*',async r=>{
      const u=new URL(r.request().url());
      if(u.origin!==origin){outbound.push(u.href);return r.abort();}
      if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:
        '<!doctype html><html data-theme="'+theme+'" data-pro-icon="standard"><meta name="viewport" content="width=device-width">'+
        ['qf-tokens.css','app.css'].map(x=>'<link rel="stylesheet" href="/'+assets[x]+'">').join('')+
        '<body><span id="normal" class="qfr-avatar-mark" style="--av-size:28px"></span>'+
        '<span id="fallback" class="qfr-avatar-mark"></span>'+
        '<details class="membership-info" open><summary>普通与 <span class="qf-pro-type">Pro</span> 权益对比</summary></details></body></html>'});
      const file=Object.values(assets).find(x=>'/'+x===u.pathname&&x.endsWith('.css'));
      return file?r.fulfill({contentType:'text/css',body:await fs.readFile(path.join(root,file))}):r.abort();
    });
    await page.goto(origin);
    const get=()=>page.evaluate(()=>{
      const css=s=>getComputedStyle(document.querySelector(s));
      return {avatar:css('#normal').backgroundColor, size:css('#normal').width,
        fallback:css('#fallback').width, ink:css('.qf-pro-type').color,
        gradient:css('.qf-pro-type').backgroundImage, motion:css('.qf-pro-type').animationName};
    });
    const normal=await get();
    assert.equal(normal.avatar,theme==='light'?'rgb(238, 238, 238)':'rgb(41, 41, 41)');
    assert.equal(normal.size,'28px');
    assert.equal(normal.fallback,'38px');
    assert.equal(normal.gradient,'none');
    assert.match(normal.ink,/rgb\((\d+), \1, \1\)/);
    await page.evaluate(()=>document.documentElement.dataset.proIcon='pro');
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('#normal')).backgroundColor==='rgb(37, 37, 37)',null,{timeout:1500});
    const pro=await get();
    assert.equal(pro.avatar,'rgb(37, 37, 37)');
    assert.match(pro.gradient,theme==='light'?/rgb\(112, 68, 25\)/:/rgb\(236, 200, 126\)/);
    assert.equal(pro.motion,'none');
    await page.emulateMedia({forcedColors:'active'});
    assert.equal((await get()).gradient,'none');
    await page.emulateMedia({forcedColors:'none'});
    await page.evaluate(()=>document.documentElement.dataset.proIcon='standard');
    await page.waitForFunction(expected=>getComputedStyle(document.querySelector('#normal')).backgroundColor===expected,normal.avatar,{timeout:1500});
    assert.deepEqual(await get(),normal);
    assert.deepEqual(outbound,[]);
  });
});
