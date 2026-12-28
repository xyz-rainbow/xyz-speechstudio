# Download official speech.cpp release into runtime/bin/speech.cpp for installer packaging (Windows x86_64).
param(
    [string]$RootDir = "",
    [string]$Tag = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Root = if ($RootDir) { $RootDir } else { Split-Path -Parent $PSScriptRoot }
$DestDir = Join-Path $Root "runtime\bin\speech.cpp"
$Headers = @{
    "User-Agent" = "SpeechStudio-Packaging"
    "Accept" = "application/vnd.github+json"
}
$GhToken = if ($env:GITHUB_TOKEN) { $env:GITHUB_TOKEN } else { $env:GH_TOKEN }
if ($GhToken) {
    $Headers["Authorization"] = "Bearer $GhToken"
}

$ApiUrl = if ($Tag) {
    "https://api.github.com/repos/nyosegawa/speech.cpp/releases/tags/$Tag"
} else {
    "https://api.github.com/repos/nyosegawa/speech.cpp/releases/latest"
}
$Release = Invoke-RestMethod -Uri $ApiUrl -Headers $Headers
$Asset = $Release.assets | Where-Object { $_.name -match '^speech-.*-windows-x64-vulkan\.zip$' } | Select-Object -First 1
if (-not $Asset) {
    throw "No compatible Windows x64 Vulkan asset found in speech.cpp release $($Release.tag_name)."
}
$ExpectedDigest = [string]$Asset.digest
if (-not $ExpectedDigest.StartsWith("sha256:")) {
    throw "Release asset has no SHA-256 digest."
}
$ExpectedHex = $ExpectedDigest.Substring(7).ToLowerInvariant()

$TempDir = Join-Path $env:TEMP ("speechcpp-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TempDir | Out-Null
try {
    $ZipPath = Join-Path $TempDir $Asset.name
    Write-Host "[Speech Studio] Downloading $($Asset.name)..."
    Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $ZipPath -UseBasicParsing
    $ActualHex = (Get-FileHash -Algorithm SHA256 -LiteralPath $ZipPath).Hash.ToLowerInvariant()
    if ($ActualHex -ne $ExpectedHex) {
        throw "SHA-256 verification failed for $($Asset.name)."
    }
    $ExtractDir = Join-Path $TempDir "extracted"
    [System.IO.Compression.ZipFile]::ExtractToDirectory($ZipPath, $ExtractDir)
    $Exe = Get-ChildItem -Path $ExtractDir -Filter "speech.exe" -Recurse | Select-Object -First 1
    if (-not $Exe) {
        throw "Extracted archive does not contain speech.exe."
    }
    if (Test-Path -LiteralPath $DestDir) {
        Remove-Item -LiteralPath $DestDir -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
    Copy-Item -Path (Join-Path $Exe.DirectoryName "*") -Destination $DestDir -Recurse -Force
    @{
        engine = "speech.cpp"
        tag = [string]$Release.tag_name
        asset = [string]$Asset.name
        sha256 = $ExpectedHex
        installed_at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $DestDir "runtime_meta.json") -Encoding UTF8
    Write-Host "[Speech Studio] Verified and installed speech.cpp $($Release.tag_name) into $DestDir"
} finally {
    if (Test-Path -LiteralPath $TempDir) {
        Remove-Item -LiteralPath $TempDir -Recurse -Force
    }
}
