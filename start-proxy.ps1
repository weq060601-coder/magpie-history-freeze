$ErrorActionPreference = 'Stop'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Node.js 20 or newer is required. Install Node.js, then reopen PowerShell.'
}
$nodeVersion = (& node --version).TrimStart('v').Split('.')[0]
if ([int]$nodeVersion -lt 20) { throw "Node.js 20 or newer is required; found v$(& node --version)." }

if (-not $env:TAAF_HOST) { $env:TAAF_HOST = '127.0.0.1' }
if (-not $env:TAAF_PORT) { $env:TAAF_PORT = '8789' }
if (-not $env:TAAF_UPSTREAM_BASE_URL) { $env:TAAF_UPSTREAM_BASE_URL = 'https://api.xingchiapi.com' }
if (-not $env:TAAF_PRIMARY_METRIC) { $env:TAAF_PRIMARY_METRIC = 'model_turns' }
if (-not $env:TAAF_MEASURED_LIMIT) { $env:TAAF_MEASURED_LIMIT = '100' }
if (-not $env:TAAF_BLOCK_TEXT_BYTES) { $env:TAAF_BLOCK_TEXT_BYTES = '24576' }

Write-Host "TAAF upstream: $env:TAAF_UPSTREAM_BASE_URL"
Write-Host "TAAF listener: http://$env:TAAF_HOST`:$env:TAAF_PORT"
Write-Host 'The 100-turn profile is provisional until the upstream limit probe is complete.'
node (Join-Path $PSScriptRoot 'proxy.mjs')
