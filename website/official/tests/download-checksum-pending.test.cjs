'use strict';
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');
const script = readFileSync(require('node:path').join(__dirname, '../assets/site.js'), 'utf8');

function setup({selectionMode="normal"}={}){
  const eventTarget = (fields = {}) => ({listeners:{}, attrs:{},
    addEventListener(event,fn){this.listeners[event]=fn;},
    setAttribute(k,v){this.attrs[k]=v;},
    removeAttribute(k){delete this.attrs[k];}, ...fields});
  const entries=[], writes=[];
  let selected, focused, onTimeout, receipt;
  const doc = {body:{dataset:{}}, getElementById:()=>null, querySelector:()=>null,
    querySelectorAll: key=>key==='details:has([data-copy])'?entries.map(x=>x.card):[],
    addEventListener(){}, createElement:()=>eventTarget(), createRange:()=>({
      selectNodeContents(el){this.value=el.textContent;}
    })};
  for(const [i,platform] of ['Windows','Android'].entries()){
    const sha=String(i).repeat(64);
    const button=eventTarget({dataset:{copy:sha,checksumPlatform:platform}});
    const value=eventTarget({textContent:sha,focus(){focused=this;},scrollIntoView(){}});
    const entry={button,value};
    entry.status=eventTarget({textContent:'',after(manual){entry.manual=manual;}});
    entry.card={open:true,querySelector:selector=>({'[data-copy]':button,'.sha-value':value,
      '[data-copy-status]':entry.status})[selector]};
    entries.push(entry);
  }
  const window={isSecureContext:true,location:{},getSelection:()=>selectionMode==="none"?null:({
    removeAllRanges(){selected=null;}, addRange(range){if(selectionMode==="throw")throw new Error("selection unavailable");selected=range.value;}
  })};
  vm.runInNewContext(script,{document:doc,window,matchMedia:()=>({}),MutationObserver: class {observe() {}},
    navigator:{clipboard:{writeText(value){
      writes.push(value);
      return new Promise((resolve,reject)=>{receipt={resolve,reject};});
    }}},setTimeout:fn=>{onTimeout=fn;return 1;},clearTimeout(){}});
  return {entries,writes,get selected(){return selected;},get focused(){return focused;},
    timeout:()=>onTimeout(),settle:(ok)=>ok?receipt.resolve():receipt.reject(new Error('denied'))};
}
for(const ok of [true,false]) test('stalled clipboard permits both selections with late '+(ok?'success':'failure'),async()=>{
  const f=setup(), [windows,android]=f.entries;
  const pending=windows.button.listeners.click();
  assert.equal(windows.manual.hidden,true);
  f.timeout();
  assert.match(windows.status.textContent,/尚未确认/);
  for(const entry of f.entries){
    assert.equal(entry.manual.hidden,false);
    entry.manual.listeners.click();
    assert.equal(f.focused,entry.value);
    assert.equal(f.selected,entry.value.textContent);
  }
  await android.button.listeners.click();
  assert.deepEqual(f.writes,[windows.value.textContent]);
  f.settle(ok);
  await pending;
  assert.equal(windows.manual.hidden,false);
  assert.equal(android.manual.hidden,false);
  assert.equal(f.focused,android.value);
  assert.equal(android.button.attrs['aria-disabled'],undefined);
  assert.match(windows.status.textContent,ok?/已复制/:/未能复制/);
});

test('a pending copy offers manual selection only for matching values',async()=>{
  const f=setup(), [windows,android]=f.entries;
  android.value.textContent='incomplete';
  const pending=windows.button.listeners.click();
  f.timeout();
  assert.equal(windows.manual.hidden,false);
  assert.equal(android.manual.hidden,true);
  f.settle(true);
  await pending;
  assert.equal(android.manual.hidden,true);
  assert.deepEqual(f.writes,[windows.value.textContent]);
});

for(const selectionMode of ['none','throw']) test('manual copy explains unavailable selection: '+selectionMode,async()=>{
  const f=setup({selectionMode}), [windows]=f.entries;
  const pending=windows.button.listeners.click();
  f.timeout();
  assert.doesNotThrow(()=>windows.manual.listeners.click());
  assert.match(windows.status.textContent,/未能自动选中.*手动选取/);
  assert.doesNotMatch(windows.status.textContent,/已选中/);
  f.settle(false);
  await pending;
  assert.equal(f.focused,windows.value);
  assert.deepEqual(f.writes,[windows.value.textContent]);
});
