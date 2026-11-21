#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
TEMP_ROOT=$(mktemp -d)
trap 'rm -rf "$TEMP_ROOT"' EXIT
INSTALL_ROOT="$TEMP_ROOT/codex/computer-use-macos13"
mkdir -p "$INSTALL_ROOT"
mkdir -p "$TEMP_ROOT/codex/plugins/cache/openai-bundled/computer-use/legacy/scripts"
touch "$TEMP_ROOT/codex/plugins/cache/openai-bundled/computer-use/legacy/scripts/computer-use-client.mjs"
cp "$ROOT/tests/mock-reapply-patcher.mjs" "$INSTALL_ROOT/patch-wrappers.mjs"
cp "$ROOT/tests/mock-reapply-patcher.mjs" "$INSTALL_ROOT/patch-guidance.mjs"

STATE="$TEMP_ROOT/retry-state"
NODE=$(command -v node)
NODE="$NODE" \
CODEX_HOME="$TEMP_ROOT/codex" \
INSTALL_ROOT="$INSTALL_ROOT" \
REAPPLY_ATTEMPTS=3 \
REAPPLY_RETRY_SECONDS=0 \
REAPPLY_SETTLE_SECONDS=0 \
REAPPLY_TEST_STATE="$STATE" \
REAPPLY_TEST_FAIL_UNTIL=2 \
  "$ROOT/scripts/reapply.sh" >/dev/null 2>&1
[[ "$(cat "$STATE")" == "3" ]]

printf '0' > "$STATE"
if NODE="$NODE" \
  CODEX_HOME="$TEMP_ROOT/codex" \
  INSTALL_ROOT="$INSTALL_ROOT" \
  REAPPLY_ATTEMPTS=2 \
  REAPPLY_RETRY_SECONDS=0 \
  REAPPLY_SETTLE_SECONDS=0 \
  REAPPLY_TEST_STATE="$STATE" \
  REAPPLY_TEST_FAIL_UNTIL=3 \
    "$ROOT/scripts/reapply.sh" >/dev/null 2>&1
then
  echo "reapply unexpectedly succeeded after exhausting retries" >&2
  exit 1
fi
[[ "$(cat "$STATE")" == "2" ]]

echo "reapply retry tests passed"
