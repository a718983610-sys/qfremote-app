# No service is installed by this test. Parse the original Windows PowerShell
# sources, run the exact report reader with temporary files and use isolated
# Task Scheduler fakes. Also exercises parser ordering on an empty machine.
$ErrorActionPreference = 'Stop'
function Parse-Source([string]$Name) {
  $errors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $PSScriptRoot "../$Name"), [ref]$null, [ref]$errors)
  if ($errors.Count) { throw ($errors | Out-String) }
  return $ast
}
function Get-TestFunction($Root, [string]$Name) {
  $fn = $Root.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $Name}, $true)
  if (-not $fn) { throw "Missing $Name" }
  return $fn
}
function Check([string]$Label, $Actual, $Expected) {
  if ($null -eq $Actual -or $Expected -cne $Actual) { throw "$Label expected $Expected saw $Actual" }
  Write-Output "PASS $Label"
}
$wrapper = Parse-Source 'install-system-services.ps1'
$install = Parse-Source 'install-lea.ps1'
. ([scriptblock]::Create((Get-TestFunction $wrapper 'Get-LeaInstallResult').Extent.Text))
$dir = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString())
$null = New-Item -ItemType Directory -Path $dir
try {
  $report = Join-Path $dir 'install-report.json'
  $marker = Join-Path $dir 'LEA_DEGRADED'
  $start = Get-Date
  $attempt = [Guid]::NewGuid().ToString()
  function Outcome([int]$code=0) { Get-LeaInstallResult $report $marker $start $code '3.0.0' $attempt }
  function Save-Report { $row | ConvertTo-Json -Depth 6 | Set-Content -Encoding UTF8 -LiteralPath $report }
  Check 'missing' (Outcome).State 'missing'
  '{}' | Set-Content -LiteralPath $report
  Check 'empty' (Outcome).State 'invalid'
  'bad json' | Set-Content -LiteralPath $report
  Check 'unreadable' (Outcome).State 'unreadable'
  $row = @{attempt_id=$attempt;status='ok';versions=@{main_version='3.0.0';lea_version='1';protocol_version='1'};
    checks=@{service_running=$true;service_present=$true;client_present=$true;version_bound=$true;ush_present=$true;ush_tasks=$true;all_ok=$true}}
  Save-Report
  Check 'complete' (Outcome).Ok $true
  Check 'nonzero exit' (Outcome 1).Ok $false
  'degraded' | Set-Content -LiteralPath $marker
  Check 'marker' (Outcome).Ok $false
  Remove-Item -LiteralPath $marker
  (Get-Item -LiteralPath $report).LastWriteTime = $start.AddMinutes(-5)
  Check 'stale' (Outcome).State 'stale'
  $row.attempt_id='previous'
  Save-Report
  Check 'same-second previous invocation' (Outcome).State 'other-attempt'
  $row.attempt_id=$attempt
  $row.versions.main_version='2.0.0'
  Save-Report
  Check 'wrong version' (Outcome).State 'version-mismatch'
  $row.versions.main_version='3.0.0'
  foreach ($field in @($row.checks.Keys)) {
    $row.checks[$field]=$false
    Save-Report
    Check $field (Outcome).State 'incomplete'
    $row.checks[$field]=$true
  }
  $row.checks.all_ok='true'
  Save-Report
  Check 'nonboolean' (Outcome).Ok $false
  $row.status='rolled-back'
  Save-Report
  Check 'rollback' (Outcome).State 'degraded'
  $entry=$install.Find({param($n) $n -is [System.Management.Automation.Language.IfStatementAst] -and $n.Extent.Text.StartsWith('if ($TasksOnly)')},$true)
  if ($entry) {
    foreach ($name in @('Register-AllUshTasks','Register-UshTaskForUser','Invoke-WithRetry','Test-LeaServiceAccount','Get-LeaInteractiveUsers')) {
      $fn=Get-TestFunction $install $name
      Check "defined before TasksOnly - $name" ($fn.Extent.EndOffset -lt $entry.Extent.StartOffset) $true
    }
    . ([scriptblock]::Create((Get-TestFunction $install 'Register-AllUshTasks').Extent.Text))
    . ([scriptblock]::Create((Get-TestFunction $install 'Invoke-WithRetry').Extent.Text))
    function Write-LeaLog {}
    function whoami.exe { return 'TEST\alice' }
    function Get-LeaInteractiveUsers { return @('TEST\alice','TEST\bob') }
    function Test-LeaServiceAccount { return $true }
    function Register-UshTaskForUser($user,$task,$target) {
      if ($failFor -eq $user) {throw 'scheduler unavailable'}
      $script:count++
    }
    $retryDelays=@(0,0)
    $installDir=$dir
    $ushExeName='helper.fixture'
    Check 'no helper' (Register-AllUshTasks) $false
    'fixture' | Set-Content -LiteralPath (Join-Path $dir $ushExeName)
    $script:count=0
    $failFor=''
    Check 'main and other user' (Register-AllUshTasks) $true
    Check 'two registrations' $script:count 2
    $failFor='TEST\alice'
    Check 'main failed' (Register-AllUshTasks) $false
    $failFor='TEST\bob'
    Check 'other user failed' (Register-AllUshTasks) $false
  }
} finally {Remove-Item -LiteralPath $dir -Recurse -Force}

# Read/write only a disposable manifest. Never execute service installation.
$lockInstall = Parse-Source 'privacy-lock/install.ps1'
foreach ($fnName in 'Get-LockRegistration','Save-LockRegistration') {
  . ([scriptblock]::Create((Get-TestFunction $lockInstall $fnName).Extent.Text))
}
$testFolder = Join-Path ([IO.Path]::GetTempPath()) ('qfr fixture ' + [Guid]::NewGuid().ToString())
$null = New-Item -ItemType Directory -Path $testFolder
try {
  $deviceFile = Join-Path $testFolder 'device.json'
  $fresh = Get-LockRegistration $deviceFile 'test-owner' '' '' 8443 $false
  Check 'no fabricated node on first install' $fresh.nodeId ''
  Check 'no fabricated host on first install' $fresh.serverHost ''
  $original = Get-LockRegistration $deviceFile 'test-owner' 'node//test1' 'test.invalid' 9443 $true
  Save-LockRegistration $deviceFile $original
  $next = Get-LockRegistration $deviceFile 'test-owner' '' '' 8443 $false
  Save-LockRegistration $deviceFile $next
  $saved = [IO.File]::ReadAllText($deviceFile) | ConvertFrom-Json
  Check 'upgrade preserves registered node' $saved.nodeId 'node//test1'
  Check 'upgrade preserves service host' $saved.serverHost 'test.invalid'
  Check 'upgrade preserves non-default port' $saved.serverPort 9443
  Check 'upgrade preserves owner' $saved.ownerUsername 'test-owner'
  Check 'atomic replacement leaves one file' @(Get-ChildItem -LiteralPath $testFolder).Count 1
  $explicit = Get-LockRegistration $deviceFile 'test-owner' '' '' 8443 $true
  Check 'an explicit port is honored' $explicit.serverPort 8443
  foreach ($text in @('{','[]','{"ownerUsername":"other"}','{"ownerUsername":"test-owner","serverPort":-1}',
      '{"ownerUsername":"test-owner","nodeId":{} }','{"ownerUsername":"test-owner","serverPort":"oops"}')) {
    [IO.File]::WriteAllText($deviceFile,$text)
    $rejected = $false
    try { $null = Get-LockRegistration $deviceFile 'test-owner' '' '' 8443 $false } catch { $rejected = $true }
    Check 'invalid or foreign manifest stopped' $rejected $true
    Check 'original bytes unchanged' ([IO.File]::ReadAllText($deviceFile)) $text
  }
} finally { Remove-Item -LiteralPath $testFolder -Recurse -Force }


. ([scriptblock]::Create((Get-TestFunction $wrapper 'Get-InstallOutcomeCode').Extent.Text))
Check 'fully installed exit' (Get-InstallOutcomeCode $true $true $true) 0
Check 'helper failure takes precedence' (Get-InstallOutcomeCode $false $true $false) 1
Check 'lock failure takes precedence' (Get-InstallOutcomeCode $true $false $true) 1
Check 'degraded agent is distinct from success' (Get-InstallOutcomeCode $true $true $false) 2
Check 'caller operation ID reaches the LEA verifier' ($wrapper.Extent.Text.Contains('$leaAttempt = $InstallAttempt')) $true
Check 'final state determines wrapper exit' ($wrapper.Extent.Text.Trim().EndsWith('exit $code')) $true

. ([scriptblock]::Create((Get-TestFunction $wrapper 'Test-NativeAgent').Extent.Text))
$folder = Join-Path ([IO.Path]::GetTempPath()) ('QFR test ' + [Guid]::NewGuid().ToString())
$null = New-Item -ItemType Directory -Path $folder
try {
  $names = 'QFRLEA.exe','qf-lea-client.exe','QFUserHelper.exe'
  $hashes = foreach ($name in $names) {
    $target = Join-Path $folder $name
    [IO.File]::WriteAllText($target,'fixture-only')
    $name + '=' + (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  [IO.File]::WriteAllText((Join-Path $folder 'version.json'),'{}')
  $image = '"' + (Join-Path $folder 'QFRLEA.exe') + '"'
  $record = @{installState='Installed';installDir=$folder;fileHashes=($hashes -join ';')}
  Check 'native install verified' (Test-NativeAgent $folder $record $image) $true
  Check 'wrong image path' (Test-NativeAgent $folder $record 'different') $false
  $record.installState='PendingRepair'
  Check 'pending not healthy' (Test-NativeAgent $folder $record $image) $false
  $record.installState='Installed'
  [IO.File]::WriteAllText((Join-Path $folder 'QFUserHelper.exe'),'updated')
  Check 'changed binary even at same version' (Test-NativeAgent $folder $record $image) $false
} finally { Remove-Item -LiteralPath $folder -Recurse -Force }
