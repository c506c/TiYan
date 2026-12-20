$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$guardian = Join-Path $project 'guardian.mjs'
$entry = Join-Path $project 'apps\server\dist\index.js'
$processes = @(Get-CimInstance Win32_Process -Filter "name = 'node.exe'")
foreach ($targetPath in @($guardian, $entry)) {
    foreach ($item in $processes) {
        if ($item.CommandLine -and $item.CommandLine.Contains($targetPath)) {
            Stop-Process -Id $item.ProcessId -ErrorAction SilentlyContinue
        }
    }
}
Write-Output 'TiYan stopped.'
