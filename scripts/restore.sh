#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
CODEX_HOME=${CODEX_HOME:-"$HOME/.codex"}
INSTALL_ROOT=${INSTALL_ROOT:-"$CODEX_HOME/computer-use-macos13"}
LABEL=io.github.torrekie.codex-computer-use-macos13
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
INSTALL_MARKER=.codex-computer-use-macos13-install

if [[ ! -d "$CODEX_HOME" || ! -d "$INSTALL_ROOT" ]]; then
  echo "The macOS 13 Computer Use installation was not found." >&2
  exit 1
fi
CODEX_HOME=$(cd "$CODEX_HOME" && pwd -P)
INSTALL_ROOT=$(cd "$INSTALL_ROOT" && pwd -P)
if [[ "$INSTALL_ROOT" == "$CODEX_HOME" || "$INSTALL_ROOT" != "$CODEX_HOME"/* ]]; then
  echo "Refusing an INSTALL_ROOT outside CODEX_HOME: $INSTALL_ROOT" >&2
  exit 1
fi
if [[ ! -f "$INSTALL_ROOT/$INSTALL_MARKER" ]] || \
   [[ "$(cat "$INSTALL_ROOT/$INSTALL_MARKER")" != \
      "io.github.torrekie.codex-computer-use-macos13" ]]; then
  echo "Installation marker is missing or invalid: $INSTALL_ROOT" >&2
  exit 1
fi

if [[ -z "${NODE:-}" ]]; then
  NODE=$(command -v node || true)
fi
if [[ -z "$NODE" ]]; then
  for candidate in \
    "/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node" \
    "/Applications/Codex.app/Contents/Resources/cua_node/bin/node"
  do
    if [[ -x "$candidate" ]]; then
      NODE=$candidate
      break
    fi
  done
fi
if [[ -z "$NODE" ]]; then
  echo "Node.js is required to restore the saved wrappers." >&2
  exit 1
fi

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$PLIST"
"$NODE" "$INSTALL_ROOT/patch-wrappers.mjs" restore \
  --codex-home "$CODEX_HOME" \
  --loader "$INSTALL_ROOT/computer-use-loader.mjs" \
  --wrappers "$INSTALL_ROOT/wrappers.json"
echo "Restored saved OpenAI wrappers and disabled automatic reapplication."
