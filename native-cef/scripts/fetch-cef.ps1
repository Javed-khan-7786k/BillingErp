$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$ThirdPartyDir = Join-Path $RootDir "third_party"
$CefDir = Join-Path $ThirdPartyDir "cef"

if (Test-Path (Join-Path $CefDir "CMakeLists.txt")) {
    Write-Host "CEF binary distribution already present at $CefDir"
    exit 0
}

New-Item -ItemType Directory -Force -Path $ThirdPartyDir | Out-Null

Write-Host "Fetching CEF binary index from Spotify CDN..."
$IndexUrl = "https://cef-builds.spotifycdn.com/index.json"
$Index = Invoke-RestMethod -Uri $IndexUrl -UseBasicParsing

$Win64Versions = $Index.windows64.versions
if (-not $Win64Versions) {
    throw "Could not locate windows64 versions in CEF index."
}

# Pick latest stable/standard distribution
$Selected = $Win64Versions | Select-Object -First 1
$FileEntry = $Selected.files | Where-Object { $_.type -eq "standard" } | Select-Object -First 1
if (-not $FileEntry) {
    $FileEntry = $Selected.files | Select-Object -First 1
}

$DownloadUrl = "https://cef-builds.spotifycdn.com/$($FileEntry.name)"
$ArchivePath = Join-Path $ThirdPartyDir $FileEntry.name

Write-Host "Downloading $($FileEntry.name)..."
Invoke-WebRequest -Uri $DownloadUrl -OutFile $ArchivePath -UseBasicParsing

Write-Host "Extracting CEF archive (requires tar.exe on Windows 10/11)..."
tar.exe -xjf $ArchivePath -C $ThirdPartyDir

$ExtractedFolder = Get-ChildItem -Directory $ThirdPartyDir | Where-Object { $_.Name -like "cef_binary_*" } | Select-Object -First 1
if (-not $ExtractedFolder) {
    throw "Extraction failed: cef_binary_* folder not found."
}

if (Test-Path $CefDir) { Remove-Item -Recurse -Force $CefDir }
Rename-Item -Path $ExtractedFolder.FullName -NewName "cef"
Remove-Item -Force $ArchivePath

Write-Host "CEF ready at $CefDir"
