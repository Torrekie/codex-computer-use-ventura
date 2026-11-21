#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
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

installed_guidance_files=(patch-guidance.mjs guidance.json restart-guard.md)
installed_guidance_count=0
for installed_file in "${installed_guidance_files[@]}"; do
  if [[ -e "$INSTALL_ROOT/$installed_file" ]] || [[ -L "$INSTALL_ROOT/$installed_file" ]]; then
    ((installed_guidance_count += 1))
  fi
done
if ((installed_guidance_count > 0 && \
     installed_guidance_count < ${#installed_guidance_files[@]})); then
  echo "Refusing to restore a partial guidance installation: $INSTALL_ROOT" >&2
  exit 1
fi
if ((installed_guidance_count == ${#installed_guidance_files[@]})); then
  for installed_file in "${installed_guidance_files[@]}"; do
    if [[ ! -f "$INSTALL_ROOT/$installed_file" ]] || \
       [[ -L "$INSTALL_ROOT/$installed_file" ]]; then
      echo "Installed guidance resource is missing or unsafe: $INSTALL_ROOT/$installed_file" >&2
      exit 1
    fi
  done
fi

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$PLIST"
if [[ -f "$INSTALL_ROOT/ensure-trusted-broker.mjs" ]]; then
  INSTALL_ROOT="$INSTALL_ROOT" "$NODE" "$INSTALL_ROOT/ensure-trusted-broker.mjs" --stop
fi

status=0
if [[ -f "$INSTALL_ROOT/patch-services.mjs" ]]; then
  IFS=: read -r -a codex_homes <<< "${CODEX_HOMES:-$CODEX_HOME:$HOME/.codex-2}"
  for target_home in "${codex_homes[@]}"; do
    [[ -d "$target_home/plugins/cache" ]] || continue
    if ! "$NODE" "$INSTALL_ROOT/patch-services.mjs" restore \
      --codex-home "$target_home" --install-root "$INSTALL_ROOT"
    then
      status=2
    fi
  done
fi
if ! "$NODE" "$INSTALL_ROOT/patch-wrappers.mjs" restore \
  --codex-home "$CODEX_HOME" \
  --loader "$INSTALL_ROOT/computer-use-loader.mjs" \
  --wrappers "$INSTALL_ROOT/wrappers.json"
then
  status=2
fi
if ((installed_guidance_count == ${#installed_guidance_files[@]})); then
  if ! "$NODE" "$INSTALL_ROOT/patch-guidance.mjs" restore \
    --codex-home "$CODEX_HOME" \
    --backup-root "$INSTALL_ROOT/guidance-backups" \
    --guard "$INSTALL_ROOT/restart-guard.md" \
    --manifest "$INSTALL_ROOT/guidance.json"
  then
    status=2
  fi
fi
if ((status != 0)); then
  echo "One or more Computer Use files could not be restored safely." >&2
  exit "$status"
fi
shared_skill_dir="${SHARED_SKILL_ROOT:-$HOME/.agents/skills}/macos13-computer-use"
if [[ -f "$shared_skill_dir/SKILL.md" && ! -L "$shared_skill_dir/SKILL.md" ]] && \
   cmp -s "$shared_skill_dir/SKILL.md" "$ROOT/skills/macos13-computer-use/SKILL.md"; then
  rm -f "$shared_skill_dir/SKILL.md"
  rmdir "$shared_skill_dir" 2>/dev/null || true
fi
echo "Restored saved OpenAI files and disabled automatic reapplication."
