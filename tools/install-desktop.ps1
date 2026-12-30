# Install a self-contained Windows build without modifying the running version.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version
$source = Join-Path $root 'release\win-unpacked'
$program = 'GlassNote.exe'
$built = Get-Item -LiteralPath (Join-Path $source $program)
if ($version -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$' -or $built.VersionInfo.FileVersion -ne $version) {
    throw 'Run npm run package or npm run dist for this version first.'
}
$base = Join-Path $env:LOCALAPPDATA 'Programs\GlassNote'
$target = Join-Path $base $version
$link = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'GlassNote.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($link)
if ((Test-Path -LiteralPath $link) -and
    (-not $shortcut.TargetPath.StartsWith($base + '\', [StringComparison]::OrdinalIgnoreCase) -or
    $shortcut.Arguments -ne '')) {
    throw 'An unrelated desktop shortcut already uses this name.'
}
if (-not (Test-Path -LiteralPath $target)) {
    New-Item -ItemType Directory -Path $base -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $target -Recurse
}
foreach ($file in @($program, 'resources\app.asar')) {
    $expected = (Get-FileHash -LiteralPath (Join-Path $source $file)).Hash
    if ((Get-FileHash -LiteralPath (Join-Path $target $file)).Hash -ne $expected) {
        throw 'Different build already present. Increment the version and rebuild.'
    }
}
$shortcut.TargetPath = Join-Path $target $program
$shortcut.WorkingDirectory = $target
$shortcut.IconLocation = $shortcut.TargetPath + ',0'
$shortcut.Description = "GlassNote $version"
$shortcut.Save()
Write-Output $link
Write-Output $shell.CreateShortcut($link).TargetPath
