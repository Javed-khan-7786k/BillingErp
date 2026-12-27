
# =========================================
# PROJECT ZIP CREATOR
# Automatically excludes build & dep folders
# =========================================

$ErrorActionPreference = "Stop"

$ProjectPath = $PSScriptRoot
$ProjectName = Split-Path $ProjectPath -Leaf
$ParentPath  = Split-Path $ProjectPath -Parent
$ZipPath     = Join-Path $ParentPath "$ProjectName.zip"

$ExcludeFolders = @(
    "node_modules",
    ".git",
    ".next",
    ".nuxt",
    "dist",
    "build",
    "coverage",
    ".turbo"
)

Write-Host ""
Write-Host "==================================" -ForegroundColor Cyan
Write-Host "       PROJECT ZIP CREATOR" -ForegroundColor Yellow
Write-Host "==================================" -ForegroundColor Cyan

$TempPath = Join-Path $env:TEMP ("Project_Zip_" + [guid]::NewGuid().ToString("N").Substring(0, 8))

try {
    if (Test-Path -LiteralPath $ZipPath) {
        Remove-Item -LiteralPath $ZipPath -Force
    }

    New-Item -ItemType Directory -Path $TempPath -Force | Out-Null

    Write-Host "Preparing project files..." -ForegroundColor Yellow

    $Stack = [System.Collections.Generic.Stack[string]]::new()
    $Stack.Push($ProjectPath)
    $FileCount = 0

    while ($Stack.Count -gt 0) {
        $CurrentDir = $Stack.Pop()

        foreach ($SubDir in [System.IO.Directory]::GetDirectories($CurrentDir)) {
            $DirName = [System.IO.Path]::GetFileName($SubDir)
            if ($DirName -notin $ExcludeFolders) {
                $Stack.Push($SubDir)
            }
        }

        foreach ($File in [System.IO.Directory]::GetFiles($CurrentDir)) {
            $RelativePath = $File.Substring($ProjectPath.Length).TrimStart('\', '/')
            $Destination  = Join-Path $TempPath $RelativePath
            $DestFolder   = Split-Path $Destination -Parent

            if (-not (Test-Path -LiteralPath $DestFolder)) {
                New-Item -ItemType Directory -Path $DestFolder -Force | Out-Null
            }

            Copy-Item -LiteralPath $File -Destination $Destination -Force
            $FileCount++
        }
    }

    if ($FileCount -eq 0) {
        throw "No files found to zip."
    }

    Write-Host "Creating ZIP ($FileCount files)..." -ForegroundColor Yellow

    Compress-Archive `
        -Path (Join-Path $TempPath "*") `
        -DestinationPath $ZipPath `
        -CompressionLevel Optimal `
        -Force

    Write-Host ""
    Write-Host "ZIP CREATED SUCCESSFULLY!" -ForegroundColor Green
    Write-Host "Location: $ZipPath" -ForegroundColor Cyan
}
catch {
    Write-Host ""
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
}
finally {
    if (Test-Path -LiteralPath $TempPath) {
        Remove-Item -LiteralPath $TempPath -Recurse -Force -ErrorAction SilentlyContinue
    }
    Write-Host ""
    Write-Host "Press any key to exit..."
    try {
        $null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
    }
    catch {
        Read-Host "Press Enter to exit"
    }
}
