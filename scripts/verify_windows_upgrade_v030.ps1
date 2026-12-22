# One-off CI smoke, never run against a user's desktop installation.
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted" -or
    $env:RUNNER_OS -ne "Windows" -or $env:GITHUB_REPOSITORY -ne "xyz-rainbow/xyz-speechstudio" -or
    [string]::IsNullOrWhiteSpace($env:RUNNER_TEMP)) {
    throw "Requires the official ephemeral GitHub-hosted Windows runner."
}
$root = Join-Path $env:RUNNER_TEMP "speechstudio-v030-upgrade"
if (Test-Path -LiteralPath $root) { throw "Refusing a previously used smoke directory." }
$candidate = Join-Path $env:RUNNER_TEMP "speechstudio-v030-incoming\SpeechStudio_0.3.0_Setup.exe"
$id = "{7E2A9C41-5B18-4F0D-A6E3-9D4C1B8F02A7}_is1"
$keys = @(
    "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$id",
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\$id",
    "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$id"
)
if (@($keys | Where-Object { Test-Path -LiteralPath $_ }).Count) {
    throw "Refusing a runner with a previously registered installation."
}
$null = New-Item -ItemType Directory -Path $root
$install = Join-Path $root "installed"
$old = Join-Path $root "SpeechStudio_0.2.4_Setup.exe"
function Assert-Sha([string]$Path, [string]$Expected) {
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ine $Expected) {
        throw "Unexpected SHA-256: $([IO.Path]::GetFileName($Path))"
    }
}
Assert-Sha $candidate "7DD5AB8507BF257701DF85B004F2EE0B35BA5DF5F86302A1614E91932CB8DF28"
Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/xyz-rainbow/xyz-speechstudio/releases/download/v0.2.4/SpeechStudio_0.2.4_Setup.exe" -OutFile $old -TimeoutSec 180
Assert-Sha $old "E3DDEBA6C651E2E3509CB8846A37498BA2151709DADB0E9FD2916D4A4F17084C"
$env:SPEECHSTUDIO_DATA_DIR = Join-Path $root "synthetic-user-data"
$env:SPEECHSTUDIO_CACHE_DIR = Join-Path $root "synthetic-cache"
$null = New-Item -ItemType Directory -Path $env:SPEECHSTUDIO_DATA_DIR
$sentinel = Join-Path $env:SPEECHSTUDIO_DATA_DIR "synthetic-sample.txt"
Set-Content -LiteralPath $sentinel -Value "fixture only" -NoNewline

function Test-RegisteredInstall([string]$Setup, [string]$Version) {
    $log = Join-Path $root "install-$Version.log"
    $switches = @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/NOCLOSEAPPLICATIONS",
                  "/NORESTARTAPPLICATIONS", "/NOICONS", "/TASKS=", "/ALLUSERS", "/LANG=en",
                  ('/DIR="{0}"' -f $install), ('/LOG="{0}"' -f $log))
    $proc = Start-Process -FilePath $Setup -ArgumentList $switches -WindowStyle Hidden -PassThru
    if (-not $proc.WaitForExit(240000)) { throw "Setup $Version timed out." }
    if ($proc.ExitCode -ne 0) { throw "Setup $Version exit code $($proc.ExitCode)." }
    $entries = @($keys | Where-Object { Test-Path -LiteralPath $_ })
    if ($entries.Count -ne 1) { throw "Expected a single normal uninstall registration." }
    $entry = Get-ItemProperty -LiteralPath $entries[0]
    if ($entry.DisplayVersion -ne $Version) { throw "Setup registered wrong version." }
    if ($entry.InstallLocation.TrimEnd('\') -ine $install.TrimEnd('\')) {
        throw "Setup registered an unexpected install location."
    }
    $binary = Join-Path $install "speech-studio.exe"
    if (!(Test-Path -LiteralPath $binary -PathType Leaf)) { throw "Desktop binary missing." }
    Push-Location $install
    try {
        $python = Join-Path $install "runtime\python\python.exe"
        & $python -c "from backend.orchestrator import __version__; import sys; sys.exit(0 if __version__ == sys.argv[1] else 1)" $Version
        if ($LASTEXITCODE) { throw "Packaged backend version mismatch for $Version." }
        if ($Version -eq "0.2.4") {
            # The older release predates the bundled smoke script.
            & $python -c "from backend.orchestrator.main import app; import sys; sys.exit(0 if '/health' in app.openapi().get('paths', {}) else 1)"
        } else {
            & $python (Join-Path $install "scripts\smoke_boot_runtime.py") | Write-Host
        }
        if ($LASTEXITCODE) { throw "Packaged backend smoke failed for $Version." }
    } finally { Pop-Location }
    return (Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash
}
$before = Test-RegisteredInstall $old "0.2.4"
$after = Test-RegisteredInstall $candidate "0.3.0"
if ($after -eq $before) { throw "Desktop binary did not change during upgrade." }
if ((Get-Content -LiteralPath $sentinel -Raw) -ne "fixture only") { throw "Synthetic data not preserved." }
Write-Host "Verified normal in-place Windows Setup upgrade: 0.2.4 -> 0.3.0"