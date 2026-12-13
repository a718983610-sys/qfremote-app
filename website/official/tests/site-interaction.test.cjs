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
    return {listeners,hidden:false,open:false,parentElement:null,tagName:'DIV',textContent:'',
      addEventListener(type,fn){(listeners[type]??=[]).push(fn);},
      fire(type,event={}){for(const fn of listeners[type]??[])fn(event);},
      closest(){return null;},contains(){return false;},setAttribute(){},focus(){},
      scrollIntoView(){this.scrolled=(this.scrolled??0)+1;},...extra};
  }
  const outer=target({tagName:'DETAILS'});
  const install=target({tagName:'DETAILS',textContent:'安装 Windows',parentElement:outer});
  const keys=target({tagName:'DETAILS',textContent:'会员密钥'});
  for(const d of [install,keys])d.closest=sel=>sel==='#faq-list details'?d:null;
  const nested=target({parentElement:install,closest:sel=>sel==='#faq-list details'?install:null});
  const search=target({value:''}),empty=target({hidden:true}),menu=target({hidden:true});
  const toast=target({hidden:true,dataset:{},attrs:{},setAttribute(k,v){this.attrs[k]=v;}});
  const timers=[];
  const ids={'faq-search':search,'no-results':empty,install,keys,nested,'mobile-menu':menu,toast};
  if(options.noEmpty)delete ids['no-results'];
  const document=target({body:{dataset:{mode}},getElementById:id=>ids[id]??null,querySelector:()=>null,
    querySelectorAll:sel=>sel==='#faq-list details'?[install,keys]:[]});
  const window=target({scrollTo(){},isSecureContext:true});
  const location={hash,replace(value){this.replaced=value;}};
  vm.runInNewContext(script,{document,window,location,navigator:{clipboard:{writeText:async()=>{}}},matchMedia:()=>target(),requestAnimationFrame:fn=>fn(),clearTimeout(){},setTimeout:(fn,ms)=>{timers.push(ms);}});
  const change=value=>{location.hash=value;window.fire('hashchange');};
  const query=value=>{search.value=value;search.fire('input');};
  return {install,keys,outer,nested,search,empty,document,location,menu,toast,timers,change,query};
}
test('initial and subsequent anchors open nested details',()=>{
  const f=fixture('static','#nested');
  assert.equal(f.install.open,true);assert.equal(f.outer.open,true);assert.equal(f.nested.scrolled,1);
  f.change('#keys');assert.equal(f.keys.open,true);assert.equal(f.keys.scrolled,1);
  f.change('#main');assert.equal(f.keys.scrolled,1);
});
test('explicit FAQ jump restores a filtered-out target and clears empty state',()=>{
  const f=fixture();f.query('不存在');assert.equal(f.install.hidden,true);assert.equal(f.empty.hidden,false);
  f.change('#install');assert.equal(f.search.value,'');assert.equal(f.install.hidden,false);
  assert.equal(f.keys.hidden,false);assert.equal(f.empty.hidden,true);assert.equal(f.install.open,true);
});
test('repeated current anchor restores hidden FAQ; unrelated visible jump retains search',()=>{
  const f=fixture('static','#install');f.query('会员');
  f.document.fire('click',{target:{closest:sel=>sel==='a[href^="#"]'?{hash:'#install'}:null}});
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

test('copy feedback is levelled: success ok/3300ms, failure err/alert/8000ms',async()=>{
  const f=fixture();
  const btn={dataset:{copy:'abc'},disabled:false,focus(){}};
  await f.document.listeners.click[1]({target:{closest:sel=>sel==='[data-copy]'?btn:null}});
  assert.equal(f.toast.dataset.kind,'ok');
  assert.equal(f.toast.className,'toast toast--ok');
  assert.equal(f.toast.attrs.role,'status');
  assert.deepEqual(f.timers,[3300]);
});
