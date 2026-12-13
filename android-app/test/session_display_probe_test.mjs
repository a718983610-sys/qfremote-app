// Execute the original Android probe against an isolated page model.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { URLSearchParams } from 'node:url';

const source = readFileSync(new URL('../lib/core/session_display.dart', import.meta.url), 'utf8');
const code = source.split("const kSessionDisplayProbe = r'''")[1].split("'''")[0];
const origin = 'https://fixture.invalid';
const probe = new vm.Script(code + '(' + JSON.stringify(origin) + ')');
function fixture() {
  class Canvas {
    width = 2560; height = 1440; clientWidth = 640; clientHeight = 360;
    getBoundingClientRect() { return {width:640.3, height:359.9}; }
    getContext() { throw Error('must not read the canvas'); }
  }
  const desk = new Canvas();
  const toggle = {type:'checkbox', checked:true, matches:()=>false};
  const elements = {
    Desk: desk, deskstatus:{textContent:'Connected'},
    DeskControlSpan:{style:{}, contains:x => x === toggle}, DeskControl:toggle,
  };
  const doc = {getElementById: k => elements[k]};
  const m = {State:3, protocol:2, PendingOperations:[], DoPendingOperations(){}, CanvasId:desk, Canvas:{canvas:desk}, stopInput:false,
    onPreDrawImage(){throw Error('do not invoke callbacks');}};
  const w = {HTMLCanvasElement:Canvas,
    location:{origin,pathname:'/console-engine/',search:'?node=n1&viewmode=11&qfm=frame'},
    currentNode:{_id:'node//n1'}, desktop:{nodeid:'node//n1',State:3,m}, xxcurrentView:11};
  const f = {isConnected:true, getAttribute:()=>null, clientWidth:720,clientHeight:360,contentDocument:doc,contentWindow:w};
  const Sess = {name:'研发 1',nodeid:'n1',state:'connected',vm:11,active:true,frame:f,gen:1,sm:{}};
  const p = {desk, status:elements.deskstatus,engine:w.desktop,renderer:m,sm:Sess.sm,gen:1,nav:2,drawn:true,release(){},listener:m.onPreDrawImage};
  const globals = {
    location:{origin,pathname:'/',hash:'#session/'+encodeURIComponent(Sess.name)},
    document:{getElementById:k => k==='qfFrame' ? f : null},
    URLSearchParams, Sess, QF_PRE:{navGen:2}, desktopPaint:p,
    bareNodeId: node => node.split('/').pop(),
  };
  return {desk, toggle, elements, m, doc, w, f, Sess, p, globals, read() {
    const value=probe.runInNewContext(globals);
    return value == null ? null : JSON.parse(value);
  }};
}

test('two independently measured sizes, optional paint and input, no payload or identity', () => {
  const f=fixture();
  const hook=f.m.onPreDrawImage;
  assert.deepEqual(f.read(), {v:1,w:2560,h:1440,cw:640,ch:360,input:true,drawn:true});
  assert.equal(f.m.onPreDrawImage, hook);
  delete f.globals.desktopPaint;
  assert.equal(f.read().drawn, false);
  delete f.elements.DeskControlSpan;
  assert.equal(f.read().input,null);
});
test('no stale session, navigation, hidden, foreign or unbound canvas data', () => {
  for (const change of [
    f => f.globals.location.origin='https://other.invalid',
    f => f.globals.location.hash='#session/stale',
    f => f.globals.document.hidden=true, f=>f.Sess.active=false,
    f => f.Sess.state='lost', f=>f.Sess.vm=12,
    f => f.Sess.frame={}, f=>f.f.inert=true, f=>f.f.hidden=true,
    f => f.f.isConnected=false, f=>f.f.clientWidth=0, f=>f.doc.hidden=true,
    f => f.w.location.origin='https://other.invalid',
    f => f.w.location.pathname='/',
    f => f.w.location.search='?node=n1&qfm=warm',
    f => f.w.location.search='?node=n1&node=n1&qfm=frame',
    f => f.w.location.search='?node=n1&qfm=frame&qfm=warm',
    f => f.w.location.search='?node=n10&qfm=frame',
    f => f.w.currentNode=null, f=>f.w.currentNode._id='node//n2',
    f => f.w.desktop.nodeid='node//n10', f=>f.w.xxcurrentView=12,
    f => f.m.State=2, f=>f.m.Canvas.canvas={}, f=>f.m.CanvasId={},
    f => f.m.Canvas.isContextLost=()=>true, f=>f.desk.clientHeight=0,
    f => f.elements.deskstatus.textContent='Disconnected',
  ]) {
    const f=fixture(); change(f); assert.equal(f.read(),null,String(change));
  }
});
test('render evidence never follows a different engine, callback, navigation or session', () => {
  for (const change of [
    f => f.m.protocol=1, f => f.m.PendingOperations=null,
    f => f.m.DoPendingOperations=null, f => f.p.release=null,
    f => f.p.engine={}, f=>f.p.renderer={}, f=>f.p.listener=()=>{},
    f => f.p.gen=2, f=>f.p.nav=1, f=>f.p.sm={}, f=>f.p.desk={},
    f => f.p.drawn=false, f=>f.p.status={},
  ]) {
    const f=fixture(); change(f); assert.equal(f.read().drawn,false,String(change));
  }
});
test('keyboard unavailable, disabled and unsupported are not reported as enabled', () => {
  for (const change of [
    f=>f.m.stopInput=true, f=>f.elements.DeskControlSpan.hidden=true, f=>f.toggle.hidden=true,
    f=>f.toggle.checked=false, f=>f.toggle.matches=()=>true, f=>f.w.xxdialogMode=1,
  ]) {
    const f=fixture(); change(f); assert.equal(f.read().input,false,String(change));
  }
  const f=fixture(); delete f.m.stopInput; assert.equal(f.read().input,null);
});
