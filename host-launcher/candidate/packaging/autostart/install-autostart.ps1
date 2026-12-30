# QFRemote host launcher autostart installer (round13 candidate).
# Registers the QFRemoteHostLauncher logon task for the CURRENT
# user (no admin: the agent must run in the interactive session for
# the consent popup, SendInput and DPAPI current-user key scope).
# Idempotent: re-running replaces the task definition.
# The client installer may call this or register the same task
# itself; uninstall-autostart.ps1 removes it. Uninstalling the
# client must also remove the task and %LOCALAPPDATA%\QFRemote\host
# state (key blob included) -- see CONTRACT.md.
param(
    [Parameter(Mandatory = $true)][string]$InstallDir,
    [Parameter(Mandatory = $true)][string]$NodeExe,
    [Parameter(Mandatory = $true)][string]$EnvFile
)
$ErrorActionPreference = 'Stop'

$launcher = Join-Path $InstallDir 'host-launcher.cjs'
foreach ($p in @($launcher, $NodeExe, $EnvFile)) {
    if (-not (Test-Path -LiteralPath $p)) {
        throw "required file not found: $p"
    }
}
# Fail loudly on partial provisioning now, not at next logon.
& $NodeExe $launcher check --env-file $EnvFile | Out-Host
if ($LASTEXITCODE -ne 0) { throw "host launcher check failed" }

$action = New-ScheduledTaskAction -Execute $NodeExe `
    -Argument "`"$launcher`" start --env-file `"$EnvFile`"" `
    -WorkingDirectory $InstallDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$trigger.Delay = 'PT15S'
$settings = New-ScheduledTaskSettingsSet `
    -MultipleInstances IgnoreNew `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME `
    -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName 'QFRemoteHostLauncher' `
    -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Force | Out-Null
Write-Host 'QFRemoteHostLauncher logon task registered for' $env:USERNAME
