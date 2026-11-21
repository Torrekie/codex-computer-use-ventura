#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
CODEX_HOME=${CODEX_HOME:-"$HOME/.codex"}
CODEX_HOMES=${CODEX_HOMES:-"$CODEX_HOME:$HOME/.codex-2"}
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
TEMP_PLIST=$(mktemp "$PLIST.tmp.XXXXXX")
cleanup() {
  if [[ -n "${TEMP_PLIST:-}" ]] && [[ -e "$TEMP_PLIST" ]]; then
    rm -f "$TEMP_PLIST"
  fi
}
trap cleanup EXIT

escape_sed() {
  printf '%s' "$1" | sed 's/[&|\\]/\\&/g'
}

sed \
  -e "s|@NODE@|$(escape_sed "$NODE")|g" \
  -e "s|@INSTALL_ROOT@|$(escape_sed "$INSTALL_ROOT")|g" \
  -e "s|@CODEX_HOME@|$(escape_sed "$CODEX_HOME")|g" \
  -e "s|@CODEX_HOMES@|$(escape_sed "$CODEX_HOMES")|g" \
  -e "s|@HOME@|$(escape_sed "$HOME")|g" \
  "$TEMPLATE" > "$TEMP_PLIST"
plutil -lint "$TEMP_PLIST"
mv "$TEMP_PLIST" "$PLIST"
TEMP_PLIST=

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
watcher_loaded=0
for watcher_attempt in 1 2 3 4 5; do
  if launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null; then
    watcher_loaded=1
    break
  fi
  # A persistent broker can take a moment to finish the previous bootout.
  sleep 1
done
if ((watcher_loaded == 0)); then
  echo "Could not reload the compatibility watcher; bootstrap $PLIST manually." >&2
  exit 1
fi
launchctl print "gui/$(id -u)/$LABEL" >/dev/null
echo "Installed update watcher: $LABEL"
