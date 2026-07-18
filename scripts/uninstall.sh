#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
CODEX_HOME=${CODEX_HOME:-"$HOME/.codex"}
INSTALL_ROOT=${INSTALL_ROOT:-"$CODEX_HOME/computer-use-macos13"}
INSTALL_MARKER=.codex-computer-use-macos13-install

if [[ ! -d "$CODEX_HOME" || ! -d "$INSTALL_ROOT" ]]; then
  echo "The macOS 13 Computer Use installation was not found." >&2
  exit 1
fi
CODEX_HOME=$(cd "$CODEX_HOME" && pwd -P)
INSTALL_ROOT=$(cd "$INSTALL_ROOT" && pwd -P)
if [[ "$INSTALL_ROOT" == "$CODEX_HOME" || "$INSTALL_ROOT" != "$CODEX_HOME"/* ]]; then
  echo "Refusing to remove an INSTALL_ROOT outside CODEX_HOME: $INSTALL_ROOT" >&2
  exit 1
fi
if [[ ! -f "$INSTALL_ROOT/$INSTALL_MARKER" ]] || \
   [[ "$(cat "$INSTALL_ROOT/$INSTALL_MARKER")" != \
      "io.github.torrekie.codex-computer-use-macos13" ]]; then
  echo "Refusing to remove an unmarked directory: $INSTALL_ROOT" >&2
  exit 1
fi

CODEX_HOME="$CODEX_HOME" INSTALL_ROOT="$INSTALL_ROOT" \
  "$ROOT/scripts/restore.sh"

if [[ "${KEEP_BACKEND:-0}" == "1" ]]; then
  echo "Kept backend files in $INSTALL_ROOT"
else
  rm -rf -- "$INSTALL_ROOT"
  echo "Removed $INSTALL_ROOT"
fi
