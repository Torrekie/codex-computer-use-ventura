#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
CODEX_HOME=${CODEX_HOME:-"$HOME/.codex"}
INSTALL_ROOT=${INSTALL_ROOT:-"$CODEX_HOME/computer-use-macos13"}
NODE=${NODE:-$(command -v node || true)}
LABEL=io.github.torrekie.codex-computer-use-macos13
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
TEMPLATE="$ROOT/launchd/$LABEL.plist.in"

if [[ -z "$NODE" ]]; then
  echo "Node.js is required to install the update watcher." >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$INSTALL_ROOT"
escape_sed() {
  printf '%s' "$1" | sed 's/[&|\\]/\\&/g'
}

sed \
  -e "s|@NODE@|$(escape_sed "$NODE")|g" \
  -e "s|@INSTALL_ROOT@|$(escape_sed "$INSTALL_ROOT")|g" \
  -e "s|@CODEX_HOME@|$(escape_sed "$CODEX_HOME")|g" \
  -e "s|@HOME@|$(escape_sed "$HOME")|g" \
  "$TEMPLATE" > "$PLIST"
plutil -lint "$PLIST"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl print "gui/$(id -u)/$LABEL" >/dev/null
echo "Installed update watcher: $LABEL"
