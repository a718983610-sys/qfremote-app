'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
test('late mobile observations cannot mark another device, another attempt, or a disconnected page ready',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-mobile-observer-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=fs.readFileSync(path.join(__dirname,'../../android-app/lib/main.dart'),'utf8');
 const method=name=>{const a=source.indexOf('  Future<'+(name==='_sessionTick'?'void':'dynamic')+'> '+name+'() async {');return a<0?'':source.slice(a,source.indexOf('\n  }',a)+4);};
 const core=name=>JSON.stringify(path.join(__dirname,'../../android-app/lib/core/',name));
 const code=[
  "import 'dart:async';import 'dart:convert';",
  'import '+core('session_stage.dart')+';','import '+core('session_perf.dart')+';',
  'class Web { final Completer<Object?> done=Completer<Object?>();Future<Object?> evaluateJavascript({required String source})=>done.future; }',
  'class Page { bool mounted=true,_sessionConnecting=true;Web? _web=Web();',
  ' DateTime? _sessionStartedAt=DateTime.now(),_sessionStageSince=DateTime.now();String? _sessionNodeid="device-A";',
  ' SessionStage _sessionStage=SessionStage.iframeAttach;final _perfTracker=SessionPerfTracker();int promoted=0,failures=0;',
  ' void _failSession(SessionStage stage,{String? codeOverride}){failures++;}',
  ' void _onSessionStageReached(SessionStage stage){if(stage==SessionStage.videoReady)promoted++;}',
  method('_sessionTick'),method('_observeSessionJavascript'),'}',
  'Future<void> main() async {for(final mode in ["device","attempt","disconnect"]){',
  ' final p=Page(),original=p._web!;final run=p._sessionTick();await Future<void>.delayed(Duration.zero);',
  ' if(mode=="device"){p._sessionNodeid="device-B";p._web=Web();}',
  ' if(mode=="attempt"){p._sessionStartedAt=DateTime.fromMillisecondsSinceEpoch(p._sessionStartedAt!.millisecondsSinceEpoch);}',
  ' if(mode=="disconnect"){p._sessionConnecting=false;}',
  ' original.done.complete(jsonEncode({"sessState":"connected","canvasW":640,"canvasH":480,"fps":33}));await run;',
  ' assert(p.promoted==0,"old observation promoted a new/current session");',
  ' assert(p._perfTracker.lastFps==null,"old observation overwrote current measurements");',
  ' assert(p.failures==0);',
  '}print("3 mobile observer isolation scenarios passed");}',
 ].join('\n');
 const file=path.join(dir,'check.dart');fs.writeFileSync(file,code);
 const r=spawnSync(process.env.GROWTH_DART||'dart',['--enable-asserts',file],{encoding:'utf8',timeout:30000});
 assert.equal(r.status,0,String(r.error||'')+r.stdout+r.stderr);assert.match(r.stdout,/3 mobile observer/);
});
