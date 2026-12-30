'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
test('actual mobile boot observation timeout cannot put a usable slow-loading page behind an offline gate',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-boot-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=fs.readFileSync(path.join(__dirname,'../../android-app/lib/main.dart'),'utf8');
 const a=source.indexOf('  void _startBootLoadWatchdog() {'),b=source.indexOf('\n  }',a)+4;
 const code=[
  "import 'dart:async' show unawaited;",
  'class Timer{final void Function() fn;Timer(Duration d,this.fn);}',
  'class Log{int calls=0;Future<void> log(String event,{String? extra})async{calls++;}}',
  'class Page{bool mounted=true,_firstLoaded=false,_offline=false;Timer? _bootLoadWatchdog;final _sessionLog=Log();int overlays=0;void _enterOffline(){overlays++;_offline=true;}',
  source.slice(a,b),'}',
  'void main(){final p=Page();p._startBootLoadWatchdog();p._bootLoadWatchdog!.fn();assert(p.overlays==0);assert(!p._offline);assert(p._sessionLog.calls==1);}',
 ].join('\n');
 const file=path.join(dir,'check.dart');fs.writeFileSync(file,code);const r=spawnSync(process.env.GROWTH_DART||'dart',['--enable-asserts',file],{encoding:'utf8',timeout:30000});
 assert.equal(r.status,0,String(r.error||'')+r.stdout+r.stderr);
});
