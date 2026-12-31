'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
test('actual mobile stage handler cannot change the target or promote an old WebView and requires target-scoped observations',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-stage-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=fs.readFileSync(path.join(__dirname,'../../android-app/lib/main.dart'),'utf8');
 const start=source.indexOf("handlerName: 'qfSessionStage'"),a=source.indexOf('callback: (args) {',start)+'callback: (args) {'.length,b=source.indexOf('\n      },',a);assert.ok(start>=0&&b>a);
 const code=[
  'import '+JSON.stringify(path.join(__dirname,'../../android-app/lib/core/session_stage.dart'))+';',
  "class Page {bool mounted=true;Object _web=Object();String? _sessionNodeid='device-A';int promoted=0;void _onSessionStageReached(SessionStage s,{bool viaHandler=false}){promoted++;}",
  'void stage(Object controller,List<dynamic> args){',source.slice(a,b),'}','}',
  "void main(){for(final mode in ['wrong-device','old-controller','unscoped','valid']){final p=Page();final controller=mode=='old-controller'?Object():p._web;",
  "p.stage(controller,[mode=='unscoped'?'video-ready':{'stage':'peer-connecting','nodeid':mode=='wrong-device'?'device-B':'device-A'}]);",
  "assert(p._sessionNodeid=='device-A');assert(p.promoted==(mode=='valid'?1:0),mode);}}",
 ].join('\n');
 const file=path.join(dir,'check.dart');fs.writeFileSync(file,code);const r=spawnSync(process.env.GROWTH_DART||'dart',['--enable-asserts',file],{encoding:'utf8',timeout:30000});
 assert.equal(r.status,0,String(r.error||'')+r.stdout+r.stderr);
});
