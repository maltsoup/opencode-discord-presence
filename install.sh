#!/usr/bin/env sh
# Install OpenCode Discord Presence with OpenCode's plugin manager.
#
#   curl -fsSL https://raw.githubusercontent.com/maltsoup/opencode-discord-presence/main/install.sh | sh
#
# Pass --uninstall to remove it again.

set -eu

REPO="${OPENCODE_DISCORD_REPO:-maltsoup/opencode-discord-presence}"
BRANCH="${OPENCODE_DISCORD_BRANCH:-main}"
SPEC="github:${REPO}#${BRANCH}"

usage() {
  cat <<EOF
Install OpenCode Discord Presence for OpenCode V2.

Usage:
  install.sh              Install or update the plugin
  install.sh --uninstall  Remove the plugin
  install.sh --help       Show this help

Environment:
  OPENCODE_DISCORD_REPO    GitHub repository (default: ${REPO})
  OPENCODE_DISCORD_BRANCH  Branch to follow (default: ${BRANCH})

The plugin is added to your global OpenCode configuration with:
  opencode plugin add ${SPEC}
EOF
}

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

if ! command -v opencode >/dev/null 2>&1; then
  cat >&2 <<EOF
OpenCode was not found on PATH.

Install OpenCode V2 first:
  https://opencode.ai/docs

Then run this installer again.
EOF
  exit 1
fi

VERSION="$(opencode --version 2>/dev/null || true)"
case "$VERSION" in
  *v2.*) ;;
  "")
    echo "Warning: could not determine the OpenCode version. This plugin requires V2." >&2
    ;;
  *)
    echo "Warning: this plugin targets OpenCode V2; found: $VERSION" >&2
    ;;
esac

if [ "$UNINSTALL" -eq 1 ]; then
  if opencode plugin remove "$SPEC"; then
    echo
    echo "OpenCode Discord Presence was removed."
  else
    echo
    echo "Could not remove ${SPEC} automatically." >&2
    echo "It may not be installed, or it may have been added with a different spec." >&2
    echo "Check ~/.config/opencode/opencode.json(c)." >&2
  fi
  exit 0
fi

echo "Installing ${SPEC} ..."
if ! opencode plugin add "$SPEC"; then
  cat >&2 <<EOF

Installation failed.

Try running the command directly:
  opencode plugin add ${SPEC}

If it still fails, check your network connection and Git installation.
EOF
  exit 1
fi

cat <<EOF

OpenCode Discord Presence is installed.

Next steps:
  1. Start the Discord desktop app (the web client is not enough).
  2. OpenCode reloads plugins automatically. Restart it if the presence does not appear.
  3. Configure options in ~/.config/opencode/opencode.jsonc.

Example:

  {
    "plugins": [
      {
        "package": "${SPEC}",
        "options": {
          "showSessionTitle": false
        }
      }
    ]
  }

See https://github.com/${REPO}#configuration for all options.
Uninstall with: sh install.sh --uninstall
EOF
