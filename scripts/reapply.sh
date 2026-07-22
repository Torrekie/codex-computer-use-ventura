#!/bin/bash
set -euo pipefail

CODEX_HOME=${CODEX_HOME:-"$HOME/.codex"}
INSTALL_ROOT=${INSTALL_ROOT:-"$CODEX_HOME/computer-use-macos13"}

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
  echo "Node.js is required to reapply Computer Use compatibility support." >&2
  exit 1
}

REAPPLY_ATTEMPTS=${REAPPLY_ATTEMPTS:-4}
REAPPLY_RETRY_SECONDS=${REAPPLY_RETRY_SECONDS:-2}
REAPPLY_SETTLE_SECONDS=${REAPPLY_SETTLE_SECONDS:-2}
if [[ ! "$REAPPLY_ATTEMPTS" =~ ^[1-9][0-9]*$ ]] || \
   [[ ! "$REAPPLY_RETRY_SECONDS" =~ ^[0-9]+$ ]] || \
   [[ ! "$REAPPLY_SETTLE_SECONDS" =~ ^[0-9]+$ ]]; then
  echo "REAPPLY_ATTEMPTS must be positive; retry and settle times must be non-negative." >&2
  exit 1
fi
if ((REAPPLY_SETTLE_SECONDS > 0)); then
  sleep "$REAPPLY_SETTLE_SECONDS"
fi

for ((attempt = 1; attempt <= REAPPLY_ATTEMPTS; attempt++)); do
  status=0
  if ! "$NODE" "$INSTALL_ROOT/patch-wrappers.mjs" apply \
    --codex-home "$CODEX_HOME" \
    --loader "$INSTALL_ROOT/computer-use-loader.mjs" \
    --wrappers "$INSTALL_ROOT/wrappers.json"
  then
    status=2
  fi

  if ! "$NODE" "$INSTALL_ROOT/patch-guidance.mjs" apply \
    --codex-home "$CODEX_HOME" \
    --backup-root "$INSTALL_ROOT/guidance-backups" \
    --guard "$INSTALL_ROOT/restart-guard.md" \
    --manifest "$INSTALL_ROOT/guidance.json"
  then
    status=2
  fi

  if ((status == 0)); then
    exit 0
  fi
  if ((attempt < REAPPLY_ATTEMPTS)); then
    echo "Computer Use cache is not ready; retrying ($attempt/$REAPPLY_ATTEMPTS)." >&2
    sleep "$REAPPLY_RETRY_SECONDS"
  fi
done

exit "$status"
