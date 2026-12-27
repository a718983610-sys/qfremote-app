'use strict';
const path=require('node:path'), fs=require('node:fs'),assert=require('node:assert/strict');
const {test}=require('node:test'),{chromium}=require('playwright');
const base=path.join(__dirname,'..'),files=require('../ASSETS.json').files;
const css=['qf-tokens.css','app.css','session.css'].map(k=>fs.readFileSync(path.join(base,files[k]),'utf8'));
test('read-only product controls fit narrow view and retain 44px targets',async t=>{
 const b=await chromium.launch({executablePath:process.env.QF_CHROMIUM,args:['--no-sandbox']});t.after(()=>b.close());
 for(const [width,height,theme] of [[280,520,'dark'],[700,330,'light']]){
  await t.test(theme,async()=>{
   const p=await b.newPage({viewport:{width,height},colorScheme:theme});try{
    await p.route(/^https?:/,r=>r.abort());
    await p.setContent('<!doctype html><html data-theme="'+theme+'"><main style="padding:12px"><section class="card" id="qfProductDirectory"><p role="status">正在核对授权并等待首帧…</p><div class="dev"><span class="devtx"><b>工作室远程电脑</b><small>Windows · DEV-EXAMPLE-0001</small></span><span class="pill ok">在线</span><span class="ops"><button class="btn sm ghost">查看实时画面（只读）</button></span></div><div class="flex-row mt-10"><button class="btn sm ghost">刷新目录</button><button class="btn sm ghost">下一页</button></div></section></main></html>');
    for (const content of css) await p.addStyleTag({content});
    for(const btn of await p.getByRole('button').all()){
      const box=await btn.boundingBox();
      // Sub-pixel layout: a 44px min-height box can report 43.99999 when the
      // element sits under a fractional offset/zoom (observed 43.99999237 in
      // light theme at 700px). CSS still guarantees 44px; compare with the
      // usual 0.5px tolerance instead of failing on float noise.
      assert.ok(box.height>=44-0.5,'touch target shorter than 44px: '+box.height);
      assert.ok(box.x>=0&&box.x+box.width<=width+0.5,'button overflows viewport');
    }
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    if(process.env.QFR_SCREENS)await p.screenshot({path:path.join(process.env.QFR_SCREENS,'web-'+theme+'.png')});
   }finally{await p.close();}
  });
 }
});
