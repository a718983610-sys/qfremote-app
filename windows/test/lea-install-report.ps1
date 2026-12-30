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
