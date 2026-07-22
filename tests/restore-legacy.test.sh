#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
TEMP_ROOT=$(mktemp -d)
trap 'rm -rf "$TEMP_ROOT"' EXIT
CODEX_HOME="$TEMP_ROOT/codex"
INSTALL_ROOT="$CODEX_HOME/computer-use-macos13"
TEST_LAUNCHD_LABEL="io.github.torrekie.codex-computer-use-macos13.test.$$"
mkdir -p "$INSTALL_ROOT" "$TEMP_ROOT/home/Library/LaunchAgents"
printf '%s\n' 'io.github.torrekie.codex-computer-use-macos13' > \
  "$INSTALL_ROOT/.codex-computer-use-macos13-install"
cp "$ROOT/tests/mock-reapply-patcher.mjs" "$INSTALL_ROOT/patch-wrappers.mjs"
printf '%s\n' '// fixture' > "$INSTALL_ROOT/computer-use-loader.mjs"
printf '%s\n' '{}' > "$INSTALL_ROOT/wrappers.json"

NODE=$(command -v node)
HOME="$TEMP_ROOT/home" \
NODE="$NODE" \
CODEX_HOME="$CODEX_HOME" \
INSTALL_ROOT="$INSTALL_ROOT" \
CODEX_COMPUTER_USE_LAUNCHD_LABEL="$TEST_LAUNCHD_LABEL" \
REAPPLY_TEST_STATE="$TEMP_ROOT/restore-state" \
REAPPLY_TEST_FAIL_UNTIL=0 \
  "$ROOT/scripts/uninstall.sh" >/dev/null

if [[ -e "$INSTALL_ROOT" ]]; then
  echo "legacy installation was not removed" >&2
  exit 1
fi

echo "legacy restore tests passed"
