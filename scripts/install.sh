#!/bin/bash
set -Eeuo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
CODEX_HOME=${CODEX_HOME:-"$HOME/.codex"}
INSTALL_ROOT=${INSTALL_ROOT:-"$CODEX_HOME/computer-use-macos13"}
APP_NAME="Codex Computer Use for macOS 13.app"
APP_SOURCE=${APP_SOURCE:-"$ROOT/.build/$APP_NAME"}
INSTALL_WATCHER=${INSTALL_WATCHER:-1}
INSTALL_TRUSTED_BROKER=${INSTALL_TRUSTED_BROKER:-0}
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

installed_guidance_files=(patch-guidance.mjs guidance.json restart-guard.md)
installed_guidance_count=0
for installed_file in "${installed_guidance_files[@]}"; do
  if [[ -e "$INSTALL_ROOT/$installed_file" ]] || [[ -L "$INSTALL_ROOT/$installed_file" ]]; then
    ((installed_guidance_count += 1))
  fi
done
if ((installed_guidance_count > 0 && \
     installed_guidance_count < ${#installed_guidance_files[@]})); then
  echo "Refusing to migrate a partial guidance installation: $INSTALL_ROOT" >&2
  exit 1
fi
if ((installed_guidance_count == ${#installed_guidance_files[@]})); then
  if [[ ! -f "$INSTALL_ROOT/$INSTALL_MARKER" ]] || \
     [[ "$(cat "$INSTALL_ROOT/$INSTALL_MARKER")" != "$WATCHER_LABEL" ]]; then
    echo "Refusing to migrate guidance from an unmarked installation: $INSTALL_ROOT" >&2
    exit 1
  fi
  for installed_file in "${installed_guidance_files[@]}"; do
    if [[ ! -f "$INSTALL_ROOT/$installed_file" ]] || \
       [[ -L "$INSTALL_ROOT/$installed_file" ]]; then
      echo "Installed guidance resource is missing or unsafe: $INSTALL_ROOT/$installed_file" >&2
      exit 1
    fi
  done
fi

if [[ -f "$INSTALL_ROOT/$INSTALL_MARKER" && \
      -x "$INSTALL_ROOT/computer-use-with-broker.sh" ]]; then
  INSTALL_TRUSTED_BROKER=1
fi
if [[ "$INSTALL_TRUSTED_BROKER" == "1" ]]; then
  INSTALL_WATCHER=0
fi

if launchctl print "gui/$(id -u)/$WATCHER_LABEL" >/dev/null 2>&1; then
  WATCHER_RECOVERY_ARMED=1
fi
launchctl bootout "gui/$(id -u)/$WATCHER_LABEL" 2>/dev/null || true
if ((installed_guidance_count == ${#installed_guidance_files[@]})); then
  "$NODE" "$INSTALL_ROOT/patch-guidance.mjs" restore \
    --codex-home "$CODEX_HOME" \
    --backup-root "$INSTALL_ROOT/guidance-backups" \
    --guard "$INSTALL_ROOT/restart-guard.md" \
    --manifest "$INSTALL_ROOT/guidance.json"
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
install -m 0644 "$ROOT/src/sky-service.mjs" \
  "$INSTALL_ROOT/sky-service.mjs"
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
install -m 0755 "$ROOT/scripts/patch-guidance.mjs" \
  "$INSTALL_ROOT/patch-guidance.mjs"
install -m 0755 "$ROOT/scripts/reapply.sh" \
  "$INSTALL_ROOT/reapply.sh"
install -m 0644 "$ROOT/resources/wrappers.json" \
  "$INSTALL_ROOT/wrappers.json"
install -m 0644 "$ROOT/resources/guidance.json" \
  "$INSTALL_ROOT/guidance.json"
install -m 0644 "$ROOT/resources/restart-guard.md" \
  "$INSTALL_ROOT/restart-guard.md"
install -m 0644 "$ROOT/LICENSE" "$INSTALL_ROOT/LICENSE"
install -m 0644 "$ROOT/THIRD_PARTY_NOTICES.md" \
  "$INSTALL_ROOT/THIRD_PARTY_NOTICES.md"
SHARED_SKILL_ROOT=${SHARED_SKILL_ROOT:-"$HOME/.agents/skills"}
mkdir -p "$SHARED_SKILL_ROOT/macos13-computer-use"
install -m 0644 "$ROOT/skills/macos13-computer-use/SKILL.md" \
  "$SHARED_SKILL_ROOT/macos13-computer-use/SKILL.md"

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
echo "Start a new Codex task so the restart-safe Computer Use guidance is loaded."
echo "The first app-state call may request Accessibility and Screen Recording."
