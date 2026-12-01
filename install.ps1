#Requires -Version 5.1
<#
.SYNOPSIS
  Install OpenCode Discord Presence into OpenCode's global plugin folder.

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

# GitHub requires TLS 1.2. Windows PowerShell 5.1 can still default to an
# older protocol on some systems.
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {
  # PowerShell 7 handles TLS itself; ignore if the type is unavailable.
}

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

$ConfigHome = if ($env:XDG_CONFIG_HOME) {
  $env:XDG_CONFIG_HOME
} else {
  Join-Path $HOME ".config"
}

$ConfigDir = Join-Path $ConfigHome "opencode"
$PluginDir = Join-Path (Join-Path $ConfigDir "plugins") "opencode-discord-presence"
$ConfigFileHint = Join-Path $ConfigDir "opencode.json(c)"

if ($Uninstall) {
  if (Test-Path -LiteralPath $PluginDir) {
    Remove-Item -LiteralPath $PluginDir -Recurse -Force
    Write-Host "Removed $PluginDir"
  } else {
    Write-Host "OpenCode Discord Presence is not installed at $PluginDir"
  }

  Write-Host ""
  Write-Host "If you added a plugins entry for this folder, remove it from $ConfigFileHint."
  exit 0
}

$Url = "https://github.com/$Repo/archive/refs/heads/$Branch.zip"
$Tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("opencode-discord-presence-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $Tmp -Force | Out-Null

try {
  $Archive = Join-Path $Tmp "plugin.zip"
  Write-Host "Downloading $Url ..."
  $ProgressPreference = "SilentlyContinue"
  Invoke-WebRequest -Uri $Url -OutFile $Archive -UseBasicParsing
  Expand-Archive -LiteralPath $Archive -DestinationPath $Tmp -Force

  $Extracted = Get-ChildItem -LiteralPath $Tmp -Directory | Select-Object -First 1
  if (
    -not $Extracted -or
    -not (Test-Path -LiteralPath (Join-Path $Extracted.FullName "package.json")) -or
    -not (Test-Path -LiteralPath (Join-Path (Join-Path $Extracted.FullName "src") "index.ts"))
  ) {
    throw "The downloaded archive does not look like OpenCode Discord Presence."
  }

  $Parent = Split-Path -Parent $PluginDir
  New-Item -ItemType Directory -Path $Parent -Force | Out-Null
  if (Test-Path -LiteralPath $PluginDir) {
    Remove-Item -LiteralPath $PluginDir -Recurse -Force
  }
  Move-Item -LiteralPath $Extracted.FullName -Destination $PluginDir
} finally {
  Remove-Item -LiteralPath $Tmp -Recurse -Force -ErrorAction SilentlyContinue
}

$JsonPath = $PluginDir.Replace("\", "/")

Write-Host ""
Write-Host "Installed OpenCode Discord Presence to:"
Write-Host "  $PluginDir"
Write-Host ""
Write-Host "OpenCode discovers plugins in this folder automatically, so no config edit is required."
Write-Host ""
Write-Host "Next steps:"
Write-Host "  1. Start the Discord desktop app (the web client is not enough)."
Write-Host "  2. Reload or restart OpenCode if the presence does not appear."
Write-Host "  3. Re-run this installer to update."
Write-Host ""
Write-Host "To set options, add this to $ConfigFileHint (use the absolute path shown above):"
Write-Host ""
Write-Host '  {'
Write-Host '    "plugins": ['
Write-Host '      {'
Write-Host "        `"package`": `"$JsonPath`","
Write-Host '        "options": {'
Write-Host '          "showSessionTitle": false'
Write-Host '        }'
Write-Host '      }'
Write-Host '    ]'
Write-Host '  }'
Write-Host ""
Write-Host "See https://github.com/$Repo#configuration for all options."
Write-Host "Uninstall: re-run this installer with -Uninstall, or remove the folder above."
