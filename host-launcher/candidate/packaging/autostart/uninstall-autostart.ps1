# QFRemote host launcher autostart removal (round13 candidate).
# Removes the logon task and stops a running launcher instance.
# State under %LOCALAPPDATA%\QFRemote\host (DPAPI key blob,
# bundles, presentation record) is left for the client uninstaller
# to delete explicitly -- removing the task alone must not strand
# a pinned key nobody can rotate; see CONTRACT.md.
$ErrorActionPreference = 'Stop'

$task = Get-ScheduledTask -TaskName 'QFRemoteHostLauncher' `
    -ErrorAction SilentlyContinue
if ($task) {
    Stop-ScheduledTask -TaskName 'QFRemoteHostLauncher' `
        -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName 'QFRemoteHostLauncher' `
        -Confirm:$false
    Write-Host 'QFRemoteHostLauncher logon task removed'
} else {
    Write-Host 'QFRemoteHostLauncher task not present; nothing to do'
}
