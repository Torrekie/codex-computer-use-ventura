#!/bin/bash
set -Eeuo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
CODEX_HOME=${CODEX_HOME:-"$HOME/.codex"}
INSTALL_ROOT=${INSTALL_ROOT:-"$CODEX_HOME/computer-use-macos13"}
APP_NAME="Codex Computer Use for macOS 13.app"
APP_SOURCE=${APP_SOURCE:-"$ROOT/.build/$APP_NAME"}
INSTALL_WATCHER=${INSTALL_WATCHER:-1}
INSTALL_TRUSTED_BROKER=${INSTALL_TRUSTED_BROKER:-0}
INSTALL_NATIVE_SKY=${INSTALL_NATIVE_SKY:-0}
INSTALL_MARKER=.codex-computer-use-macos13-install
WATCHER_LABEL=io.github.torrekie.codex-computer-use-macos13
WATCHER_PLIST="$HOME/Library/LaunchAgents/$WATCHER_LABEL.plist"
WATCHER_RECOVERY_ARMED=0

recover_previous_watcher() {
  local status=$?
  trap - ERR
  if ((WATCHER_RECOVERY_ARMED == 1)) && [[ -f "$WATCHER_PLIST" ]]; then
    echo "Installation failed; restoring the previous update watcher." >&2
    for recovery_attempt in 1 2 3; do
      launchctl bootstrap "gui/$(id -u)" "$WATCHER_PLIST" 2>/dev/null || true
      if launchctl print "gui/$(id -u)/$WATCHER_LABEL" >/dev/null 2>&1; then
        launchctl kickstart -k "gui/$(id -u)/$WATCHER_LABEL" 2>/dev/null || true
        break
      fi
      sleep 1
    done
    if ! launchctl print "gui/$(id -u)/$WATCHER_LABEL" >/dev/null 2>&1; then
      echo "Could not reload the previous watcher; rerun the installer." >&2
    fi
  fi
  exit "$status"
}
trap recover_previous_watcher ERR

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

if [[ -f "$INSTALL_ROOT/native-sky.enabled" ]]; then
  INSTALL_NATIVE_SKY=1
fi
if [[ "$INSTALL_NATIVE_SKY" == "1" ]]; then
  INSTALL_TRUSTED_BROKER=1
  codesign --verify --deep --strict "$APP_SOURCE"
  if [[ -d "$INSTALL_ROOT/$APP_NAME" ]]; then
    old_requirement=$(codesign -d -r- "$INSTALL_ROOT/$APP_NAME" 2>&1 | sed -n 's/^designated => //p')
    [[ -n "$old_requirement" ]] && codesign -v -R="$old_requirement" "$APP_SOURCE" || {
      echo "The candidate does not match the installed backend signature." >&2
      exit 1
    }
  fi
fi

if [[ -f "$INSTALL_ROOT/$INSTALL_MARKER" && \
      -x "$INSTALL_ROOT/computer-use-with-broker.sh" ]]; then
  INSTALL_TRUSTED_BROKER=1
fi
if [[ "$INSTALL_TRUSTED_BROKER" == "1" ]]; then
  INSTALL_WATCHER=0
fi

if [[ -f "$WATCHER_PLIST" ]] && launchctl print "gui/$(id -u)/$WATCHER_LABEL" >/dev/null 2>&1; then
  WATCHER_RECOVERY_ARMED=1
  launchctl bootout "gui/$(id -u)/$WATCHER_LABEL"
fi

printf '%s\n' 'io.github.torrekie.codex-computer-use-macos13' > \
  "$INSTALL_ROOT/$INSTALL_MARKER"
chmod 0600 "$INSTALL_ROOT/$INSTALL_MARKER"
install_backend() {
  local destination="$1" previous="" candidate="$1/.candidate-$$.app"
  mkdir -p "$destination"
  ditto "$APP_SOURCE" "$candidate"
  if [[ -d "$destination/$APP_NAME" ]]; then
    previous="$destination/$APP_NAME.previous-$(date +%Y%m%d-%H%M%S)-$$"
    mv "$destination/$APP_NAME" "$previous"
  fi
  if ! mv "$candidate" "$destination/$APP_NAME"; then
    if [[ -n "$previous" ]]; then mv "$previous" "$destination/$APP_NAME"; fi
    return 1
  fi
}

# Keep the signed executable that serves legacy workers in place. A fresh
# install also needs a standalone backend for the relay and permission check.
if [[ "$INSTALL_NATIVE_SKY" != "1" || ! -d "$INSTALL_ROOT/$APP_NAME" ]]; then
  install_backend "$INSTALL_ROOT"
fi
if [[ "$INSTALL_NATIVE_SKY" == "1" ]]; then
  install_backend "$INSTALL_ROOT/native-sky"
fi
install -m 0644 "$ROOT/src/ventura-sky-adapter.mjs" \
  "$INSTALL_ROOT/ventura-sky-adapter.mjs"
install -m 0644 "$ROOT/src/computer-use-loader.mjs" \
  "$INSTALL_ROOT/computer-use-loader.mjs"
install -m 0644 "$ROOT/src/sky-service.mjs" \
  "$INSTALL_ROOT/sky-service.mjs"
for module in sky-route.mjs sky-turn-service.mjs; do
  install -m 0644 "$ROOT/scripts/$module" "$INSTALL_ROOT/$module"
done
install -m 0755 "$ROOT/scripts/patch-services.mjs" \
  "$INSTALL_ROOT/patch-services.mjs"
install -m 0755 "$ROOT/scripts/runtime-maintainer.mjs" \
  "$INSTALL_ROOT/runtime-maintainer.mjs"
if [[ "$INSTALL_TRUSTED_BROKER" == "1" ]]; then
  install -m 0600 "$ROOT/scripts/ensure-trusted-broker.mjs" \
    "$INSTALL_ROOT/ensure-trusted-broker.mjs"
  install -m 0700 "$ROOT/scripts/computer-use-with-broker.sh" \
    "$INSTALL_ROOT/computer-use-with-broker.sh"
fi
install -m 0755 "$ROOT/scripts/patch-wrappers.mjs" \
  "$INSTALL_ROOT/patch-wrappers.mjs"
install -m 0755 "$ROOT/scripts/reapply.sh" \
  "$INSTALL_ROOT/reapply.sh"
install -m 0644 "$ROOT/resources/wrappers.json" \
  "$INSTALL_ROOT/wrappers.json"
install -m 0644 "$ROOT/LICENSE" "$INSTALL_ROOT/LICENSE"
install -m 0644 "$ROOT/THIRD_PARTY_NOTICES.md" \
  "$INSTALL_ROOT/THIRD_PARTY_NOTICES.md"
if [[ "$INSTALL_NATIVE_SKY" == "1" ]]; then
  printf '%s\n' 'CodexComputerUseIPC-5' > "$INSTALL_ROOT/native-sky.enabled"
  chmod 0600 "$INSTALL_ROOT/native-sky.enabled"
  rm -f "$INSTALL_ROOT/native-sky.paused"
fi

NODE="$NODE" CODEX_HOME="$CODEX_HOME" INSTALL_ROOT="$INSTALL_ROOT" \
  REAPPLY_SETTLE_SECONDS=0 \
  "$INSTALL_ROOT/reapply.sh"

if [[ "$INSTALL_WATCHER" == "1" ]]; then
  NODE="$NODE" CODEX_HOME="$CODEX_HOME" INSTALL_ROOT="$INSTALL_ROOT" \
    "$ROOT/scripts/install-watcher.sh"
else
  rm -f "$WATCHER_PLIST"
fi

WATCHER_RECOVERY_ARMED=0
trap - ERR

echo
echo "Installed macOS 13 Computer Use compatibility support in:"
echo "  $INSTALL_ROOT"
echo
echo "Start a new Codex task to load the updated Computer Use route."
echo "The first app-state call may request Accessibility and Screen Recording."
