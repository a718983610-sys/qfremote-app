'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
test('Android actual preflight method starts immediately, never opens health-veto dialogs, and ignores stale observations',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-mobile-presence-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const source=fs.readFileSync(path.join(__dirname,'../../android-app/lib/main.dart'),'utf8');
  const start=source.indexOf('  Future<void> _runPreflight(String nodeid) async {'),end=source.indexOf('\n  }',start)+4;
  assert.ok(start>=0&&end>start);
  const stage=path.join(__dirname,'../../android-app/lib/core/session_stage.dart');
  const dart=[
    "import 'dart:async';",
    'import '+JSON.stringify(stage)+';',
    'class AuthExpiredException implements Exception {}',
    'class DevicePresenceClient { DevicePresenceClient({required Object cookieProvider});',
    ' static Completer<DevicePresence?>? pending;',
    ' Future<DevicePresence?> fetchPresence(String id) => pending!.future; }',
    'class Log { Future<void> log(String event,{String? nodeid,String? extra}) async {} }',
    'class Page { bool mounted=true,_preflightBusy=false,_sessionConnecting=false,_sessionActive=false;',
    ' String? _preflightFor,_sessionNodeid,_sessionDeviceName; int _presenceGeneration=0;',
    ' Duration? _serverClockOffset; final _sessionLog=Log(); final starts=<String>[];int dialogs=0;',
    ' Future<String> _consoleCookieHeader() async => "test-cookie";',
    ' Future<void> _recheckSnapshotFreshness() async {}',
    ' void _startSessionWatcher(String id){starts.add(id);_sessionNodeid=id;_sessionConnecting=true;_sessionActive=true;}',
    ' Future<void> _showPreflightCard(PreflightOutcome p,DevicePresence? value) async {dialogs++;}',
    source.slice(start,end),
    '}',
    'Future<void> main() async {',
    ' for(final code in ["STALE","OFFLINE","TIMEOUT","UNKNOWN","AUTH"]){',
    '  final page=Page();final pending=Completer<DevicePresence?>();DevicePresenceClient.pending=pending;',
    '  final run=page._runPreflight("device-A");await Future<void>.delayed(Duration.zero);',
    '  final immediate=page.starts.length==1;',
    '  if(code=="AUTH"){pending.completeError(AuthExpiredException());}else{pending.complete(DevicePresence(ok:true,code:code,nodeid:"device-A",online:false,fresh:false));}',
    '  await run;assert(immediate,"presence must not delay session startup");assert(page.dialogs==0,"presence must not open a veto dialog");',
    ' }',
    ' final page=Page();final a=Completer<DevicePresence?>();DevicePresenceClient.pending=a;',
    ' final first=page._runPreflight("device-A");await Future<void>.delayed(Duration.zero);',
    ' final b=Completer<DevicePresence?>();DevicePresenceClient.pending=b;',
    ' final second=page._runPreflight("device-B");await Future<void>.delayed(Duration.zero);',
    ' b.complete(DevicePresence(ok:true,code:"ONLINE",nodeid:"device-B",online:true,fresh:true));await second;',
    ' a.complete(DevicePresence(ok:true,code:"ONLINE",nodeid:"device-A",online:true,fresh:true));await first;',
    ' assert(page._sessionNodeid=="device-B","late A must not replace B");',
    ' assert(page.starts.join(",")=="device-A,device-B");print("6 mobile preflight scenarios passed");',
    '}',
  ].join('\n');
  const file=path.join(dir,'check.dart');fs.writeFileSync(file,dart);
  const run=spawnSync(process.env.GROWTH_DART||'dart',['--enable-asserts',file],{encoding:'utf8',timeout:30000});
  assert.equal(run.status,0,String(run.error||'')+run.stdout+run.stderr);
  assert.match(run.stdout,/6 mobile preflight scenarios passed/);
});
