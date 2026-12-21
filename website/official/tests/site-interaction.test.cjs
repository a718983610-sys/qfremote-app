// Run: node --test website/official/tests/site-interaction.test.cjs
// Minimal DOM contract fixture; real browser layout and navigation still need smoke tests.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const script=fs.readFileSync(path.join(__dirname,'../assets/site.js'),'utf8');
function fixture(mode='static',hash='',options={}){
  function target(extra={}){
    const listeners={};
    return {listeners,isConnected:true,hidden:false,open:false,parentElement:null,tagName:'DIV',textContent:'',
      addEventListener(type,fn){(listeners[type]??=[]).push(fn);},
      fire(type,event={}){for(const fn of listeners[type]??[])fn(event);},
      closest(){return null;},matches(){return false;},contains(){return false;},setAttribute(){},focus(){},
      scrollIntoView(){this.scrolled=(this.scrolled??0)+1;},...extra};
  }
  const outer=target({tagName:'DETAILS'});
  const install=target({tagName:'DETAILS',textContent:'安装 Windows',parentElement:outer});
  const keys=target({tagName:'DETAILS',textContent:'会员密钥'});
  for(const d of [install,keys])d.closest=sel=>sel==='#faq-list details'?d:null;
  const nested=target({parentElement:install,closest:sel=>sel==='#faq-list details'?install:null});
  const search=target({value:''}),empty=target({hidden:true}),menu=target({hidden:true});
  const ids={'faq-search':search,'no-results':empty,install,keys,nested,'mobile-menu':menu};
  if(options.noEmpty)delete ids['no-results'];
  const tabs=[0,1].map(i=>target({id:'tab-'+i,getAttribute:k=>k==='aria-controls'?'panel-'+i:null}));
  const panels=[0,1].map(i=>target({id:'panel-'+i,getAttribute:k=>k==='aria-labelledby'?'tab-'+i:null}));
  const rail=target({hidden:true,contains:node=>tabs.includes(node)});
  const panelChild=target({parentElement:panels[1]});
  panels[1].contains=node=>node===panelChild;
  ids['panel-0']=panels[0];ids['panel-1']=panels[1];ids['panel-child']=panelChild;
  const group=target({querySelector:sel=>sel==='[role="tablist"]'?rail:null,querySelectorAll:sel=>sel==='[data-tab]'?tabs:sel==='[data-panel]'?panels:[]});
  for(const panel of panels){
    panel.matches=sel=>sel==='[data-panel][role="tabpanel"]'&&options.tabs;
    panel.closest=sel=>sel==='[data-tabs]'?group:null;
  }
  const document=target({body:{dataset:{mode}},getElementById:id=>ids[id]??null,querySelector:()=>null,
    querySelectorAll:sel=>sel==='#faq-list details'?[install,keys]:sel==='[data-tabs]'&&options.tabs?[group]:[]});
  const window=target({scrollTo(){}});
  const location={hash,replace(value){this.replaced=value;}};
  vm.runInNewContext(script,{document,window,location,matchMedia:()=>target(),requestAnimationFrame:fn=>fn(),clearTimeout(){},setTimeout(){}});
  const change=value=>{location.hash=value;window.fire('hashchange');};
  const query=value=>{search.value=value;search.fire('input');};
  return {install,keys,outer,nested,search,empty,document,location,menu,change,query,tabs,panels,panelChild,group};
}
test('initial and subsequent anchors open nested details',()=>{
  const f=fixture('static','#nested');
  assert.equal(f.install.open,true);assert.equal(f.outer.open,true);assert.equal(f.nested.scrolled,1);
  f.change('#keys');assert.equal(f.keys.open,true);assert.equal(f.keys.scrolled,1);
  f.change('#main');assert.equal(f.keys.scrolled,1);
});
test('an anchor whose target is detached is not scrolled',()=>{
  const f=fixture();
  f.nested.isConnected=false;
  f.change('#nested');
  assert.equal(f.install.open,true);
  assert.equal(f.nested.scrolled,undefined);
  f.nested.isConnected=true;
  f.change('#nested');
  assert.equal(f.nested.scrolled,1);
});
test('explicit FAQ jump restores a filtered-out target and clears empty state',()=>{
  const f=fixture();f.query('不存在');assert.equal(f.install.hidden,true);assert.equal(f.empty.hidden,false);
  f.change('#install');assert.equal(f.search.value,'');assert.equal(f.install.hidden,false);
  assert.equal(f.keys.hidden,false);assert.equal(f.empty.hidden,true);assert.equal(f.install.open,true);
});
test('repeated current anchor restores hidden FAQ; unrelated visible jump retains search',()=>{
  const f=fixture('static','#install');f.query('会员');
  const target={closest:sel=>sel==='a[href^="#"]'?{hash:'#install',hasAttribute:()=>false}:null};
  f.document.fire('click',{target,button:0,ctrlKey:true});
  assert.equal(f.install.hidden,true);assert.equal(f.search.value,'会员');
  f.document.fire('click',{target,button:0});
  assert.equal(f.install.hidden,false);assert.equal(f.search.value,'');
  f.query('会员');f.change('#keys');assert.equal(f.search.value,'会员');
});
test('topic mode handles anchors and malformed fragments safely',()=>{
  const f=fixture('topic');f.change('#install');assert.equal(f.install.open,true);
  assert.doesNotThrow(()=>f.change('#%E0%A4%A'));
});
test('legacy route and incomplete optional DOM remain usable',()=>{
  const f=fixture('static','#/help#install',{noEmpty:true});
  assert.equal(f.location.replaced,'/help/#install');assert.doesNotThrow(()=>f.query('会员'));
  f.menu.hidden=false;assert.doesNotThrow(()=>f.document.fire('click',{target:{closest:()=>null}}));
});

test('topic direct links reveal the containing tab initially and after hash changes',()=>{
  const f=fixture('topic','#panel-child',{tabs:true});
  assert.equal(f.panels[0].hidden,true);assert.equal(f.panels[1].hidden,false);
  f.change('#panel-0');assert.equal(f.panels[0].hidden,false);assert.equal(f.panels[1].hidden,true);
  f.tabs[1].fire('click');assert.equal(f.panels[0].hidden,true);
  f.document.fire('click',{target:{closest:sel=>sel==='a[href^="#"]'?{hash:'#panel-0'}:null}});
  assert.equal(f.panels[0].hidden,false);
  f.change('#%E0%A4%A');assert.equal(f.panels[0].hidden,false);
});

test('exact panel anchors reveal the control strip without moving descendant targets',()=>{
  const f=fixture('static','',{tabs:true});
  f.change('#panel-1');
  assert.equal(f.group.scrolled,1);
  assert.equal(f.panels[1].scrolled,undefined);
  f.change('#panel-child');
  assert.equal(f.group.scrolled,1);
  assert.equal(f.panelChild.scrolled,1);
});
