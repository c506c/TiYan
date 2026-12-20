param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$nodeExe = Join-Path $project 'runtime\node.exe'
$logDir = Join-Path $project 'run'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
try {
    if (!(Test-Path -LiteralPath $nodeExe)) { throw 'Missing runtime/node.exe.' }
    if (!(Test-Path -LiteralPath (Join-Path $project 'apps\server\dist\index.js'))) { throw 'Missing server build. Run npm run build first.' }
    if (!(Test-Path -LiteralPath (Join-Path $project 'apps\web\dist\index.html'))) { throw 'Missing web build. Run npm run build first.' }
    $guardianPath = Join-Path $project 'guardian.mjs'
    Start-Process -FilePath $nodeExe -ArgumentList ('"' + $guardianPath + '"') -WorkingDirectory $project -WindowStyle Hidden | Out-Null
    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        try {
            $health = Invoke-RestMethod -Uri 'http://127.0.0.1:3099/api/health' -TimeoutSec 2
            if ($health.ok -and $health.name -eq 'TiYan') { $ready = $true; break }
        } catch {}
        Start-Sleep -Seconds 1
    }
    if (!$ready) { throw 'TiYan did not become ready. See run/server.log and run/guardian.log; check whether port 3099 is occupied.' }
    if (!$NoBrowser) { Start-Process 'http://127.0.0.1:3099/' }
    Write-Output 'TiYan ready: http://127.0.0.1:3099/'
    exit 0
} catch {
    $_ | Out-String | Add-Content -LiteralPath (Join-Path $logDir 'launcher.log')
    Write-Error $_ -ErrorAction Continue
    exit 1
}
