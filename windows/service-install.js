'use strict';

// This module never runs at import. The caller checks Windows / TEST identity,
// the signed package hashes and the authenticated owner before requesting UAC.
const path = require('path');

function psLiteral(value) {
  if (typeof value !== 'string' || /[\0\r\n"]/.test(value)) throw Error('invalid install argument');
  return "'" + value.replace(/'/g,"''") + "'";
}

function elevationCommand(exe, args) {
  // Start-Process joins an array of arguments with spaces, losing the quoting
  // around each path. Supply a single Windows command line. Escape trailing
  // backslashes before the closing double quote, then quote for PowerShell.
  const line = args.map(arg => {
    psLiteral(arg);
    return '"' + arg.replace(/\\+$/, end => end + end) + '"';
  }).join(' ');
  return [
    "$ErrorActionPreference='Stop'",
    'try {',
    '  $process = Start-Process -FilePath ' + psLiteral(exe) +
      " -ArgumentList '" + line.replace(/'/g,"''") + "' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ErrorAction Stop",
    '  if ($null -eq $process -or $null -eq $process.ExitCode) { exit 1 }',
    '  exit ([int]$process.ExitCode)',
    '} catch {',
    '  for ($err = $_.Exception; $null -ne $err; $err = $err.InnerException) {',
    '    if ($err.NativeErrorCode -eq 1223 -or ($err.HResult -band 65535) -eq 1223) { exit 1223 }',
    '  }',
    '  exit 1',
    '}',
  ].join('\n');
}

// The observation deadline only ends the UI wait. Keep the elevated installer
// and its completion observer alive, including after a user-visible timeout.
function observe(child, timeoutMs) {
  let notify, finish;
  const visible = new Promise(resolve => { notify = resolve; });
  const completed = new Promise(resolve => { finish = resolve; });
  let done = false;
  const timer = setTimeout(() => notify({timedOut:true, code:null, error:null}),timeoutMs);
  function end(result) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    notify(result);
    finish(result);
  }
  if (!child || typeof child.on !== 'function' || !child.stdout || !child.stderr) {
    end({unobserved:true,code:null,error:null});
    return {visible,completed};
  }
  child.on('error',error => end({code:null,error,timedOut:false}));
  child.on('close',code => end({code,error:null,timedOut:false}));
  // Drain both pipes without persisting account names or installation paths.
  child.stdout.on('data',() => {});
  child.stderr.on('data',() => {});
  return {visible,completed};
}

function outcome(result) {
  if (result.unobserved) return {ok:false,reason:'install-unconfirmed'};
  if (result.timedOut) return {ok:false,reason:'install-timeout'};
  if (result.error) return {ok:false,reason:'launch-failed'};
  if (result.code === 1223) return {ok:false,reason:'user-cancelled'};
  if (result.code === 1618) return {ok:false,reason:'install-busy'};
  if (result.code === 2) return {ok:false,reason:'lea-degraded'};
  if (result.code === 0) return {ok:true,reason:'installed'};
  return {ok:false,reason:'install-failed'};
}

// Only a bounded, read-only probe. SCM state alone does not prove the
// dispatcher has enrolled this device or that the account can control it.
async function inspect({fs,childProcess,sysPrograms,programFiles,owner,onRegisteredNode}) {
  const result = {files:false,running:false,leaRunning:false,registered:false,
    ownerVerified:false,registration:'missing'};
  if (!programFiles) return {...result,probeFailed:true};
  const parent = path.join(programFiles,'QFRemote');
  const folder = path.join(parent,'Lock');
  const manifest = path.join(folder,'device.json');
  if (!fs.existsSync(manifest)) {
    // A locked-down file must not look like a clean first installation.
    if (fs.statSync) {
      try { fs.statSync(manifest); result.registration='unreadable'; }
      catch (error) { if (error?.code !== 'ENOENT') result.registration='unreadable'; }
    }
    return result;
  }
  try {
    const record = JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,''));
    if (!record || !record.ownerUsername || typeof record.ownerUsername !== 'string') {
      result.registration='unreadable';
    } else if (!owner || record.ownerUsername !== owner) {
      result.registration='owner-mismatch';
    } else {
      result.ownerVerified=true;
      const address = typeof record.serverHost === 'string' && record.serverHost.trim() &&
        Number.isInteger(record.serverPort) && record.serverPort>0 && record.serverPort<=65535;
      const node = typeof record.nodeId==='string' && record.nodeId.replace(/^node\/\//,'').trim();
      const key = path.join(folder,'dispatcher-pubkey.txt');
      result.registered=!!(address && node && fs.existsSync(key) && fs.readFileSync(key,'utf8').trim());
      result.registration=result.registered ? 'configured' : 'incomplete';
      if (result.registered && onRegisteredNode) onRegisteredNode(node);
    }
    result.files=fs.existsSync(path.join(parent,'QFSysHelper.exe')) &&
      ['QFLockService.exe','QFLockUI.exe','qf-lockctl.exe','qf-lockupdater.exe']
        .every(name=>fs.existsSync(path.join(folder,name)));
  } catch (_) { result.registration='unreadable'; return result; }
  if (!result.files || !result.ownerVerified) return result;
  const probe = "$ErrorActionPreference='Stop'; foreach ($name in 'QFLockSvc','QFSysHelper','QFRLEA') { " +
    "$svc=Get-Service -Name $name -ErrorAction SilentlyContinue; if ($svc -and $svc.Status -eq 'Running') { $name } }";
  const running = await new Promise(resolve => {
    childProcess.execFile(sysPrograms.powershellPath(),['-NoProfile','-NonInteractive','-Command',probe],
      {windowsHide:true,cwd:sysPrograms.safeCwd(),timeout:8000,encoding:'utf8'},
      (error,stdout) => resolve(error ? null : new Set(String(stdout).trim().split(/\s+/))));
  });
  if (!running) { result.probeFailed=true; return result; }
  result.running=running.has('QFLockSvc') && running.has('QFSysHelper');
  result.leaRunning=running.has('QFRLEA');
  return result;
}

// An already-running operation is shared even when initiated by a second
// manual repair. After a timeout the caller can query status but cannot launch
// a second installer until the first process has really exited.
function exclusive(scope, start) {
  if (scope.pending) return scope.pending;
  let completion;
  const hold = promise => { completion = promise; };
  const operation = Promise.resolve().then(()=>start(hold));
  scope.pending=operation;
  const release = () => { if (scope.pending === operation) scope.pending=null; };
  const settled = () => { if (completion) completion.then(release,release); else release(); };
  operation.then(settled,settled);
  return operation;
}

// Execute read-only SCM and registry queries off the Electron main thread.
// Missing entries have documented exit codes. Launch failures and timeouts
// must not be mistaken for a missing service and trigger an elevation prompt.
function query(cp, sysPrograms, exe, args, missingCode) {
  return new Promise((resolve,reject) => {
    cp.execFile(exe,args,{windowsHide:true,cwd:sysPrograms.safeCwd(),timeout:5000,encoding:'utf8'},
      (error,output) => {
        if (!error) return resolve(String(output || ''));
        if (!error.killed && !error.signal && missingCode !== null && error.code === missingCode) return resolve(null);
        reject(new Error('service-check-failed'));
      });
  });
}

// The current installer registers LEA in the application directory. A leftover
// Program Files copy is not evidence that SCM is using that service binary.
// Keep paths out of stdout and logs. UTF-16LE avoids code page conversion for
// usernames with non-ASCII characters. Read only the expected local directory.
async function nativeAgentMatches({cp,sysPrograms,dir,sha256File}) {
  const names = ['QFRLEA.exe','qf-lea-client.exe','QFUserHelper.exe'];
  const hashes = names.map(name => sha256File(path.join(dir,name)));
  if (!hashes.every(hash=>/^[a-f0-9]{64}$/i.test(hash))) return false;
  const expected = names.map((name,i)=>name+'='+hashes[i]).join(';');
  const script = [
    "$ErrorActionPreference='Stop'",
    "$root=" + psLiteral(dir),
    "$record=Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\QFR\\LEA'",
    "$agent=Get-ItemProperty -LiteralPath 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\QFRLEA'",
    "$image=([string]$agent.ImagePath).Trim().Trim([char]34)",
    "$ok=$record.installState -eq 'Installed' -and $record.installDir -eq $root -and",
    "    $image -eq (Join-Path $root 'QFRLEA.exe') -and",
    "    $record.fileHashes -eq " + psLiteral(expected),
    "if ($ok) { 'verified' } else { 'mismatch' }"
  ].join('\n');
  const encoded = Buffer.from(script,'utf16le').toString('base64');
  const result = await query(cp,sysPrograms,sysPrograms.powershellPath(),
    ['-NoProfile','-NonInteractive','-EncodedCommand',encoded],null);
  if (!result || !/^(verified|mismatch)$/.test(result.trim())) throw Error('service-check-failed');
  return result.trim()==='verified';
}

module.exports={nativeAgentMatches,query,elevationCommand,observe,outcome,inspect,exclusive};
