#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
CODEX_HOME=${CODEX_HOME:-"$HOME/.codex"}
INSTALL_ROOT=${INSTALL_ROOT:-"$CODEX_HOME/computer-use-macos13"}
APP_NAME="Codex Computer Use for macOS 13.app"
APP_SOURCE=${APP_SOURCE:-"$ROOT/.build/$APP_NAME"}
INSTALL_WATCHER=${INSTALL_WATCHER:-1}
INSTALL_MARKER=.codex-computer-use-macos13-install

find_node() {
  if [[ -n "${NODE:-}" ]]; then
    printf '%s\n' "$NODE"
    return
  fi
  if command -v node >/dev/null 2>&1; then
    command -v node
    return
  fi
  for candidate in \
    "/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node" \
    "/Applications/Codex.app/Contents/Resources/cua_node/bin/node"
  do
    if [[ -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return
    fi
  done
  return 1
}

NODE=$(find_node) || {
  echo "Node.js 20 or newer is required." >&2
  exit 1
}
NODE_MAJOR=$("$NODE" -p 'Number(process.versions.node.split(".")[0])')
if ((NODE_MAJOR < 20)); then
  echo "Node.js 20 or newer is required; found $("$NODE" --version)." >&2
  exit 1
fi

if [[ "${SKIP_BUILD:-0}" != "1" ]]; then
  "$ROOT/scripts/build-backend.sh"
fi
if [[ ! -d "$APP_SOURCE" ]]; then
  echo "Built app not found: $APP_SOURCE" >&2
  exit 1
fi

mkdir -p "$CODEX_HOME" "$INSTALL_ROOT"
CODEX_HOME=$(cd "$CODEX_HOME" && pwd -P)
INSTALL_ROOT=$(cd "$INSTALL_ROOT" && pwd -P)
if [[ "$INSTALL_ROOT" == "$CODEX_HOME" || "$INSTALL_ROOT" != "$CODEX_HOME"/* ]]; then
  echo "INSTALL_ROOT must be a child directory of CODEX_HOME." >&2
  exit 1
fi
printf '%s\n' 'io.github.torrekie.codex-computer-use-macos13' > \
  "$INSTALL_ROOT/$INSTALL_MARKER"
chmod 0600 "$INSTALL_ROOT/$INSTALL_MARKER"
rm -rf "$INSTALL_ROOT/$APP_NAME"
ditto "$APP_SOURCE" "$INSTALL_ROOT/$APP_NAME"
install -m 0644 "$ROOT/src/ventura-sky-adapter.mjs" \
  "$INSTALL_ROOT/ventura-sky-adapter.mjs"
install -m 0644 "$ROOT/src/computer-use-loader.mjs" \
  "$INSTALL_ROOT/computer-use-loader.mjs"
install -m 0755 "$ROOT/scripts/patch-wrappers.mjs" \
  "$INSTALL_ROOT/patch-wrappers.mjs"
install -m 0644 "$ROOT/resources/wrappers.json" \
  "$INSTALL_ROOT/wrappers.json"
install -m 0644 "$ROOT/LICENSE" "$INSTALL_ROOT/LICENSE"
install -m 0644 "$ROOT/THIRD_PARTY_NOTICES.md" \
  "$INSTALL_ROOT/THIRD_PARTY_NOTICES.md"

"$NODE" "$INSTALL_ROOT/patch-wrappers.mjs" apply \
  --codex-home "$CODEX_HOME" \
  --loader "$INSTALL_ROOT/computer-use-loader.mjs" \
  --wrappers "$INSTALL_ROOT/wrappers.json"

if [[ "$INSTALL_WATCHER" == "1" ]]; then
  NODE="$NODE" CODEX_HOME="$CODEX_HOME" INSTALL_ROOT="$INSTALL_ROOT" \
    "$ROOT/scripts/install-watcher.sh"
fi

echo
echo "Installed macOS 13 Computer Use compatibility support in:"
echo "  $INSTALL_ROOT"
echo
echo "Reset node_repl or restart Codex, then retry Computer Use."
echo "The first app-state call may request Accessibility and Screen Recording."
