<#
.SYNOPSIS
  Builds the GenieX Studio NSIS installers (x64 and/or ARM64) with the release checks.

.DESCRIPTION
  Per-user install (no admin rights). Run from the repository root on a Windows PC with
  Rust (MSVC), Node + pnpm and, for ARM64, the MSVC ARM64 build tools,
  `rustup target add aarch64-pc-windows-msvc` and LLVM `clang` on PATH (the `ring` crate
  builds its ARM64 code with clang; the script stops early if clang is missing).
  Tauri downloads the NSIS tool on first use.

  Checks that must pass before anything is built:
    - TypeScript, unit tests (pnpm test)
    - license policy over the dependency tree (scripts/gen-sbom.mjs --check)
    - no QAIRT/QNN/Genie/Hexagon file or GenieX CLI in the app (scripts/check-no-qairt.mjs)
  After each build the generated installer script is checked again for forbidden files.

  -Sign also writes the update signature (.exe.sig) next to each installer. It needs the private
  updater key: TAURI_SIGNING_PRIVATE_KEY, or %USERPROFILE%\.geniex-studio-keys\updater.key.
  Everyday builds do not need the key. For a release run scripts\release.ps1 instead.

.EXAMPLE
  powershell -File scripts\build-installers.ps1 -Arch x64
#>
param(
  [ValidateSet('x64', 'arm64', 'both')] [string] $Arch = 'both',
  [switch] $SkipChecks,
  [switch] $Sign
)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

# ring (via reqwest/rustls) compiles its ARM64 assembly with clang; MSVC alone is not enough.
# Fail now with a clear message instead of deep inside the cargo build. A CC override also counts.
if ($Arch -in 'arm64', 'both') {
  $hasClang = (Get-Command clang -ErrorAction SilentlyContinue) -or $env:CC_aarch64_pc_windows_msvc -or $env:CC
  if (-not $hasClang) {
    throw ("clang was not found. The ARM64 build needs LLVM clang on PATH (the ring crate compiles with it). " +
      "Install LLVM (the official installer, for example 'winget install LLVM.LLVM', or the Visual Studio " +
      "component 'C++ Clang Compiler for Windows'), open a new terminal, check 'clang --version', then run this script again.")
  }
}

function Step([string] $Title, [scriptblock] $Body) {
  Write-Host "`n== $Title" -ForegroundColor Cyan
  & $Body
  if ($LASTEXITCODE -ne 0) { throw "$Title failed (exit $LASTEXITCODE)" }
}

$targets = @()
if ($Arch -in 'x64', 'both')   { $targets += 'x86_64-pc-windows-msvc' }
if ($Arch -in 'arm64', 'both') { $targets += 'aarch64-pc-windows-msvc' }

if (-not $SkipChecks) {
  Step 'TypeScript'          { pnpm exec tsc --noEmit }
  Step 'Unit tests'          { pnpm test }
  foreach ($triple in $targets) {
    Step "License policy ($triple)" { node scripts/gen-sbom.mjs --check --triple $triple }
  }
  Step 'QAIRT guard (source)' { node scripts/check-no-qairt.mjs }
}

# A config file, not an inline JSON string: Windows PowerShell 5.1 strips quotes from native arguments.
$resourcesFile = Join-Path $env:TEMP 'geniex-studio-bundle-extra.json'
$updaterFiles = if ($Sign) { '"createUpdaterArtifacts":true,' } else { '' }
[System.IO.File]::WriteAllText($resourcesFile, '{"bundle":{' + $updaterFiles + '"resources":{"../THIRD_PARTY_NOTICES.md":"THIRD_PARTY_NOTICES.md"}}}')

# The key goes to the build through the environment of this process only, and is never printed.
$ownKey = $false
if ($Sign -and -not $env:TAURI_SIGNING_PRIVATE_KEY) {
  $keyFile = Join-Path $env:USERPROFILE '.geniex-studio-keys\updater.key'
  if (-not (Test-Path $keyFile)) { throw "The updater key was not found: $keyFile" }
  $env:TAURI_SIGNING_PRIVATE_KEY = $keyFile
  if ($null -eq $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) { $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '' }
  $ownKey = $true
}

# The in-app license summary is tracked in git but regenerated for each target: put it back afterwards.
$summaryFile = Join-Path (Get-Location) 'src\generated\license-summary.json'
$summaryBytes = [System.IO.File]::ReadAllBytes($summaryFile)
try {
  foreach ($triple in $targets) {
    Step "rustup target $triple" { rustup target add $triple }
    # Notices and SBOM describe the dependency tree of the target being built; they are not committed.
    Step "SBOM and notices ($triple)" { node scripts/gen-sbom.mjs --triple $triple }
    Step "Build $triple (NSIS)"  { pnpm tauri build --target $triple --bundles nsis --config $resourcesFile }

    $nsi = Get-ChildItem "src-tauri\target\$triple\release" -Recurse -Filter installer.nsi -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($nsi) {
      Step "QAIRT guard (installer $triple)" { node scripts/check-no-qairt.mjs --nsi $nsi.FullName }
    } else {
      Write-Warning "installer.nsi not found for $triple; the installer contents were not checked."
    }
    Get-ChildItem "src-tauri\target\$triple\release\bundle\nsis" -Filter *.exe -ErrorAction SilentlyContinue |
      ForEach-Object { Write-Host ("built {0}  ({1:N1} MB)" -f $_.FullName, ($_.Length / 1MB)) -ForegroundColor Green }
  }
} finally {
  if ($ownKey) { Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY, Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue }
  [System.IO.File]::WriteAllBytes($summaryFile, $summaryBytes)
}
