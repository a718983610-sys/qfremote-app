'use strict';
// Optional local UI regression. Chromium, synthetic port and memory clipboard only.
const {chromium}=require('playwright'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'..'),asset=require('../ASSETS.json').files['app.js'];
const source=fs.readFileSync(path.join(root,asset),'utf8');
const helpers=source.slice(source.indexOf('function qfTouchClient'),source.indexOf('function renderProductDirectory'));
a.ok(helpers.startsWith('function qfTouchClient')&&helpers.includes('function qfAttachTouchControls'));
const origin='https://clipboard-ui-fixture.invalid';
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROMIUM,headless:true});
 try{
  for(const width of [390,1280]){
   for(const mode of ['copy-positive','copy-retired','copy-permission-change-after-write','paste-retired','paste-revoked']){
    const p=await b.newPage({viewport:{width,height:750}}),errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    try{
     await p.route('**/*',r=>r.request().url()===origin+'/' ?
       r.fulfill({contentType:'text/html',body:'<!doctype html><html><body><main id="panel"><canvas></canvas></main></body></html>'}) : r.abort());
     await p.goto(origin+'/');
     await p.addScriptTag({content:helpers+'\nwindow.helpers={qfTouchClient,qfAttachTouchControls};'});
     await p.evaluate(mode=>{
      const trace=window.trace={reads:0,writes:[],attempts:[]};
      const fixtures=window.fixtures={};
      let resolvePaste;
      Object.defineProperty(navigator,'clipboard',{value:{
       readText(){trace.reads++;return new Promise(resolve=>{resolvePaste=resolve;});},
       async writeText(text){trace.writes.push(text);if(mode==='copy-permission-change-after-write')await new Promise(resolve=>{fixtures.writeDone=resolve;});}
      }});
      window.releasePaste=()=>resolvePaste('old paste fixture');
      function mount(session){
       const panel=document.querySelector('main'),canvas=panel.querySelector('canvas');
       const scope={account:'fixture',device:session,session,revision:'r1'};
       let alive=true,grant=true;
       const port={
        permits:permission=>grant&&(permission==='clipboard:write-host'||permission==='clipboard:read-host'),
        begin:async action=>{trace.attempts.push([session,action]);return 'aaea40df-f262-46ac-b323-01a937178239';},
        finish:async(action,id)=>{
         const receipt={...scope,action,id,state:'applied',text:session+' clipboard fixture'};
         if(session==='old'&&action==='copy')
           return new Promise(r=>{fixtures.oldCopy=()=>r(receipt);});
         return receipt;
        }
       };
       const isCurrent=()=>alive;
       const touch=window.helpers.qfTouchClient(scope,port,isCurrent);
       const dispose=window.helpers.qfAttachTouchControls(canvas,panel,touch,isCurrent,(zh)=>zh);
       panel.dataset.session=session;
       return {retire(){alive=false;dispose();},revoke(){grant=false;}};
      }
      const old=mount('old');
      window.swap=()=>{old.retire();mount('new');};
      window.revoke=()=>old.revoke();
     },mode);
     const copy=mode.startsWith('copy');
     await p.getByRole('button',{name:copy?'复制电脑文本':'粘贴到电脑'}).click();
     await p.waitForFunction(copy?()=>typeof fixtures.oldCopy==='function':()=>trace.reads===1);
     const changedDuringWrite=mode==='copy-permission-change-after-write';
     if(changedDuringWrite){
       await p.evaluate(()=>fixtures.oldCopy());
       await p.waitForFunction(()=>typeof fixtures.writeDone==='function');
       await p.evaluate(()=>{window.revoke();fixtures.writeDone();});
     }
     if(mode.endsWith('retired'))await p.evaluate(()=>window.swap());
     if(mode.endsWith('revoked'))await p.evaluate(()=>window.revoke());
     const observed=await p.evaluate(async copy=>{
      if(copy)fixtures.oldCopy();else window.releasePaste();
      // Drain the pending Promise continuations before reading their effects.
      await new Promise(r=>setTimeout(r,0));
      return {...trace,session:document.querySelector('main').dataset.session,
              feedback:document.querySelector('main [role=status]').textContent};
     },copy);
     if(mode==='copy-positive'){
      a.deepEqual(observed.writes,['old clipboard fixture']);a.equal(observed.feedback,'宿主已确认');
     }else{
      a.deepEqual(observed.writes,changedDuringWrite?['old clipboard fixture']:[]);a.notEqual(observed.feedback,'宿主已确认');
     }
     a.deepEqual(observed.attempts,copy?[['old','copy']]:[]);
     a.equal(observed.reads,copy?0:1);
     if(mode.endsWith('retired')){
      a.equal(observed.session,'new');
      await p.getByRole('button',{name:'复制电脑文本'}).click();
      await p.waitForFunction(()=>trace.writes.includes('new clipboard fixture'));
      a.deepEqual(await p.evaluate(()=>trace.writes),['new clipboard fixture']);
     }
     a.deepEqual(errors,[]);
     console.log('PASS',width,mode);
    }finally{await p.close();}
   }
  }
 }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
