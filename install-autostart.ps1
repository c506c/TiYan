$ErrorActionPreference = 'Stop'
$launcher = Join-Path $PSScriptRoot 'start-guardian.vbs'
$command = '"' + (Join-Path $env:WINDIR 'System32\wscript.exe') + '" "' + $launcher + '" /background'
New-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'TiYanServiceGuard' -Value $command -PropertyType String -Force | Out-Null
Write-Output 'TiYan existing sign-in startup entry updated.'
