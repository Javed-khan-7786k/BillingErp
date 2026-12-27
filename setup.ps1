[CmdletBinding()]
param(
    [switch]$Start
)

$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw 'Node.js (LTS) is required. Install it from https://nodejs.org/ and run this script again.'
}

Set-Location -LiteralPath $projectRoot

foreach ($template in @('.env.example', 'backend/.env.example')) {
    $target = $template -replace '\\.example$', ''
    if ((Test-Path -LiteralPath $template) -and -not (Test-Path -LiteralPath $target)) {
        Copy-Item -LiteralPath $template -Destination $target
        Write-Host "Created $target from its example file."
    }
}

Write-Host 'Installing dependencies from package-lock.json...'
npm ci
if ($LASTEXITCODE -ne 0) { throw "npm ci failed (exit code $LASTEXITCODE)." }

Write-Host 'Building the project...'
npm run build
if ($LASTEXITCODE -ne 0) { throw "npm run build failed (exit code $LASTEXITCODE)." }

Write-Host 'Setup complete.' -ForegroundColor Green
Write-Host 'Run .\setup.ps1 -Start to launch the development server, or run npm run dev.'

if ($Start) {
    npm run dev
}
