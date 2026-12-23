# Run on the disposable GitHub-hosted Windows runner after the MSVC build.
$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$base = "ChangjiStudio-$version-Windows-x86"
$root = Resolve-Path 'src-tauri/target/i686-pc-windows-msvc/release'
$setup = @(Get-ChildItem "$root/bundle/nsis" -Filter '*-setup.exe')
if ($setup.Count -ne 1) { throw "Expected one NSIS installer, found $($setup.Count)" }
function Assert-X86Gui([string]$Path) {
    $data = [IO.File]::ReadAllBytes($Path)
    $pe = [BitConverter]::ToInt32($data, 60)
    if ([BitConverter]::ToUInt32($data, $pe) -ne 0x4550 -or
        [BitConverter]::ToUInt16($data, $pe+4) -ne 0x14c -or
        [BitConverter]::ToUInt16($data, $pe+24) -ne 0x10b -or
        [BitConverter]::ToUInt16($data, $pe+92) -ne 2) {
        throw "Expected i386 PE32 GUI application at $Path"
    }
    Write-Host "Verified x86 PE32 GUI: $Path"
}
Assert-X86Gui "$root/changji.exe"
Assert-X86Gui $setup[0].FullName
New-Item -ItemType Directory -Path artifacts, $base | Out-Null
Copy-Item $setup[0].FullName "artifacts/$base-Setup.exe"
Copy-Item "$root/changji.exe" "$base/场记统筹.exe"
Get-ChildItem $root -File -Filter '*.dll' | Copy-Item -Destination $base
Copy-Item docs/Windows使用说明.txt "$base/使用说明.txt"
Compress-Archive -LiteralPath $base -DestinationPath "artifacts/$base-Portable.zip"
$testDir = Join-Path $env:RUNNER_TEMP 'smoke-x86'
Expand-Archive "artifacts/$base-Portable.zip" -DestinationPath $testDir
$exe = Join-Path $testDir "$base/场记统筹.exe"
Assert-X86Gui $exe
if ((Get-FileHash $exe).Hash -ne (Get-FileHash "$root/changji.exe").Hash) { throw 'Archive content mismatch' }
# A real native startup test on Windows catches missing loader and runtime dependencies.
$appRoot = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::ApplicationData)) 'studio.changji.desk'
$lock = Join-Path $appRoot 'workspace.lock'
$db = Join-Path $appRoot 'lan.sqlite3'
$identity = Join-Path $appRoot 'lan-device.key'
$process = Start-Process -FilePath $exe -PassThru
try {
    for ($i=0; $i -lt 60; $i++) {
        Start-Sleep -Seconds 1
        $process.Refresh()
        if ($process.HasExited) { throw "Exit during startup: $($process.ExitCode)" }
        if ($process.MainWindowHandle -ne 0 -and $process.MainWindowTitle -like '*场记统筹*') {
            if ($process.MainWindowTitle -like '*LAN initialization failed*') { throw $process.MainWindowTitle }
            if (-not ((Test-Path -LiteralPath $lock) -and (Test-Path -LiteralPath $db) -and (Test-Path -LiteralPath $identity))) { continue }
            if ((Get-Item -LiteralPath $identity).Length -ne 64 -or (Get-Item -LiteralPath $db).Length -lt 512) { continue }
            Start-Sleep -Seconds 3
            $process.Refresh()
            if ($process.HasExited -or -not $process.Responding) { throw 'Window not responding' }
            Write-Host 'Native window is responsive and LAN settings are initialized'
            return
        }
    }
    throw "Startup timed out. Window=$($process.MainWindowTitle) Lock=$(Test-Path -LiteralPath $lock) SQLite=$(Test-Path -LiteralPath $db) Identity=$(Test-Path -LiteralPath $identity)"
} finally {
    if (-not $process.HasExited) {
        $null = $process.CloseMainWindow()
        if (-not $process.WaitForExit(5000)) { $process.Kill() }
    }
}
