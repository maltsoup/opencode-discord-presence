#Requires -Version 5.1
<#
.SYNOPSIS
  Install OpenCode Discord Presence for OpenCode V2.

.EXAMPLE
  irm https://raw.githubusercontent.com/maltsoup/opencode-discord-presence/main/install.ps1 | iex

.EXAMPLE
  .\install.ps1 -Uninstall
#>
param(
  [switch]$Uninstall,
  [string]$Repo = "",
  [string]$Branch = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($Repo)) {
  $Repo = if ($env:OPENCODE_DISCORD_REPO) {
    $env:OPENCODE_DISCORD_REPO
  } else {
    "maltsoup/opencode-discord-presence"
  }
}

if ([string]::IsNullOrWhiteSpace($Branch)) {
  $Branch = if ($env:OPENCODE_DISCORD_BRANCH) {
    $env:OPENCODE_DISCORD_BRANCH
  } else {
    "main"
  }
}

$Spec = "github:$Repo#$Branch"

if (-not (Get-Command opencode -ErrorAction SilentlyContinue)) {
  Write-Host "OpenCode was not found on PATH." -ForegroundColor Red
  Write-Host ""
  Write-Host "Install OpenCode V2 first:"
  Write-Host "  https://opencode.ai/docs"
  Write-Host ""
  Write-Host "Then run this installer again."
  exit 1
}

$Version = (& opencode --version 2>$null | Select-Object -First 1)
if ($Version -and $Version -notmatch "v2\.") {
  Write-Host "Warning: this plugin targets OpenCode V2; found: $Version" -ForegroundColor Yellow
}

if ($Uninstall) {
  & opencode plugin remove $Spec
  if ($LASTEXITCODE -eq 0) {
    Write-Host ""
    Write-Host "OpenCode Discord Presence was removed."
  } else {
    Write-Host ""
    Write-Host "Could not remove $Spec automatically." -ForegroundColor Yellow
    Write-Host "It may not be installed, or it may have been added with a different spec."
    Write-Host "Check $HOME\.config\opencode\opencode.json(c)."
  }
  exit 0
}

Write-Host "Installing $Spec ..."
& opencode plugin add $Spec
if ($LASTEXITCODE -ne 0) {
  Write-Host ""
  Write-Host "Installation failed." -ForegroundColor Red
  Write-Host ""
  Write-Host "Try running the command directly:"
  Write-Host "  opencode plugin add $Spec"
  Write-Host ""
  Write-Host "If it still fails, check your network connection and Git installation."
  exit $LASTEXITCODE
}

Write-Host ""
Write-Host "OpenCode Discord Presence is installed."
Write-Host ""
Write-Host "Next steps:"
Write-Host "  1. Start the Discord desktop app (the web client is not enough)."
Write-Host "  2. OpenCode reloads plugins automatically. Restart it if the presence does not appear."
Write-Host "  3. Configure options in $HOME\.config\opencode\opencode.jsonc."
Write-Host ""
Write-Host "Example:"
Write-Host ""
Write-Host '  {'
Write-Host '    "plugins": ['
Write-Host '      {'
Write-Host "        `"package`": `"$Spec`","
Write-Host '        "options": {'
Write-Host '          "showSessionTitle": false'
Write-Host '        }'
Write-Host '      }'
Write-Host '    ]'
Write-Host '  }'
Write-Host ""
Write-Host "See https://github.com/$Repo#configuration for all options."
Write-Host "Uninstall with: .\install.ps1 -Uninstall"
