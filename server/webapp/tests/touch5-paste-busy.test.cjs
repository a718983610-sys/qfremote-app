const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'..'),asset=require('../ASSETS.json').files['app.js'];
const s=fs.readFileSync(path.join(root,asset),'utf8');
const code=s.slice(s.indexOf('function qfTouchClient'),s.indexOf('function renderProductDirectory'));
function fixture(){
 let reads=0,allowed=true,alive=true, clipboard,release;const called=[],nodes=[];
 function node(){const handlers={};return {style:{},addEventListener:(k,v)=>handlers[k]=v,setAttribute(){},append(){},after(){},remove(){},click:()=>handlers.click()};}
 const scope={account:'a',device:'d',session:'s',revision:'r'};
 const c=vm.runInNewContext(code+'\n({qfTouchClient,qfAttachTouchControls})',{
   AbortController,performance,setTimeout,clearTimeout,setInterval,clearInterval,document:{createElement(){const n=node();nodes.push(n);return n;}},
   navigator:{clipboard:{readText(){reads++;return (reads===1?clipboard:null)??Promise.resolve('synthetic only');}}}
 });
 const gate=c.qfTouchClient(scope,{
  permits:k=>k==='input'||(allowed&&k==='clipboard:write-host'),
  begin:async action=>{called.push(action);return action==='key'?'00000001-0000-0000-0000-000000000000':'00000002-0000-0000-0000-000000000000';},
  finish:async(action,id)=>{if(action==='key')await new Promise(r=>release=r);return {...scope,action,id,state:'applied'};}
 },()=>alive);
 const dispose=c.qfAttachTouchControls(node(),node(),gate,()=>alive,(zh)=>zh);
 return {called,gate,dispose,reads:()=>reads,paste:()=>nodes.find(n=>n.textContent==='粘贴到电脑').click(),
  finish:()=>release(), clipboard:v=>clipboard=v, revoke:()=>allowed=false, close:()=>{alive=false;dispose();}};
}
test('pending action does not read local clipboard; after receipt authorized paste works',async()=>{
 const f=fixture();try{const operation=f.gate.perform('key',{});await Promise.resolve();await f.paste();
 assert.equal(f.reads(),0);f.finish();await operation;await f.paste();assert.equal(f.reads(),1);assert.deepEqual(f.called,['key','paste']);}finally{f.dispose();}
});
test('only one outstanding clipboard read; no send after permission changes during read',async()=>{
 const f=fixture();try{let done;f.clipboard(new Promise(r=>done=r));const read=f.paste();await f.paste();assert.equal(f.reads(),1);
 f.revoke();done('synthetic');await read;assert.deepEqual(f.called,[]);}finally{f.dispose();}
});
test('closed controls cannot read',async()=>{
 const f=fixture();f.close();await f.paste();assert.equal(f.reads(),0);
});
