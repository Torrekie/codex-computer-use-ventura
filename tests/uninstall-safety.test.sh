#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
TEMP_ROOT=$(mktemp -d)
trap 'rm -rf "$TEMP_ROOT"' EXIT
mkdir -p "$TEMP_ROOT/codex" "$TEMP_ROOT/codex/unmarked"

if CODEX_HOME="$TEMP_ROOT/codex" INSTALL_ROOT=/ \
  "$ROOT/scripts/uninstall.sh" >"$TEMP_ROOT/root.out" 2>&1
then
  echo "uninstall unexpectedly accepted INSTALL_ROOT=/" >&2
  exit 1
fi
grep -q 'outside CODEX_HOME' "$TEMP_ROOT/root.out"

if CODEX_HOME="$TEMP_ROOT/codex" INSTALL_ROOT="$TEMP_ROOT/codex/unmarked" \
  "$ROOT/scripts/uninstall.sh" >"$TEMP_ROOT/unmarked.out" 2>&1
then
  echo "uninstall unexpectedly accepted an unmarked directory" >&2
  exit 1
fi
grep -q 'unmarked directory' "$TEMP_ROOT/unmarked.out"

echo "uninstall safety tests passed"
