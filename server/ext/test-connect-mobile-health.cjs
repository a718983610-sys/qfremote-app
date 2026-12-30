'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
test('actual mobile status-lamp probe cannot cover or disconnect a usable page after repeated failed checks',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-health-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=fs.readFileSync(path.join(__dirname,'../../android-app/lib/main.dart'),'utf8');
 const a=source.indexOf('  Future<ProbeResult> _runProbe() async {'),b=source.indexOf('\n  }',a)+4;
 const dart=[
  "import 'dart:async';",
  'class ProbeResult{final bool ok;final DateTime at;final int elapsedMs;final String? error;ProbeResult({required this.ok,required this.at,required this.elapsedMs,this.error});}',
  'Future<ProbeResult> probeServer({required String clientVersion})async=>ProbeResult(ok:false,at:DateTime.now(),elapsedMs:1);',
  "class Page{bool mounted=true,_probeBusy=false,_sessionConnecting=false,_sessionActive=false,_offline=false;String _currentVersion='fixture';ProbeResult? _lastProbe;int _probeFailStreak=0,overlays=0;",
  'void setState(void Function() fn)=>fn();Future<void> _maybeRecheckGate()async{}void _enterOffline(){overlays++;_offline=true;}',
  source.slice(a,b),'}',
  'Future<void> main()async{for(final mode in [0,1,2]){final p=Page();p._sessionConnecting=mode==1;p._sessionActive=mode==2;for(var n=0;n<100;n++){await p._runProbe();}assert(p.overlays==0);assert(!p._offline);assert(p._lastProbe?.ok==false);}}',
 ].join('\n');
 const file=path.join(dir,'check.dart');fs.writeFileSync(file,dart);const r=spawnSync(process.env.GROWTH_DART||'dart',['--enable-asserts',file],{encoding:'utf8',timeout:30000});
 assert.equal(r.status,0,String(r.error||'')+r.stdout+r.stderr);
});
