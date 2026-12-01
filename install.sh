#!/usr/bin/env sh
# Standalone installer for OpenCode Discord Presence.
# Downloads the plugin into OpenCode's global plugin folder.
#
#   curl -fsSL https://raw.githubusercontent.com/maltsoup/opencode-discord-presence/main/install.sh | sh
#
# Pass --uninstall to remove it again.

set -eu

REPO="${OPENCODE_DISCORD_REPO:-maltsoup/opencode-discord-presence}"
BRANCH="${OPENCODE_DISCORD_BRANCH:-main}"
CONFIG_HOME="${XDG_CONFIG_HOME:-${HOME:-}/.config}"
PLUGIN_DIR="${CONFIG_HOME}/opencode/plugins/opencode-discord-presence"
ARCHIVE_URL="https://github.com/${REPO}/archive/refs/heads/${BRANCH}.tar.gz"

usage() {
  cat <<EOF
Install OpenCode Discord Presence for OpenCode V2.

Usage:
  install.sh              Install or update the plugin
  install.sh --uninstall  Remove the plugin
  install.sh --help       Show this help

Environment:
  OPENCODE_DISCORD_REPO    GitHub repository (default: ${REPO})
  OPENCODE_DISCORD_BRANCH  Branch to install (default: ${BRANCH})
  XDG_CONFIG_HOME          OpenCode config directory (default: ~/.config)

The plugin is installed to:
  ${PLUGIN_DIR}
EOF
}

if [ -z "${XDG_CONFIG_HOME:-}" ] && [ -z "${HOME:-}" ]; then
  echo "HOME is not set; cannot locate the OpenCode config directory." >&2
  exit 1
fi

UNINSTALL=0
for arg in "$@"; do
  case "$arg" in
    --uninstall) UNINSTALL=1 ;;
    -h|--help) usage; exit 0 ;;
    *)
      echo "Unknown option: $arg" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ "$UNINSTALL" -eq 1 ]; then
  if [ -d "$PLUGIN_DIR" ]; then
    rm -rf "$PLUGIN_DIR"
    echo "Removed ${PLUGIN_DIR}"
  else
    echo "OpenCode Discord Presence is not installed at ${PLUGIN_DIR}"
  fi

  echo
  echo "If you added a plugins entry for this folder, remove it from ~/.config/opencode/opencode.json(c)."
  exit 0
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required to download the plugin." >&2
  exit 1
fi

if ! command -v tar >/dev/null 2>&1; then
  echo "tar is required to extract the plugin." >&2
  exit 1
fi

TMP="$(mktemp -d "${TMPDIR:-/tmp}/opencode-discord-presence.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

echo "Downloading ${ARCHIVE_URL} ..."
curl -fsSL "$ARCHIVE_URL" -o "$TMP/plugin.tar.gz"
mkdir -p "$TMP/extract"
tar -xzf "$TMP/plugin.tar.gz" -C "$TMP/extract"

SRC=""
for entry in "$TMP/extract"/*; do
  if [ -d "$entry" ]; then
    SRC="$entry"
    break
  fi
done

if [ -z "$SRC" ] || [ ! -f "$SRC/package.json" ] || [ ! -f "$SRC/src/index.ts" ]; then
  echo "The downloaded archive does not look like OpenCode Discord Presence." >&2
  exit 1
fi

mkdir -p "$(dirname "$PLUGIN_DIR")"
rm -rf "$PLUGIN_DIR"
mv "$SRC" "$PLUGIN_DIR"

cat <<EOF
Installed OpenCode Discord Presence to:
  ${PLUGIN_DIR}

OpenCode discovers plugins in this folder automatically, so no config edit is required.

Next steps:
  1. Start the Discord desktop app (the web client is not enough).
  2. Reload or restart OpenCode if the presence does not appear.
  3. Re-run this installer to update.

To set options, add this to ~/.config/opencode/opencode.jsonc (use the
absolute path shown above):

  {
    "plugins": [
      {
        "package": "${PLUGIN_DIR}",
        "options": {
          "showSessionTitle": false
        }
      }
    ]
  }

See https://github.com/${REPO}#configuration for all options.
Uninstall: re-run this installer with --uninstall, or remove the folder above.
EOF
