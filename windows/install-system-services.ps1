# QFRemote 系统服务首装（2.4.5，一次 UAC 装两件系统级活）
# ============================================================
# 由 App 首次登录后提权拉起（Start-Process -Verb RunAs，一次 UAC）：
#   ① QFSysHelper 服务（SYSTEM helper 最小安全版，见 syshelper/）；
#   ② QFLockSvc 锁服务（调锁组件 install.ps1，-Owner 必填）。
# 调用方（main.js maybeInstallSystemServices）在拉起前已按
# whitelist.json 验过本脚本、QFSysHelper.exe、锁 install.ps1 与
# install-lea.ps1 的 SHA-256（H20：5 件），hash 不对绝不拉起；LEA 段
# 执行前再把 install-lea.ps1 的哈希对一次 -LeaScriptHash（双重门）。
# 本脚本自身只做固定动作：停旧服务→拷文件→sc create→sc start→调锁安装，
# 不接受除 -Owner/-HelperExe/-LockDir/-LeaDir/-LeaScriptHash/-MainVersion/-InstallAttempt 之外的任何参数，
# 不执行任何其他脚本。
# 失败能回滚：helper 安装失败时 sc delete＋删文件；锁安装失败时
# helper 保留（可独立重试），只记日志＋exit 1。
# 日志：%TEMP%\qf-system-install.log（本地时间）。
param(
  [Parameter(Mandatory = $true)][string]$Owner,
  [Parameter(Mandatory = $true)][string]$HelperExe,
  [Parameter(Mandatory = $true)][string]$LockDir,
  [string]$LeaDir = '', # LEA 随包暂存目录（$INSTDIR\LEA）；未传时按 HelperExe 旁的 LEA 目录推导；缺失即跳过 LEA，不阻塞
  [string]$LeaScriptHash = '', # H20：install-lea.ps1 的期望 SHA-256（main.js 按 whitelist.json 传来）；提供时本段执行前再验一次，不对则跳过 LEA 段；未提供时记日志后继续（保兼容旧版 main.js）
  [string]$InstallAttempt = '',
  [string]$MainVersion = '' # r13 minor ②：主程序版本号（main.js 传来），转传 install-lea.ps1 写 version.json 的 main_version；未传时沿用 install-lea.ps1 默认 ''（保兼容旧版 main.js；旧版 backfill 会把 main_version 写空，r12 实证）
)

$ErrorActionPreference = 'Stop'
$logFile = Join-Path $env:TEMP 'qf-system-install.log'
# An old report (including a successful one from the same second) cannot
# establish success for this invocation. Only use explicit JSON booleans.
function Get-LeaInstallResult([string]$ReportFile, [string]$MarkerFile,
    [DateTime]$StartedAt, [int]$ExitCode, [string]$Version, [string]$Attempt) {
  $state = 'missing'
  $marker = $true
  try {
    $marker = Test-Path -LiteralPath $MarkerFile -ErrorAction Stop
    if (Test-Path -LiteralPath $ReportFile -ErrorAction Stop) {
      $item = Get-Item -LiteralPath $ReportFile -ErrorAction Stop
      if ($item.LastWriteTime -lt $StartedAt.AddSeconds(-2)) {
        $state = 'stale'
      } elseif ($item.Length -gt 1048576) {
        $state = 'unreadable'
      } else {
        $row = Get-Content -LiteralPath $ReportFile -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if ($null -eq $row -or $row -is [array] -or $row.status -isnot [string] -or [string]::IsNullOrWhiteSpace($row.status)) {
          $state = 'invalid'
        } elseif ($row.status -cne 'ok') {
          $state = 'degraded'
        } elseif (-not $Attempt -or $row.attempt_id -isnot [string] -or $row.attempt_id -cne $Attempt) {
          $state = 'other-attempt'
        } elseif ([string]::IsNullOrWhiteSpace($Version) -or $row.versions.main_version -isnot [string] -or
            $row.versions.main_version -cne $Version -or -not $row.versions.lea_version -or -not $row.versions.protocol_version) {
          $state = 'version-mismatch'
        } else {
          $state = 'ok'
          foreach ($field in @('service_running', 'service_present', 'client_present', 'version_bound', 'ush_present', 'ush_tasks', 'all_ok')) {
            if ($row.checks.$field -isnot [bool] -or -not $row.checks.$field) {
              $state = 'incomplete'
              break
            }
          }
        }
      }
    }
  } catch { $state = 'unreadable' }
  return [pscustomobject]@{
    Ok = ($state -eq 'ok' -and $ExitCode -eq 0 -and -not $marker)
    State = $state
    Marker = $marker
    ExitCode = $ExitCode
  }
}

function Write-InstallLog([string]$s) {
  try {
    $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $s
    Add-Content -Path $logFile -Value $line
  } catch { }
}
# A1 records the installed binary paths and all three file hashes. A running
# service with a matching display version is insufficient after a same-version update.
function Test-NativeAgent([string]$Root, $Record, [string]$ImagePath) {
  if (!$Record -or $Record.installState -ne 'Installed' -or $Record.installDir -ne $Root -or
      $ImagePath.Trim().Trim([char]34) -ne (Join-Path $Root 'QFRLEA.exe')) { return $false }
  if (!(Test-Path -LiteralPath (Join-Path $Root 'version.json') -PathType Leaf)) { return $false }
  $parts = foreach ($name in 'QFRLEA.exe','qf-lea-client.exe','QFUserHelper.exe') {
    $file = Join-Path $Root $name
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { return $false }
    $name + '=' + (Get-FileHash -LiteralPath $file -Algorithm SHA256 -ErrorAction Stop).Hash
  }
  return ($Record.fileHashes -eq ($parts -join ';'))
}

function Get-InstallOutcomeCode([bool]$HelperOk,[bool]$LockOk,[bool]$LeaOk) {
  if (!$HelperOk -or !$LockOk) { return 1 }
  if (!$LeaOk) { return 2 }
  return 0
}
if (!$InstallAttempt) { $InstallAttempt = [Guid]::NewGuid().ToString() }
if ($InstallAttempt -notmatch '^[0-9a-fA-F-]{36}$') { throw 'Invalid install attempt' }
# Serialize elevated installers even if the desktop restarts while one is active.
$installGuard = New-Object Threading.Mutex($false, 'Global\QFRemote.SystemServices.Install')
try { $ownsInstall = $installGuard.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $ownsInstall = $true }
if (!$ownsInstall) { exit 1618 }
Write-InstallLog ('QFRemote system services install start attempt=' + $InstallAttempt)
$leaOk = $false
# Check mandatory package files before stopping a working service.
if (!(Test-Path -LiteralPath $HelperExe -PathType Leaf) -or
    !(Test-Path -LiteralPath (Join-Path $LockDir 'install.ps1') -PathType Leaf)) {
  Write-InstallLog 'system services package incomplete'
  exit 1
}
foreach ($file in 'QFLockService.exe','QFLockUI.exe','qf-lockctl.exe','qf-lockupdater.exe') {
  if (!(Test-Path -LiteralPath (Join-Path (Join-Path $LockDir 'app') $file) -PathType Leaf)) {
    Write-InstallLog 'lock package incomplete'
    exit 1
  }
}

$helperName = 'QFSysHelper'
$helperDir = Join-Path $env:ProgramFiles 'QFRemote'
$helperTarget = Join-Path $helperDir 'QFSysHelper.exe'

try {
  # ---- ① QFSysHelper ----
  $old = Get-Service -Name $helperName -ErrorAction SilentlyContinue
  if ($old) {
    try { Stop-Service -Name $helperName -Force -ErrorAction Stop } catch { }
    Start-Sleep -Seconds 2
    sc.exe delete $helperName | Out-Null
    Start-Sleep -Seconds 1
    Write-InstallLog 'old QFSysHelper removed'
  }
  if (-not (Test-Path -LiteralPath $HelperExe)) {
    Write-InstallLog 'FATAL helper exe not found'
    exit 1
  }
  New-Item -ItemType Directory -Force -Path $helperDir | Out-Null
  Copy-Item -LiteralPath $HelperExe -Destination $helperTarget -Force
  Write-InstallLog 'helper exe copied'
  sc.exe create $helperName binPath= "`"$helperTarget`"" start= auto DisplayName= "QFRemote 系统助手" | Out-Null
  sc.exe description $helperName "QFRemote 系统助手：只执行白名单内的两件系统级活（agent 自愈、锁服务安装），不执行任意脚本。" | Out-Null
  sc.exe failure $helperName reset= 86400 actions= restart/5000/restart/5000/restart/5000 | Out-Null
  Start-Service -Name $helperName -ErrorAction Stop
  Start-Sleep -Seconds 2
  $svc = Get-Service -Name $helperName -ErrorAction Stop
  if ($svc.Status -ne 'Running') {
    Write-InstallLog 'FATAL helper service not running after start'
    throw 'helper not running'
  }
  Write-InstallLog 'QFSysHelper installed and running'
} catch {
  Write-InstallLog ('helper install failed: ' + $_.Exception.Message)
  try { sc.exe stop $helperName | Out-Null } catch { }
  try { sc.exe delete $helperName | Out-Null } catch { }
  try { if (Test-Path -LiteralPath $helperTarget) { Remove-Item -LiteralPath $helperTarget -Force } } catch { }
  Write-InstallLog 'helper install rolled back'
  exit 1
}

# ---- ② QFLockSvc（调锁组件 install.ps1） ----
# 2026-11-11 缺陷③修复：返回码不可单独作为安装成功的判据——
# Lock\install.ps1 曾 exit 0 但服务实际 1060，主日志却记了 installed。
# 此处要求同时满足“子脚本 exit 0 且服务存在且 Running”
# 才算装成；任一不满足即记失败并 exit 1（helper 保留，可独立重试）。
try {
  $lockInstall = Join-Path $LockDir 'install.ps1'
  if (-not (Test-Path -LiteralPath $lockInstall)) {
    Write-InstallLog 'lock install.ps1 not found, skipping lock service (helper kept)'
    exit 1
  }
  Write-InstallLog 'installing QFLockSvc'
  & $lockInstall -Owner $Owner
  $lockExit = $LASTEXITCODE
  $lockSvc = Get-Service -Name 'QFLockSvc' -ErrorAction SilentlyContinue
  $lockRunning = ($null -ne $lockSvc) -and ($lockSvc.Status -eq 'Running')
  if (-not $lockRunning) {
    $lockState = 'missing'
    if ($null -ne $lockSvc) { $lockState = [string]$lockSvc.Status }
    Write-InstallLog ('lock install FAILED: QFLockSvc not running (state=' + $lockState + ', install.ps1 exit=' + $lockExit + ') (helper kept)')
    exit 1
  }
  if ($lockExit -ne 0) {
    Write-InstallLog ('lock install failed despite a running service, exit=' + $lockExit)
    exit 1
  }
  Write-InstallLog 'QFLockSvc installed and running'
} catch {
  Write-InstallLog ('lock install threw: ' + $_.Exception.Message + ' (helper kept)')
  exit 1
}

# ---- ③ QFRLEA（LEA 服务端/安装器线，Stage 1 MVP） ----
# install-lea.ps1 自行重试 3 次（5s/15s/45s），仍失败写 LEA_DEGRADED 标记
# 并 exit 1（5ad5bc6 问题 6：退出码即失败信号）；本段只读标记/报告、
# 只记日志，自身仍 exit 0，主程序照常继续。
# H20 已解决：install-lea.ps1 已纳入 whitelist.json（5 件），main.js
# 拉起前已验过一次；本段执行前再按 -LeaScriptHash 对一次（双重门）。
try {
  # F1（深查发现）：$LeaDir 未传时的旧推导（HelperExe 旁的 LEA 目录）在打
  # 包形态下恒不存在——SEC_LEA 把载荷装到 $INSTDIR\LEA，与 helperExe
  # （resources/ 内）无关；主程序打包形态下已显式传 -LeaDir。此处回退
  # 先读安装位置注册表（InstallLocation，安装目录可改时仍准），最后才
  # 沿用旧推导（兼容旧版主程序）。
  if (-not $LeaDir) {
    try {
      $instLoc = (Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote' -ErrorAction Stop).InstallLocation
      if ($instLoc) { $LeaDir = Join-Path $instLoc 'LEA' }
    } catch { }
  }
  if (-not $LeaDir) { $LeaDir = Join-Path (Split-Path -Parent $HelperExe) 'LEA' }
  $leaScript = Join-Path $LeaDir 'install-lea.ps1'
  # A1（2026-11-13）：安装器已在首装时装好 LEA 服务且健康时跳过本段——
  # 本段是登录后补装／修复路径，健康时重装一遍只是无谓停服。判据：
  # 服务 RUNNING＋无 LEA_DEGRADED 标记＋注册表版本＝包内 version.txt。
  $leaAlreadyHealthy = $false
  $nativeInstall = Test-Path -LiteralPath (Join-Path $LeaDir 'version.json') -PathType Leaf
  try {
    $leaSvcRunning = (Get-Service -Name 'QFRLEA' -ErrorAction Stop).Status -eq 'Running'
    $leaMarkerGone = !(Test-Path -LiteralPath (Join-Path $env:ProgramData 'QFR\LEA\LEA_DEGRADED'))
    $record = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\QFR\LEA' -ErrorAction Stop
    $image = (Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\QFRLEA' -ErrorAction Stop).ImagePath
    $leaRegVer = $record.version
    $leaPkgVer = (Get-Content -LiteralPath (Join-Path $LeaDir 'version.txt') -TotalCount 1 -ErrorAction Stop).Trim()
    $leaAlreadyHealthy = $leaSvcRunning -and $leaMarkerGone -and $leaRegVer -and $leaPkgVer -and
      ($leaRegVer -eq $leaPkgVer) -and (Test-NativeAgent $LeaDir $record $image)
  } catch { $leaAlreadyHealthy = $false }
  if ($leaAlreadyHealthy) {
    $leaOk = $true
    Write-InstallLog ('LEA install skipped: already installed by setup (version ' + $leaRegVer + ')')
  } elseif ($nativeInstall) {
    # Never replace the per-application SCM registration with a legacy
    # Program Files install. The native package owns its own repair.
    Write-InstallLog 'LEA native installation needs repair'
  } elseif (-not (Test-Path -LiteralPath $leaScript)) {
    Write-InstallLog ('LEA install skipped: install-lea.ps1 not found at ' + $leaScript)
  } else {
    $leaHashOk = $true
    if ($LeaScriptHash) {
      try {
        $actualLeaHash = (Get-FileHash -LiteralPath $leaScript -Algorithm SHA256).Hash
        if ($actualLeaHash.ToLower() -ne $LeaScriptHash.ToLower()) {
          Write-InstallLog 'LEA install skipped: install-lea.ps1 hash mismatch'
          $leaHashOk = $false
        }
      } catch {
        Write-InstallLog ('LEA install skipped: cannot hash install-lea.ps1 err=' + $_.Exception.Message)
        $leaHashOk = $false
      }
    } else {
      Write-InstallLog 'LEA install: no -LeaScriptHash provided, relying on caller whitelist check'
    }
    if ($leaHashOk) {
      $leaDataDir = Join-Path $env:ProgramData 'QFR\LEA'
      $leaReportFile = Join-Path $leaDataDir 'install-report.json'
      # r10（F2）：调用前先清旧报告。否则 install-lea 本次没写成报告时，
      # 本段读到的是 r8 旧报告（status=ok），会误报“report ok”。
      # 清不掉（空 DACL 下 Remove-Item 也拒绝）时改名 .bak；清不掉也不
      # 阻塞调用——本次判读另有新鲜度核验（见下，报告须是本次调用后写的）。
      if (Test-Path -LiteralPath $leaReportFile) {
        try {
          Remove-Item -LiteralPath $leaReportFile -Force -ErrorAction Stop
          Write-InstallLog 'LEA stale report cleared'
        } catch {
          try {
            $leaStaleBak = $leaReportFile + '.stale-' + (Get-Date -Format 'yyyyMMddHHmmss')
            Move-Item -LiteralPath $leaReportFile -Destination $leaStaleBak -Force -ErrorAction Stop
            Write-InstallLog ("LEA stale report renamed to " + $leaStaleBak)
          } catch {
            Write-InstallLog ('LEA stale report could not be cleared (continuing; report will be judged by readability): ' + $_.Exception.Message)
          }
        }
      }
      $leaAttempt = $InstallAttempt
      $leaInvokeAt = Get-Date
      Write-InstallLog ('installing QFRLEA mainVersion=' + $MainVersion)
      & $leaScript -LeaDir $LeaDir -MainVersion $MainVersion -InstallAttempt $leaAttempt
      $leaExit = $LASTEXITCODE
      $leaMarkerFile = Join-Path $leaDataDir 'LEA_DEGRADED'
      $result = Get-LeaInstallResult $leaReportFile $leaMarkerFile $leaInvokeAt $leaExit $MainVersion $leaAttempt
      if (-not $result.Ok) {
        Write-InstallLog ('LEA install FAILED (install-lea exit=' + $result.ExitCode + ' report=' + $result.State + ' marker=' + $result.Marker + ')')
      } else {
        $leaOk = $true
        Write-InstallLog ('LEA install ok (install-lea exit=' + $result.ExitCode + ' report=' + $result.State + ')')
      }
    }
  }
} catch {
  Write-InstallLog ('LEA install threw (non-blocking): ' + $_.Exception.Message)
}

# A zero launcher exit cannot override an incomplete installation. Preserve
# working components and signal a degraded LEA separately to the desktop.
$helperFinal = Get-Service -Name 'QFSysHelper' -ErrorAction SilentlyContinue
$lockFinal = Get-Service -Name 'QFLockSvc' -ErrorAction SilentlyContinue
$leaFinal = Get-Service -Name 'QFRLEA' -ErrorAction SilentlyContinue
$code = Get-InstallOutcomeCode ($helperFinal.Status -eq 'Running') ($lockFinal.Status -eq 'Running') ($leaOk -and $leaFinal.Status -eq 'Running')
Write-InstallLog ('QFRemote system services install done attempt=' + $InstallAttempt + ' exit=' + $code)
exit $code
