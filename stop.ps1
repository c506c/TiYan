$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$guardian = Join-Path $project 'guardian.mjs'
$entry = Join-Path $project 'apps\server\dist\index.js'
$statePath = Join-Path $project 'run\processes.json'

function Test-CommandMatch($cmdLine, $targetPath) {
    if ([string]::IsNullOrEmpty($cmdLine)) { return $false }
    return $cmdLine.IndexOf($targetPath, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
}

function Get-TiYanProcesses {
    $all = @(Get-CimInstance Win32_Process -Filter "name = 'node.exe'")
    return @($all | Where-Object {
        (Test-CommandMatch $_.CommandLine $guardian) -or (Test-CommandMatch $_.CommandLine $entry)
    })
}

# 1) Try graceful STOP via guardian named pipe so server flushes SQLite WAL cleanly
$pipeFullName = $null
if (Test-Path -LiteralPath $statePath) {
    try {
        $meta = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($meta.pipe) { $pipeFullName = [string]$meta.pipe }
    } catch {}
}

if ($pipeFullName -and $pipeFullName.StartsWith('\\.\pipe\')) {
    $pipeName = $pipeFullName.Substring('\\.\pipe\'.Length)
    $client = $null
    try {
        $client = [System.IO.Pipes.NamedPipeClientStream]::new('.', $pipeName, [System.IO.Pipes.PipeDirection]::InOut)
        $client.Connect(1500)
        $writer = [System.IO.StreamWriter]::new($client)
        $writer.AutoFlush = $true
        $writer.WriteLine('STOP')
        $writer.Dispose()
    } catch {
        # Guardian pipe unavailable; fall through to process wait/kill
    } finally {
        if ($client) { $client.Dispose() }
    }
}

# 2) Wait up to 6 seconds for graceful exit before falling back to hard kill
for ($i = 0; $i -lt 12; $i++) {
    if ((Get-TiYanProcesses).Count -eq 0) {
        Write-Output 'TiYan stopped gracefully.'
        exit 0
    }
    Start-Sleep -Milliseconds 500
}

# 3) Fallback hard stop (case-insensitive match)
foreach ($item in (Get-TiYanProcesses)) {
    Stop-Process -Id $item.ProcessId -Force -ErrorAction SilentlyContinue
}
Write-Output 'TiYan stopped.'
