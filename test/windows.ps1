# Run only on a disposable GitHub-hosted Windows test machine.
$ErrorActionPreference = "Stop"
if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
    throw "This test installs and removes a copy on a disposable Windows CI runner."
}
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -Raw (Join-Path $root "package.json") | ConvertFrom-Json).version
$target = Join-Path $env:RUNNER_TEMP ("VoxelCraft-Test-" + [guid]::NewGuid().ToString("N"))
$portable = Join-Path $root "dist/VoxelCraft $version.exe"
$setup = Join-Path $root "dist/VoxelCraft Setup $version.exe"
$unpacked = Join-Path $root "dist/win-unpacked"
$game = "VoxelCraft.exe"
foreach ($binary in @($portable, $setup)) {
    if ((Get-Item $binary).Length -lt 50000000) { throw "Incomplete package at $binary" }
    & 7z t $binary | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Package integrity test failed." }
    Get-FileHash $binary -Algorithm SHA256 | Format-List
}
# Launch the actual portable wrapper with a separate temporary user profile.
# Only interact with the child belonging to this launcher on the hosted runner.
$profileRoot = Join-Path $env:RUNNER_TEMP ("VoxelCraft-Portable-" + [guid]::NewGuid().ToString("N"))
$profilePath = Join-Path $profileRoot "profile"
New-Item -ItemType Directory -Path $profileRoot | Out-Null
$start = [System.Diagnostics.ProcessStartInfo]::new()
$start.FileName = $portable
$start.UseShellExecute = $false
$start.Environment["APPDATA"] = $profileRoot
$start.Environment["LOCALAPPDATA"] = $profileRoot
$start.ArgumentList.Add("--user-data-dir=$profilePath")
$start.ArgumentList.Add("--use-angle=swiftshader")
$start.ArgumentList.Add("--enable-unsafe-swiftshader")
$launcher = [System.Diagnostics.Process]::Start($start)
$deadline = [DateTime]::UtcNow.AddSeconds(100)
$visible = $false
while ([DateTime]::UtcNow -lt $deadline -and -not $launcher.HasExited) {
    $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($launcher.Id) AND Name='VoxelCraft.exe'"
    foreach ($child in $children) {
        $gameWindow = Get-Process -Id $child.ProcessId -ErrorAction SilentlyContinue
        if ($gameWindow -and $gameWindow.MainWindowHandle -ne 0 -and $gameWindow.MainWindowTitle -eq "VoxelCraft") {
            $visible = $true
            break
        }
    }
    if ($visible) { break }
    Start-Sleep -Milliseconds 500
}
if (-not $visible) { throw "Portable launcher did not open a VoxelCraft window." }
if (-not (Test-Path $profilePath)) { throw "Portable test profile was not created." }
if (-not $gameWindow.CloseMainWindow()) { throw "Portable window did not accept a close request." }
if (-not $launcher.WaitForExit(45000) -or $launcher.ExitCode -ne 0) {
    throw "Portable launcher failed to close normally."
}
Write-Host "Verified portable launcher, game window and normal shutdown."

$installer = Start-Process -FilePath $setup -ArgumentList "/S /currentuser /D=$target" -Wait -PassThru
if ($installer.ExitCode -ne 0) { throw "Installer failed with code $($installer.ExitCode)." }
$installed = Join-Path $target $game
$uninstaller = Join-Path $target "Uninstall VoxelCraft.exe"
if (-not (Test-Path $installed) -or -not (Test-Path $uninstaller)) {
    throw "The expected per-user installation is missing."
}
foreach ($part in @($game, "resources/app.asar")) {
    $sourceHash = (Get-FileHash (Join-Path $unpacked $part) -Algorithm SHA256).Hash
    $installedHash = (Get-FileHash (Join-Path $target $part) -Algorithm SHA256).Hash
    if ($installedHash -ne $sourceHash) { throw "Installed file differs from build output ($part)." }
}
node (Join-Path $PSScriptRoot "desktop-smoke.js") $installed
if ($LASTEXITCODE -ne 0) { throw "Native game test failed." }
$removal = Start-Process -FilePath $uninstaller -ArgumentList "/S /currentuser" -Wait -PassThru
if ($removal.ExitCode -ne 0 -or (Test-Path $installed)) { throw "Uninstall failed." }
Write-Host "Verified both package archives, the installed application, relaunch and removal."
