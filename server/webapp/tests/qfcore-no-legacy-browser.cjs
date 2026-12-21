'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {test}=require('node:test'),{chromium}=require('playwright');
const web=process.env.QFR_WEB_ROOT||path.join(__dirname,'..'),origin='https://no-legacy.invalid';
test('3.0 stays on QFCore, keeps utility navigation, and retires old session bookmarks',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROMIUM,args:['--no-sandbox']});t.after(()=>b.close());
 for(const [width,height,theme] of [[390,800,'dark'],[1280,780,'light']])await t.test(theme,async()=>{
  const p=await b.newPage({viewport:{width,height},colorScheme:theme});p.setDefaultTimeout(4000);try{
   const old=[],errors=[],directory=[],unsafeFileOps=[];
   const viewRequests=[];
   let releaseFirst, receivedFirst, settledFirst, emptyInbox=false;
   const first=new Promise(resolve=>{releaseFirst=resolve;});
   const firstReceived=new Promise(resolve=>{receivedFirst=resolve;});
   const firstSettled=new Promise(resolve=>{settledFirst=resolve;});
   p.on('pageerror',e=>errors.push(e.message));
   p.on('websocket',s=>old.push(s.url()));
   await p.routeWebSocket('**/*',s=>s.close());
   await p.addInitScript(()=>localStorage.setItem('qf-console-cache', JSON.stringify({user:'fixture',displayName:'fixture'})));
   await p.route('**/*',r=>{
    const u=new URL(r.request().url());
    if(u.origin!==origin)return r.abort();
    if(/ashx|console-engine|\/lock\/devices|\/api\/device\//.test(u.pathname)){old.push(u.pathname);return r.abort();}
    if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(web,'index.html'),'utf8').replace('data-qfr-session-engine="qfcore"','data-qfr-session-engine="legacy"')});
    if(u.pathname==='/license/api/me')return r.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
    if(u.pathname==='/license/api/qfcore/directory'){
     directory.push(r.request().method());return r.fulfill({headers:{'cache-control':'no-store','content-type':'application/json'},json:{ok:true,schema:'qfr.product-session.v1',devices:[{id:'PC-A',name:'工作室电脑（演示）',platform:'Windows',online:true,busy:false}],nextAfter:null}});
    }
    if(u.pathname==='/license/api/qfcore/session'||u.pathname==='/license/api/qfcore/view'){
     viewRequests.push([r.request().method(),u.pathname]);
     const isFirst=viewRequests.length===1;
     if(isFirst)receivedFirst();
     const held=isFirst?first:Promise.resolve();
     return held.then(()=>r.fulfill({status:503,json:{ok:false,code:'UNAVAILABLE'}})).catch(()=>{}).finally(()=>{if(isFirst)settledFirst();});
    }
    if(u.pathname==='/license/api/files/audit')return r.fulfill({json:{ok:true,audit:[]}});
    if(u.pathname==='/license/api/files/sent')return r.fulfill({json:{ok:true,files:[]}});
    if(u.pathname==='/license/api/recordings')return r.fulfill({json:{ok:true,recordings:[]}});
    if(u.pathname==='/license/api/files/inbox')return r.fulfill({json:{ok:true,files:emptyInbox?[]:[{id:'file-invite',filename:'qf-invite-PC-A.json',fromNode:'PC-A'},{id:'normal-file',filename:'演示文件.txt',size:20,expiresAt:Date.now()+3600000}]}});
    if(u.pathname.includes('/file-invite/')){unsafeFileOps.push(u.pathname);return r.fulfill({status:404,json:{ok:false}});}
    if(u.pathname==='/home/api/stats')return r.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
    const file=path.resolve(web,'.'+u.pathname);
    if(file.startsWith(path.resolve(web)+path.sep)&&fs.statSync(file,{throwIfNoEntry:false})?.isFile())return r.fulfill({path:file});
    return r.fulfill({status:404,json:{ok:false}});
   });
   await p.goto(origin+'/#session/PC-A');
   await p.getByRole('button',{name:'打开我的设备'}).waitFor({timeout:3000});
   await p.getByRole('button',{name:'打开我的设备'}).click();
   await p.getByRole('heading',{name:'我的设备'}).waitFor();
   const view=p.getByRole('button',{name:/查看实时画面/}); await view.waitFor({timeout:5000});
   assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   assert.equal(await p.locator('#qfProductCanvas').isVisible(),false);
   if(process.env.QFR_SCREENS)await p.screenshot({path:path.join(process.env.QFR_SCREENS,theme+'.png')});
   await view.focus();
   await p.keyboard.press('Enter');
   const cancel=p.getByRole('button',{name:'取消查看',exact:true});
   const status=p.locator('#qfProductStatus');
   try {
    await cancel.waitFor();
    let timer;
    try {
     await Promise.race([firstReceived,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('initial QFCore view preflight never reached the fixture')),3000);})]);
    } finally { clearTimeout(timer); }
    await p.waitForFunction(()=>document.activeElement===document.querySelector('#qfProductStop'));
    assert.equal(await cancel.evaluate(el=>document.activeElement===el),true,'keyboard focus must reach Cancel');
    await p.keyboard.press('Enter');
    await status.getByText(/已取消查看/).waitFor();
    assert.match(await status.innerText(),/不会撤销设备授权.*不会自动重新连接/);
    assert.equal(await p.locator('#qfProductCanvas').isVisible(),false);
    assert.equal(await view.evaluate(el=>document.activeElement===el),true,'Cancel must return focus to its opener');
   } finally { releaseFirst(); }
   await firstSettled;
   assert.deepEqual(viewRequests,[['POST','/license/api/qfcore/view']],'a late response after cancellation must not retry');
   assert.match(await status.innerText(),/已取消查看/);
   await view.click();
   await status.getByText(/没有打开画面|未收到实时首帧/).waitFor();
   assert.match(await status.innerText(),/不会自动重试.*手动重新选择该设备/);
   assert.deepEqual(viewRequests,[['POST','/license/api/qfcore/view'],['POST','/license/api/qfcore/view']],'only explicit actions may request a view');
   assert.equal(await p.locator('#qfProductCanvas').isVisible(),false);
   assert.equal(await p.locator('iframe').count(),0);
   await p.evaluate(()=>location.hash='#files');
   await p.getByRole('heading',{name:'我的文件',exact:true}).waitFor();
   await p.getByText('旧会话邀请暂不能在 3.0 打开。',{exact:true}).waitFor({timeout:2500});
   await p.getByText('演示文件.txt',{exact:true}).waitFor();
   assert.equal(await p.getByRole('button',{name:'打开会话',exact:true}).count(),0);
   assert.equal(await p.locator('[data-dl="normal-file"]').count(),1);
   const channel=await p.context().newCDPSession(p);
   await channel.send('DOM.enable');await channel.send('CSS.enable');
   const {root}=await channel.send('DOM.getDocument');
   const {nodeId}=await channel.send('DOM.querySelector',{nodeId:root.nodeId,selector:'.file-title h1'});
   const rendered=await channel.send('CSS.getPlatformFontsForNode',{nodeId});
   const headingStyle=await p.locator('.file-title h1').evaluate(el=>{
    const cs=getComputedStyle(el);return {size:cs.fontSize,leading:cs.lineHeight,weight:cs.fontWeight};
   });
   assert.ok(rendered.fonts.some(f=>f.glyphCount>0));
   assert.deepEqual(headingStyle,{size:'26px',leading:'34px',weight:'700'});
   console.log(JSON.stringify({theme,width,fonts:rendered.fonts.map(f=>f.familyName),title:headingStyle}));
   await channel.detach();
   await p.getByRole('heading',{name:'操作记录',exact:true}).waitFor();
   await p.getByRole('button',{name:'下载 演示文件.txt'}).focus();
   assert.ok(await p.getByRole('button',{name:'下载 演示文件.txt'}).evaluate(el=>getComputedStyle(el).outlineWidth==='2px'));
   if(process.env.QFR_SCREENS)await p.screenshot({path:path.join(process.env.QFR_SCREENS,'files-'+theme+'.png')});
   await p.getByRole('button',{name:'查看已授权设备',exact:true}).click();
   await p.getByRole('heading',{name:'我的设备',exact:true}).waitFor();
   assert.deepEqual(unsafeFileOps,[]);
   emptyInbox=true;
   await p.evaluate(()=>location.hash='#files');
   await p.getByText('暂无待接收文件',{exact:true}).waitFor();
   assert.equal(await p.locator('button[data-dl]').count(),0);
   if(process.env.QFR_SCREENS)await p.screenshot({path:path.join(process.env.QFR_SCREENS,'files-empty-'+theme+'.png')});
   await p.getByRole('button',{name:'查看已授权设备',exact:true}).click();
   await p.getByRole('heading',{name:'我的设备',exact:true}).waitFor();
   const avatar=p.locator('#acctChip .qfr-avatar-mark');
   const mark=avatar.locator('img');
   for(const pro of [false,true]){
    const expected=pro?'icon-pro-core-1024.png':'icon-standard-core-1024.png';
    await p.evaluate(pro=>window.dispatchEvent(new CustomEvent('qf:entitlement',{detail:{proActive:pro,proUntil:Date.now()+60000}})),pro);
    await mark.evaluate(async el=>el.decode());
    await p.waitForFunction(name=>document.querySelector('#acctChip .qfr-avatar-mark img').currentSrc.endsWith(name),expected);
    assert.deepEqual(await mark.evaluate(el=>[el.naturalWidth,el.naturalHeight,getComputedStyle(el).objectPosition,getComputedStyle(el).transform,getComputedStyle(el).objectFit]),[1024,1024,'50% 50%','none','contain']);
    const actual=await avatar.screenshot();
    await avatar.evaluate(async(wrapper,name)=>{
      const old=wrapper.querySelector('img'), reference=new Image(28,28);
      reference.id='independent-asset-reference';
      reference.src='assets/theme/'+name;reference.alt='';
      Object.assign(reference.style,{display:'block',width:'28px',height:'28px',objectFit:'contain',objectPosition:'center',padding:'0',margin:'0',border:'0',transform:'none',filter:'none'});
      await reference.decode();
      wrapper.replaceChild(reference,old);
      window.restoreAvatarMaster=()=>{wrapper.replaceChild(old,reference);delete window.restoreAvatarMaster;};
    },expected);
    const reference=await avatar.screenshot();
    await p.evaluate(()=>window.restoreAvatarMaster());
    assert.ok(actual.equals(reference),'avatar differs from a centered, unmodified master at same coordinates');
    if(process.env.QFR_SCREENS)await avatar.screenshot({path:path.join(process.env.QFR_SCREENS,'avatar-'+theme+(pro?'-pro':'-standard')+'.png')});
   }

   assert.deepEqual(old,[]);assert.ok(directory.every(method=>method==='POST')&&directory.length>=1);
   assert.deepEqual(errors,[]);
  }finally{await p.close();}
 });
});
