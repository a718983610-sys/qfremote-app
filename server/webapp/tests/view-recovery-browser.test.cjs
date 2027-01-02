'use strict';
// Real Chromium, local directory replies and synthetic fetch streams. No host is contacted.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const origin='https://reconnect.invalid';

test('only a painted same-device read-only stream can resume',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const mode of ['page-two','segment-end','stream-lost','offline-backoff','directory-timeout','manual-stop','denied','missing-device','missing-proof']){
    await t.test(mode,async()=>{
      const page=await browser.newPage({viewport:{width:390,height:820}});
      page.setDefaultTimeout(6500);
      const queries=[],errors=[];
      page.on('pageerror',err=>errors.push(err.message));
      await page.addInitScript(mode=>{
        let online=true,visible='visible';
        Object.defineProperty(navigator,'onLine',{get:()=>online});
        Object.defineProperty(document,'visibilityState',{get:()=>visible});
        window.network=value=>{online=value;dispatchEvent(new Event(value?'online':'offline'));};
        window.visible=value=>{visible=value?'visible':'hidden';document.dispatchEvent(new Event('visibilitychange'));};
        window.views=[];
        const nativeFetch=window.fetch.bind(window);
        window.fetch=async(url,options)=>{
          if(new URL(url,location.origin).pathname!=='/license/api/qfcore/view')return nativeFetch(url,options);
          const headers=new Headers(options.headers);
          window.views.push({device:JSON.parse(options.body).deviceId,page:headers.get('x-qfr-view-page'),
            proof:headers.get('x-qfr-view-continuity')});
          const stream=new ReadableStream({start(ctrl){
            const bytes=new Uint8Array(24);
            bytes.set([81,70,86,49]);bytes[11]=1;bytes[15]=1;bytes[19]=1;
            bytes.set([17,42,window.views.length,255],20);
            ctrl.enqueue(bytes);
            window.interrupt=()=>mode==='stream-lost'?ctrl.error(new TypeError('Network error')):ctrl.close();
            options.signal.addEventListener('abort',()=>{try{ctrl.close();}catch{}},{once:true});
          }});
          const res=new Response(stream,{headers:{
            'Content-Type':'application/vnd.qfr.view-rgba.v1','Cache-Control':'no-store',
            'Cross-Origin-Resource-Policy':'same-origin',
            ...(mode==='missing-proof'?{}:{'X-QFR-View-Continuity':String(window.views.length).repeat(64)}),
          }});
          Object.defineProperty(res,'url',{value:url});
          return res;
        };
      },mode);
      const target='DEV-32';
      const row=(id,online=true)=>({id,name:'Shared name',platform:'Windows',online,busy:false});
      await page.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin)return route.abort();
        if(u.pathname==='/license/api/me')return route.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
        if(u.pathname==='/home/api/stats')return route.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
        if(u.pathname==='/license/api/qfcore/directory'){
          const query=req.postDataJSON();
          queries.push(query);
          const headers={'cache-control':'no-store'};
          if(mode==='directory-timeout'&&queries.length===3)return route.abort();
          if(mode==='denied'&&queries.length===3)return route.fulfill({status:403,headers,json:{ok:false,code:'ACCESS_DENIED'}});
          const devices=query.after===undefined
            ? Array.from({length:32},(_,i)=>row('DEV-'+String(i).padStart(2,'0')))
            : [row(mode==='missing-device'&&queries.length>=3?'DEV-33':target,
              mode!=='offline-backoff'||queries.length!==3)];
          return route.fulfill({headers,json:{ok:true,schema:'qfr.product-session.v1',devices,nextAfter:devices.length===32?'DEV-31':null}});
        }
        if(req.method()!=='GET')return route.abort();
        const file=path.resolve(root,'.'+u.pathname);
        if(!file.startsWith(root+path.sep))return route.abort();
        try{return await route.fulfill({body:await fs.readFile(file),contentType:({
          '.html':'text/html; charset=utf-8','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css'
        })[path.extname(file)]});}catch{return route.abort();}
      });
      const canvas=page.locator('#qfProductCanvas'),stop=page.locator('#qfProductStop');
      const status=page.locator('#qfProductStatus');
      const pixels=()=>canvas.evaluate(el=>[...el.getContext('2d').getImageData(0,0,1,1).data]);
      try{
        await page.goto(origin+'/index.html#devices');
        await page.locator('#qfProductNext').click();
        await page.getByRole('button',{name:/查看实时画面.*DEV-32/}).click();
        await canvas.waitFor({state:'visible'});
        assert.deepEqual(await pixels(),[17,42,1,255]);
        const interrupted=['segment-end','stream-lost'].includes(mode);
        if(interrupted)await page.evaluate(()=>window.interrupt());
        else await page.evaluate(()=>window.network(false));
        await canvas.waitFor({state:'hidden'});
        assert.deepEqual(await pixels(),[0,0,0,0]);
        if(mode==='manual-stop')await stop.click();
        if(!interrupted)await page.evaluate(()=>window.network(true));
        if(mode==='denied'||mode==='missing-device'){
          await status.getByText(mode==='denied'?/不能读取设备目录/:/不在目录/).waitFor();
          await page.evaluate(()=>{window.network(false);window.network(true);});
          await page.locator('#qfProductNext').waitFor();
          assert.deepEqual(queries.at(-1),{});
        }else if(mode==='manual-stop'||mode==='missing-proof'){
          await page.locator('#qfProductNext').waitFor();
          assert.deepEqual(queries.at(-1),{});
        }else{
          if(mode==='offline-backoff'){
            await status.getByText(/自动接回原设备/).waitFor();
            await page.evaluate(()=>{window.visible(false);window.visible(true);});
          }
          await canvas.waitFor({state:'visible'});
          assert.deepEqual(await pixels(),[17,42,2,255]);
          assert.deepEqual(queries.slice(1),Array(['offline-backoff','directory-timeout'].includes(mode)?3:2).fill({after:'DEV-31'}));
          const views=await page.evaluate(()=>window.views);
          assert.equal(views.length,2);
          assert.equal(views[0].page,views[1].page);
          assert.equal(views[0].proof,null);
          assert.equal(views[1].proof,'1'.repeat(64));
          assert.deepEqual(views.map(v=>v.device),[target,target]);
          assert.equal(await page.getByRole('button',{name:/查看实时画面.*DEV-32/}).isDisabled(),true);
          await stop.click();
          return;
        }
        assert.equal(await canvas.isVisible(),false);
        assert.equal(await page.evaluate(()=>window.views.length),1);
      }finally{await page.close();assert.deepEqual(errors,[]);}
    });
  }
});
