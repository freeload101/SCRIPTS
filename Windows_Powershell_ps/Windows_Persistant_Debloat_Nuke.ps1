#Requires -Version 5.1
# I made this because windows even after my debload scripts run Windows_choco* I still get stuff that comes back after updates... I will continue to add to this as more shit get injected back into windows ...

param([switch]$Worker)

$ErrorActionPreference = 'SilentlyContinue'
$TaskName   = 'SystemNuke'
$InstallDir = Join-Path $env:ProgramData 'SystemNuke'
$InstallPs1 = Join-Path $InstallDir 'SystemNuke.ps1'

# ---------------- WORKER ----------------
function Invoke-Nuke {
    function Set-Reg($p, $n, $v) {
        New-Item -Path $p -Force | Out-Null
        New-ItemProperty -Path $p -Name $n -Value $v -PropertyType DWord -Force | Out-Null
    }
    function Remove-Task($t) {
        $full = "$($t.TaskPath)$($t.TaskName)"
        Stop-ScheduledTask -InputObject $t | Out-Null
        Unregister-ScheduledTask -InputObject $t -Confirm:$false -ErrorAction SilentlyContinue
        if (Get-ScheduledTask -TaskPath $t.TaskPath -TaskName $t.TaskName -ErrorAction SilentlyContinue) {
            schtasks.exe /Change /TN $full /Disable | Out-Null   # fallback for protected tasks
        }
    }

    # --- CompatTelRunner / Compatibility Appraiser ---
    Get-ScheduledTask -TaskPath '\Microsoft\Windows\Application Experience\*' |
        Where-Object TaskName -in 'Microsoft Compatibility Appraiser','ProgramDataUpdater','StartupAppTask','PcaPatchDbTask' |
        ForEach-Object { Remove-Task $_ }

    $ifeo = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\CompatTelRunner.exe'
    New-Item -Path $ifeo -Force | Out-Null
    New-ItemProperty -Path $ifeo -Name Debugger -Value "$env:SystemRoot\System32\systray.exe" -PropertyType String -Force | Out-Null
    Set-Reg 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\DataCollection' 'AllowTelemetry' 0
    Get-Process CompatTelRunner | Stop-Process -Force

    # --- Firewall nag killer ---
    foreach ($p in 'HKLM:\SOFTWARE\Policies\Microsoft\Windows Defender Security Center\Notifications',
                   'HKLM:\SOFTWARE\Microsoft\Windows Defender Security Center\Notifications') {
        Set-Reg $p 'DisableNotifications' 1
        Set-Reg $p 'DisableEnhancedNotifications' 1
    }
    foreach ($prof in 'DomainProfile','StandardProfile','PublicProfile') {
        Set-Reg "HKLM:\SOFTWARE\Policies\Microsoft\WindowsFirewall\$prof" 'EnableFirewall' 0
    }
    netsh advfirewall set allprofiles state off | Out-Null

    # --- Edge / Chrome updaters: policies, services, tasks ---
    foreach ($p in 'HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate','HKLM:\SOFTWARE\Policies\Google\Update') {
        Set-Reg $p 'UpdateDefault' 0
        Set-Reg $p 'AutoUpdateCheckPeriodMinutes' 0
        Set-Reg $p 'DisableAutoUpdateChecksCheckboxValue' 1
    }
    Get-Service | Where-Object { $_.Name -match '^(edgeupdate|edgeupdatem|gupdate|gupdatem|GoogleUpdater(Internal)?Service.*)$' } |
        ForEach-Object {
            Stop-Service $_.Name -Force
            Set-Service $_.Name -StartupType Disabled
            sc.exe config $_.Name start= disabled | Out-Null
        }
    Get-ScheduledTask | Where-Object { $_.TaskName -like 'MicrosoftEdgeUpdate*' -or
                                        $_.TaskName -like 'GoogleUpdate*' -or
                                        $_.TaskName -like 'GoogleUpdater*' } |
        ForEach-Object { Remove-Task $_ }
}

if ($Worker) { Invoke-Nuke; return }

# ---------------- INSTALLER ----------------
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    return
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
if ($PSCommandPath -ne $InstallPs1) { Copy-Item $PSCommandPath $InstallPs1 -Force }

$action    = New-ScheduledTaskAction -Execute 'powershell.exe' `
             -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$InstallPs1`" -Worker"
$triggers  = @((New-ScheduledTaskTrigger -AtLogOn), (New-ScheduledTaskTrigger -AtStartup))   # AtLogOn w/o user = all users
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
             -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10)

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Force | Out-Null

Start-ScheduledTask -TaskName $TaskName
Write-Host "Installed '$TaskName' (runs as SYSTEM at startup and every logon)."
