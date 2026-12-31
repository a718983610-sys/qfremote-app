'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
test('Android actual session observer never terminates a desired connection because a stage or total budget expired',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-mobile-timeout-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=fs.readFileSync(path.join(__dirname,'../../android-app/lib/main.dart'),'utf8');
 const a=source.indexOf('  Future<void> _sessionTick() async {'),b=source.indexOf('\n  }',a)+4;assert.ok(a>=0);
 const helperStart=source.indexOf('  Future<dynamic> _observeSessionJavascript() async {');
 const helper=helperStart<0?'':source.slice(helperStart,source.indexOf('\n  }',helperStart)+4);
 const core=name=>JSON.stringify(path.join(__dirname,'../../android-app/lib/core/',name));
 const dart=[
  "import 'dart:async';import 'dart:convert';",
  'import '+core('session_stage.dart')+';',
  'import '+core('session_perf.dart')+';',
  'class Web { Future<Object?> evaluateJavascript({required String source}) async => "{}"; }',
  'class Page { bool mounted=true,_sessionConnecting=true;Web? _web=Web();',
  ' String? _sessionNodeid;DateTime? _sessionStartedAt,_sessionStageSince;SessionStage _sessionStage=SessionStage.iframeAttach;',
  ' final _perfTracker=SessionPerfTracker();int failures=0;',
  ' void _failSession(SessionStage stage,{String? codeOverride}){failures++;_sessionConnecting=false;}',
  ' void _onSessionStageReached(SessionStage stage){}',
  source.slice(a,b),helper,
  '}',
  'Future<void> main() async {',
  ' for(final stage in SessionStage.values){',
  '  final p=Page();p._sessionStage=stage;p._sessionStartedAt=DateTime.now().subtract(const Duration(hours:2));',
  '  p._sessionStageSince=p._sessionStartedAt;await p._sessionTick();await p._sessionTick();',
  '  assert(p._sessionConnecting,"long wait must continue");assert(p.failures==0);',
  '  final q=Page();q._sessionStage=stage;q._sessionStartedAt=DateTime.now();',
  '  q._sessionStageSince=DateTime.now().subtract(const Duration(minutes:5));await q._sessionTick();',
  '  assert(q._sessionConnecting,"stage wait must continue");assert(q.failures==0);',
  ' }print("10 mobile stage/total timeout scenarios passed");',
  '}',
 ].join('\n');
 const file=path.join(dir,'check.dart');fs.writeFileSync(file,dart);
 const run=spawnSync(process.env.GROWTH_DART||'dart',['--enable-asserts',file],{encoding:'utf8',timeout:30000});
 assert.equal(run.status,0,String(run.error||'')+run.stdout+run.stderr);assert.match(run.stdout,/10 mobile stage/);
});

test('Android actual watchdog callback cannot turn a connecting observation into terminal failure',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-mobile-watchdog-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=fs.readFileSync(path.join(__dirname,'../../android-app/lib/main.dart'),'utf8');
 const a=source.indexOf('  void _startWatchdog() {'),b=source.indexOf('\n  }',a)+4;assert.ok(a>=0);
 const dart=[
  'enum SessionStage {peerConnecting}',
  'void debugPrint(Object? s){}',
  'class Settings {void incWatchdogReconnects(){}}',
  'class WatchdogCore {final void Function() onConnectingStuck;WatchdogCore({required Object evaluator,required bool Function() enabled,required void Function(Object) onStatus,required void Function() onReconnectClick,required this.onConnectingStuck,required void Function(String) log});void stop(){}void start(){}}',
  'class Page {bool mounted=true,_gateDone=true,_offline=false,_foreground=true,_sessionConnecting=true,_sessionFailed=false;Object? _forceEntry;final _evaluator=Object();Settings? _settings;WatchdogCore? _watchdog;int failures=0;',
  'void setState(void Function() fn)=>fn();void _failSession(SessionStage stage,{bool viaWatchdog=false}){failures++;_sessionFailed=true;}',
  source.slice(a,b),'}',
  'void main(){final p=Page();p._startWatchdog();for(var i=0;i<100;i++){p._watchdog!.onConnectingStuck();}assert(p.failures==0);assert(!p._sessionFailed);}',
 ].join('\n');
 const file=path.join(dir,'check.dart');fs.writeFileSync(file,dart);
 const run=spawnSync(process.env.GROWTH_DART||'dart',['--enable-asserts',file],{encoding:'utf8',timeout:30000});
 assert.equal(run.status,0,String(run.error||'')+run.stdout+run.stderr);
});
