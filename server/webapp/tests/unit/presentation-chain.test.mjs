import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { assetFile } from '../resolve-assets.mjs';
import { ManualScheduler } from './load-webapp.mjs';
const dir = fileURLToPath(new URL('../../', import.meta.url));
const ui = fs.readFileSync(path.join(dir, assetFile(dir, 'qf-ui.js')), 'utf8');
const css = fs.readFileSync(path.join(dir, assetFile(dir, 'app.css')), 'utf8');
function fixture(reduced=false) {
  const clock=new ManualScheduler();
  const box={children:[],querySelectorAll(){return this.children.slice();},
    appendChild(el){this.children=this.children.filter(x=>x!==el);this.children.push(el);},
    get firstElementChild(){return this.children[0];}};
  const document={createElement(){
    const classes=new Set();
    return {dataset:{},classList:{add:v=>classes.add(v),remove:v=>classes.delete(v),contains:v=>classes.has(v)},
      setAttribute(){},remove(){box.children=box.children.filter(x=>x!==this);}};
  }};
  const start=ui.indexOf('function clearToastTimers(');
  const end=ui.indexOf('function initServiceProbe(',start);
  assert.ok(start>=0&&end>start);
  const ctx={document,$:()=>box,uxReducedMotion:()=>reduced,
    setTimeout:clock.setTimeout.bind(clock),clearTimeout:clock.clearTimeout.bind(clock)};
  vm.createContext(ctx);
  vm.runInContext(ui.slice(start,end),ctx);
  return {box,clock,toast:ctx.toast};
}
test('repeated feedback survives an old fade and expires at its new deadline',()=>{
  const {box,clock,toast}=fixture();
  toast('提示');const first=box.children[0];
  clock.advance(4050);assert.equal(first.classList.contains('leaving'),true);
  toast('提示');clock.advance(100);assert.equal(box.children[0],first);
  assert.equal(first.dataset.count,'2');assert.equal(first.classList.contains('leaving'),false);
  clock.advance(4020);assert.equal(box.children.length,0);
});
test('manual dismissal then repeated feedback and cap do not leak timers',()=>{
  const {box,clock,toast}=fixture();
  toast('a');const first=box.children[0];first.onclick();toast('a');
  clock.advance(120);assert.equal(box.children[0],first);
  toast('b');toast('c');toast('d');
  assert.equal(box.children.length,3);assert.ok(!box.children.includes(first));
  clock.advance(5000);assert.equal(box.children.length,0);assert.equal(clock.pendingCount(),0);
});
test('reduced motion removes feedback without an extra animation timer',()=>{
  const {box,clock,toast}=fixture(true);
  toast('a');clock.advance(4000);assert.equal(box.children.length,0);assert.equal(clock.pendingCount(),0);
});
test('state copy and action constraints are available in the current stylesheet',()=>{
  assert.match(css,/\.statebox p\{margin-inline:0\}/);
  assert.match(css,/\.ev-actions \.btn,\.authlinks a\{[^}]*overflow-wrap:anywhere/);
  assert.match(css,/\.stat>div\{[^}]*min-width:0/);
});
