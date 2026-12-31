'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
test('actual mobile page recovery retries indefinitely even while the diagnostic service fails, and stops on explicit exit',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-page-retry-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=fs.readFileSync(path.join(__dirname,'../../android-app/lib/main.dart'),'utf8');
 const a=source.indexOf('  void _scheduleOfflineRetry() {'),b=source.indexOf('\n  }',a)+4;
 const code=[
  "import 'dart:async' show unawaited;",
  'void debugPrint(Object? s){}',
  'class Timer {final void Function(Timer) fn;bool cancelled=false;Timer(this.fn);static Timer periodic(Duration d,void Function(Timer) fn)=>Timer(fn);void cancel(){cancelled=true;}}',
  'class ProbeResult{final bool ok;ProbeResult(this.ok);}',
  'class Web{int reloads=0;Future<void> reload()async{reloads++;}}',
  'class Page{bool mounted=true,_offline=true,_offlineRetryStopped=false,probeOk=false;int _offlineAttempts=0,_offlineIdx=0,_offlineSecondsLeft=0;final _offlineBackoff=[1,1];Timer? _offlineTimer;Web? _web=Web();',
  'void setState(void Function() fn)=>fn();Future<ProbeResult> _runProbe()async=>ProbeResult(probeOk);',
  source.slice(a,b),'}',
  'Future<void> main()async{for(final ok in [false,true]){final p=Page();p.probeOk=ok;p._scheduleOfflineRetry();for(var i=0;i<100;i++){assert(!p._offlineRetryStopped);final timer=p._offlineTimer!;assert(!timer.cancelled);timer.fn(timer);await Future<void>.delayed(Duration.zero);}assert(p._web!.reloads==100);assert(p._offlineAttempts==100);p._offline=false;final before=p._web!.reloads;p._offlineTimer!.fn(p._offlineTimer!);await Future<void>.delayed(Duration.zero);assert(p._web!.reloads==before);}}',
 ].join('\n');
 const file=path.join(dir,'check.dart');fs.writeFileSync(file,code);const r=spawnSync(process.env.GROWTH_DART||'dart',['--enable-asserts',file],{encoding:'utf8',timeout:30000});
 assert.equal(r.status,0,String(r.error||'')+r.stdout+r.stderr);
});
