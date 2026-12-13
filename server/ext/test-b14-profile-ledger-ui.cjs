'use strict';
// Actual admin page and GET handler, with local temporary data and no network.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../webapp/tests')]}));
const {createProfileCore}=require('./profile-core');
const {adminPageHtml}=require('./page');
const endpoint='/admin/api/profile-appeals';
const src=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
const start=src.indexOf("if (req.method === 'GET' && p === '"+endpoint+"') {");
assert.ok(start>=0);
const body=src.slice(start,src.indexOf('\n      }',start)+8);
const actualGet=new Function('req','p','res','profileCore','sendJson',body);

test('admin distinguishes unreadable review records from a verified empty queue',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qf-profile-admin-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const html=adminPageHtml();
  const independent=html.includes('data-view="profileAppeals"');
  const origin='https://fixture.invalid';
  const b=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined});
  try{
    for(const phase of ['damaged','restored']){
      const file=path.join(dir,'profile-mod.json');
      const bytes=phase==='damaged'?'{"seq":12,"items":[':'{"seq":0,"items":[]}';
      fs.writeFileSync(file,bytes);
      const core=createProfileCore({dataDir:dir});
      const p=await b.newPage();
      const actions=[];
      try{
        await p.route('**/*',async r=>{
          const url=new URL(r.request().url());
          if(url.origin!==origin)return r.abort();
          if(url.pathname==='/admin')return r.fulfill({body:html,contentType:'text/html'});
          if(url.pathname===endpoint){
            const out=actualGet({method:'GET'},endpoint,{},core,(_,status,json)=>({status,json}));
            actions.push(out.status);
            return r.fulfill(out);
          }
          return r.fulfill({status:503,json:{ok:false}});
        });
        await p.goto(origin+'/admin#'+(independent?'profileAppeals':'payOrders'));
        const box=await p.waitForFunction(independent=>{
          const status=document.querySelector(independent?'#profileState':'#profileAppeals')?.textContent||'';
          return /台账暂不可用|暂时无法确认|现在没有待审/.test(status)?status:false;
        },independent,{timeout:4000});
        const status=await box.jsonValue();
        if(phase==='damaged'){
          assert.match(status,/台账暂不可用|暂时无法确认/);
          assert.doesNotMatch(status,/现在没有待审/);
          assert.ok(actions.includes(503));
        }else{
          assert.match(status,/现在没有待审/);
          assert.ok(actions.includes(200));
        }
        assert.equal(await p.locator('#profileAppeals [data-pmappeal-act]').count(),0);
        assert.equal(fs.readFileSync(file,'utf8'),bytes);
      }finally{await p.close();}
    }
  }finally{await b.close();}
});
