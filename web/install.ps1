# Superstes CLI installer (Windows PowerShell 5.1+ and PowerShell 7).
#   iex (irm {{origin}}/install.ps1)
# Downloads the CLI tarball from the same site, checks its SHA-256 against /download/checksums.txt, then installs it
# with `npm i -g`. Nothing else is changed. Set $env:SUPERSTES_SITE to install from another copy of the site.
$ErrorActionPreference = 'Stop'
$site = if ($env:SUPERSTES_SITE) { $env:SUPERSTES_SITE } else { '{{origin}}' }
$site = $site.TrimEnd('/')
function Fail([string]$m) { Write-Host "superstes install: $m" -ForegroundColor Red; throw $m }

Write-Host "* superstes - installing from $site" -ForegroundColor Yellow
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node.js 20 or newer is required (https://nodejs.org)' }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Fail 'npm is required (it ships with Node.js)' }
$major = [int](& node -p "process.versions.node.split('.')[0]")
if ($major -lt 20) { Fail "Node.js $major found; 20 or newer is required" }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ('superstes-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$site/download/checksums.txt").Content
  if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
  $line = ($sums -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '^[0-9a-f]{64}  superstes-\d+\.\d+\.\d+\.tgz$' } | Select-Object -Last 1)
  if (-not $line) { Fail 'no CLI tarball listed in checksums.txt' }
  $want, $file = $line.Trim() -split '  ', 2
  $path = Join-Path $tmp $file
  Invoke-WebRequest -UseBasicParsing -Uri "$site/download/$file" -OutFile $path
  $got = (Get-FileHash -Algorithm SHA256 -Path $path).Hash.ToLower()
  if ($got -ne $want) { Fail "SHA-256 mismatch for $file (expected $want, got $got); not installing" }
  Write-Host "sha256 ok  $got  $file"
  & npm install --global --ignore-scripts --no-audit --no-fund $path
  if ($LASTEXITCODE -ne 0) { Fail "npm install failed ($LASTEXITCODE)" }
  Write-Host ('* installed: superstes ' + (& superstes --version)) -ForegroundColor Yellow
  Write-Host 'next: superstes setup    then: superstes'
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
