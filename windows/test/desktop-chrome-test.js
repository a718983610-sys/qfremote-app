'use strict';
// Pure local display smoke: evaluate only the actual UI functions, with inert window and view doubles.
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm'), assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
const variables=['TOOLBAR_HEIGHT','SESSION_BAR_HEIGHT','EXT_BAR_HEIGHT','DESKTOP_CHROME_HEIGHT','DESKTOP_FOCUS_HEIGHT'].map(key=>source.match(new RegExp('const '+key+' = [0-9]+;'))[0]);
const sections=['desktopChromeActive','desktopChromeState','exitDesktopFocus','refreshDesktopChrome','focusDesktopContent','broadcastViewState','sessionInBackground','layout','applyViewVisibility','broadcastFs','toggleFullscreen','attachShortcuts','sendSessionBarState','setSessionState','closeSession'];
const methods=sections.map(k=>{
 const start=source.indexOf('function '+k+'(');
 assert.ok(start>0,k);
 return source.slice(start,source.indexOf('\n}',start)+2);
});
const cases=[];
function test(name,condition,detail={}){
 cases.push({name,passed:!!condition,...detail});if(!condition)console.error(name,detail);
}
function uiView(){
 const wc={destroyed:false,focuses:0,focused:false,events:{},messages:[],isDestroyed(){return this.destroyed;},isFocused(){return this.focused;},focus(){this.focuses++;this.focused=true;},send(...data){this.messages.push(data);},on(event,cb){this.events[event]=cb;}};
 return {webContents:wc,setVisible(v){this.visible=v;},setBounds(rect){this.bounds=rect;}};
}
const win={full:false,focused:true,calls:[],destroyed:false,dimensions:{width:900,height:600},
 getContentBounds(){return this.dimensions;},isDestroyed(){return this.destroyed;},isFocused(){return this.focused;},
 isFullScreen(){return this.full;},setFullScreen(on){if(this.fail)throw new Error('fixture failure');this.full=on;this.calls.push(on);}};
let key='devices';
const s={desktopWindow:{active:()=>false,key:()=>false},activeKey:()=>key,win,view:uiView(),toolbarView:uiView(),socialViews:{chat:uiView()},devicesView:uiView(),homeView:uiView(),gateView:uiView(),extBarView:uiView(),sessionView:uiView(),sessionBarView:uiView(),sessionCtx:null,desktopToolbarReady:true,desktopFocus:null,browsingExt:false,gateDecision:null};
vm.runInNewContext([...variables,...methods].join('\n'),s);
const box=()=>s.sessionView.bounds;
function open(mode='desktop'){s.sessionCtx={mode,name:'示例设备',nodeId:'fixture-id',url:'omitted'};key='session';s.applyViewVisibility();s.layout();}
function normal(){key='devices';s.sessionCtx=null;s.applyViewVisibility();s.layout();s.broadcastViewState();}
function input(w,key,mods={}){let blocked=false;w.webContents.events['before-input-event']({preventDefault(){blocked=true;}},{type:'keyDown',key,...mods});return blocked;}
normal();
test('non-session 52',s.toolbarView.bounds.height===52&&s.devicesView.bounds.y===52&&!s.sessionView.visible);
for(const mode of ['terminal','files','device']){
 open(mode);test(mode+' unchanged',box().y===92&&s.sessionBarView.visible&&s.desktopChromeState()===null);
}
open();
test('one 44px row',box().y===44&&box().height===556&&!s.sessionBarView.visible&&s.sessionView.visible&&s.toolbarView.bounds.height===44);
test('only display metadata',Object.keys(s.desktopChromeState()).sort().join(',')==='focus,inputHere,title'&&s.desktopChromeState().title==='示例设备');
s.attachShortcuts(s.sessionView.webContents);s.attachShortcuts(s.toolbarView.webContents);
test('regular Escape not consumed',!input(s.sessionView,'Escape')&&!win.full);
test('F11 enters',input(s.sessionView,'F11')&&win.full&&s.desktopChromeState().focus&&s.sessionView.webContents.focuses===1&&box().y===36&&box().height===564);
test('F11 repeat no bounce',input(s.sessionView,'F11',{isAutoRepeat:true})&&win.full&&win.calls.length===1);
test('modified Escape not consumed',!input(s.sessionView,'Escape',{shift:true})&&win.full);
test('Escape restores',input(s.sessionView,'Escape')&&!win.full&&box().y===44&&s.desktopFocus===null);
win.full=true;win.calls=[];s.toggleFullscreen();s.toggleFullscreen();
test('preserve preexisting app fullscreen',win.full&&win.calls.length===0&&!s.desktopFocus&&box().y===44);
win.full=false;win.calls=[];s.toggleFullscreen();s.gateDecision={};s.applyViewVisibility();
test('gate takes priority',s.gateView.visible&&!s.sessionView.visible&&!s.sessionBarView.visible&&s.toolbarView.bounds.height===52&&!win.full&&s.desktopChromeState()===null);
s.gateDecision=null;s.applyViewVisibility();test('gate cleared',s.sessionView.visible&&box().y===44&&!s.desktopFocus);
s.toggleFullscreen();s.browsingExt=true;s.applyViewVisibility();
test('external page retains labelled session controls above content',s.extBarView.visible&&s.homeView.visible&&!s.sessionView.visible&&s.sessionBarView.visible&&!win.full&&s.extBarView.bounds.y===92&&s.homeView.bounds.y===132&&s.desktopChromeState()===null);
s.browsingExt=false;s.applyViewVisibility();
s.toggleFullscreen();open();test('replacement session clears old focus',!s.desktopFocus&&!win.full&&box().y===44);
s.toggleFullscreen();normal();test('disconnect restores main layout',!win.full&&s.desktopChromeState()===null&&!s.sessionBarView.visible&&s.toolbarView.bounds.height===52&&s.devicesView.visible);
open();s.toggleFullscreen();win.full=false;s.broadcastFs();test('OS fullscreen exit resets local mode',!s.desktopFocus&&box().y===44);
win.fail=true;s.toggleFullscreen();test('failed native fullscreen remains compact',!win.full&&!s.desktopFocus&&box().y===44);win.fail=false;
s.desktopToolbarReady=false;s.applyViewVisibility();test('unready toolbar restores local back bar',s.sessionBarView.visible&&box().y===92&&s.desktopChromeState()===null);s.desktopToolbarReady=true;s.applyViewVisibility();
s.sessionView.webContents.focused=true;win.focused=false;const previous=s.sessionView.webContents.focuses;s.focusDesktopContent();
test('unfocused app does not grab keyboard',s.sessionView.webContents.focuses===previous&&!s.desktopChromeState().inputHere);
win.focused=true;test('local focus display',s.desktopChromeState().inputHere);
for(const [width,height] of [[900,600],[1024,680],[1366,768],[1920,1080],[2560,1440],[3840,2160]]){
 win.dimensions={width,height};
 for(const focus of [false,true]){
  if(focus!==!!s.desktopFocus)s.toggleFullscreen();
  s.layout();
  test('resize '+width+' '+(focus?'focus':'window'),box().width===width&&box().y===(focus?36:44)&&box().height+box().y===height&&box().x===0,{rect:box()});
 }
}
normal();s.toggleFullscreen();test('ordinary F11 still independent of desktop',win.full&&s.desktopFocus===null&&s.devicesView.bounds.y===52);
test('desktop disconnect remains a dedicated explicit action',source.includes("if (activeKey() === 'session') closeSession();"));
// Exercise the actual local home callback and close path. All native and transport calls are inert.
const events=[],handlers={};
Object.assign(s,{
  sessionWiring:{stop:()=>events.push('stop')},qfProtocol:{unbindSession:()=>events.push('unbind')},
  openSessionSeq:0,sessionRelayOrigin:'',activeWc:()=>s.sessionView.webContents,
  showView(name){key=name;s.applyViewVisibility();s.layout();s.broadcastViewState();},
  viewMgr:{markUnloaded:()=>events.push('unload'),state:()=>({loggedIn:true})},
  trustedOn:(channel,cb)=>{handlers[channel]=cb;}
});
s.sessionView.webContents.loadURL=target=>events.push(target);
const start=source.indexOf("trustedOn('qf-nav',");
assert.ok(start>0);
vm.runInNewContext(source.slice(start,source.indexOf('\n});',start)+4),s);
win.full=false;open();s.toggleFullscreen();
handlers['qf-nav']({},'disconnect');
test('explicit disconnect unloads once',events.join('|')==='stop|unbind|about:blank|unload'&&s.openSessionSeq===1);
test('exit to local device view',key==='devices'&&!win.full&&!s.sessionCtx&&!s.desktopFocus&&s.devicesView.visible&&s.devicesView.webContents.focuses===1);
test('exit no stale title',s.toolbarView.webContents.messages.at(-1)[2]===null);
open();win.focused=false;handlers['qf-nav']({},'disconnect');
test('inactive exit does not grab focus',s.devicesView.webContents.focuses===1);
const passed=cases.filter(c=>c.passed).length;
const output={mode:'inert test doubles; no native Electron, transport, IPC or backend',total:cases.length,passed,cases};
if(process.env.QFTEST_OUT)fs.writeFileSync(process.env.QFTEST_OUT,JSON.stringify(output,null,2));
console.log(output.total,passed);assert.equal(passed,cases.length);
