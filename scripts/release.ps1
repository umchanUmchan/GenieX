<#
.SYNOPSIS
  Builds and signs both installers of the current version and prepares the GitHub release files.

.DESCRIPTION
  Before running it, set the new version in package.json, src-tauri\tauri.conf.json,
  src-tauri\Cargo.toml and Cargo.lock, and commit. The result is in release\<version>\:
  two installers and latest.json. Upload all three to a GitHub release tagged v<version>.
  Installed apps see the new version once that release is published as the latest one.

.EXAMPLE
  powershell -File scripts\release.ps1 -Notes notes.md
#>
param([string] $Notes)
$ErrorActionPreference = 'Stop'
if ($Notes) { $Notes = (Resolve-Path $Notes).Path }
Set-Location (Split-Path -Parent $PSScriptRoot)
if (git status --porcelain) { throw 'There are uncommitted changes. A release must match a commit.' }

& "$PSScriptRoot\build-installers.ps1" -Arch both -Sign
$options = @()
if ($Notes) { $options = '--notes', $Notes }
node scripts/release-files.mjs @options
if ($LASTEXITCODE -ne 0) { throw 'The release files are incomplete.' }
