#!/bin/bash
set -euo pipefail

operation=restore
case "${1:-}" in
  --native-only) operation=rollback ;;
  "") ;;
  *) echo "Usage: restore.sh [--native-only]" >&2; exit 1 ;;
esac
CODEX_HOME=${CODEX_HOME:-"$HOME/.codex"}
INSTALL_ROOT=${INSTALL_ROOT:-"$CODEX_HOME/computer-use-macos13"}
LABEL=${CODEX_COMPUTER_USE_LAUNCHD_LABEL:-io.github.torrekie.codex-computer-use-macos13}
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

if [[ "$operation" == "restore" && -f "$PLIST" ]]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
fi
if [[ "$operation" == "rollback" && ! -f "$INSTALL_ROOT/native-sky.enabled" && ! -f "$INSTALL_ROOT/native-sky.paused" ]]; then
  echo "This installation has no native route to roll back." >&2
  exit 1
fi
if [[ -f "$INSTALL_ROOT/native-sky.enabled" ]]; then
  mv "$INSTALL_ROOT/native-sky.enabled" "$INSTALL_ROOT/native-sky.paused"
fi
status=0
IFS=: read -r -a codex_homes <<< "${CODEX_HOMES:-$CODEX_HOME:$HOME/.codex-2}"
for target_home in "${codex_homes[@]}"; do
  [[ -d "$target_home" ]] || continue
  if [[ -f "$INSTALL_ROOT/patch-services.mjs" && -f "$target_home/config.toml" ]]; then
    if ! "$NODE" "$INSTALL_ROOT/patch-services.mjs" "$operation" \
      --codex-home "$target_home" --install-root "$INSTALL_ROOT"
    then
      status=2
    fi
  fi
  if [[ "$operation" == "restore" ]] && ! "$NODE" "$INSTALL_ROOT/patch-wrappers.mjs" restore \
    --codex-home "$target_home" \
    --loader "$INSTALL_ROOT/computer-use-loader.mjs" \
    --wrappers "$INSTALL_ROOT/wrappers.json"
  then
    status=2
  fi
done
if ((status != 0)); then
  echo "One or more Computer Use files could not be restored safely." >&2
  exit "$status"
fi
if [[ "$operation" == "rollback" ]]; then
  INSTALL_ROOT="$INSTALL_ROOT" "$NODE" "$INSTALL_ROOT/ensure-trusted-broker.mjs" --retire-sky
  echo "Restored the previous Sky route. Active native clients can finish."
  exit 0
fi
if [[ -f "$INSTALL_ROOT/ensure-trusted-broker.mjs" ]]; then
  INSTALL_ROOT="$INSTALL_ROOT" "$NODE" "$INSTALL_ROOT/ensure-trusted-broker.mjs" --stop
fi
echo "Restored saved OpenAI files and disabled automatic reapplication."
