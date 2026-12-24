#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
BACKEND_REPOSITORY=${BACKEND_REPOSITORY:-https://github.com/Torrekie/open-codex-computer-use.git}
BACKEND_COMMIT=$(tr -d '[:space:]' < "$ROOT/BACKEND_COMMIT")
if [[ -n "${BACKEND_SOURCE:-}" ]]; then
  EXTERNAL_BACKEND_SOURCE=1
else
  EXTERNAL_BACKEND_SOURCE=0
  BACKEND_SOURCE="$ROOT/.cache/open-codex-computer-use"
fi
OUTPUT_ROOT=${OUTPUT_ROOT:-"$ROOT/.build"}
APP="$OUTPUT_ROOT/Codex Computer Use for macOS 13.app"
JOBS=${JOBS:-4}
CODESIGN_IDENTITY=${CODESIGN_IDENTITY:--}

if [[ "$EXTERNAL_BACKEND_SOURCE" == "1" ]]; then
  ACTUAL_COMMIT=$(git -C "$BACKEND_SOURCE" rev-parse HEAD)
  if [[ "$ACTUAL_COMMIT" != "$BACKEND_COMMIT" ]]; then
    echo "BACKEND_SOURCE is at $ACTUAL_COMMIT, expected $BACKEND_COMMIT" >&2
    exit 1
  fi
elif [[ ! -d "$BACKEND_SOURCE/.git" ]]; then
  mkdir -p "$(dirname "$BACKEND_SOURCE")"
  git clone --filter=blob:none "$BACKEND_REPOSITORY" "$BACKEND_SOURCE"
fi

if [[ "$EXTERNAL_BACKEND_SOURCE" == "0" ]]; then
  git -C "$BACKEND_SOURCE" fetch --depth=1 origin "$BACKEND_COMMIT"
  git -C "$BACKEND_SOURCE" checkout --detach "$BACKEND_COMMIT"
fi

MOUSE_WINDOW_PATCH="$ROOT/resources/mcp-click-window.patch"
if git -C "$BACKEND_SOURCE" apply --check "$MOUSE_WINDOW_PATCH" >/dev/null 2>&1; then
  git -C "$BACKEND_SOURCE" apply "$MOUSE_WINDOW_PATCH"
elif git -C "$BACKEND_SOURCE" apply --reverse --check "$MOUSE_WINDOW_PATCH" >/dev/null 2>&1; then
  echo "Backend mouse window patch is already applied."
else
  echo "Cannot apply the backend mouse window patch; incompatible local changes were left untouched." >&2
  exit 1
fi

swift build \
  --package-path "$BACKEND_SOURCE" \
  -c release \
  --arch arm64 \
  -j "$JOBS"

BIN_PATH=$(swift build \
  --package-path "$BACKEND_SOURCE" \
  -c release \
  --arch arm64 \
  --show-bin-path)

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
install -m 0644 "$ROOT/resources/Info.plist" "$APP/Contents/Info.plist"
install -m 0755 "$BIN_PATH/claudex-computer-use" \
  "$APP/Contents/MacOS/codex-computer-use-macos13"
install -m 0755 "$BIN_PATH/claudex-computer-use-overlay-helper" \
  "$APP/Contents/MacOS/claudex-computer-use-overlay-helper"
install -m 0644 "$ROOT/LICENSE" "$APP/Contents/Resources/LICENSE.bridge"
install -m 0644 "$BACKEND_SOURCE/LICENSE" \
  "$APP/Contents/Resources/LICENSE.open-codex-computer-use"
install -m 0644 "$ROOT/THIRD_PARTY_NOTICES.md" \
  "$APP/Contents/Resources/THIRD_PARTY_NOTICES.md"

codesign --force \
  --sign "$CODESIGN_IDENTITY" \
  --options runtime \
  --timestamp=none \
  --identifier io.github.torrekie.codex-computer-use-macos13.overlay \
  "$APP/Contents/MacOS/claudex-computer-use-overlay-helper"
codesign --force \
  --sign "$CODESIGN_IDENTITY" \
  --options runtime \
  --timestamp=none \
  "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"

file "$APP/Contents/MacOS/codex-computer-use-macos13"
BUILD_INFO=$(vtool -show-build "$APP/Contents/MacOS/codex-computer-use-macos13")
echo "$BUILD_INFO" | grep -E 'platform|minos|sdk'
echo "$BUILD_INFO" | grep -Eq 'minos 13(\.|$)'

if [[ "$CODESIGN_IDENTITY" == "-" ]]; then
  echo "Built with an ad-hoc signature. Rebuilding may require granting permissions again." >&2
else
  echo "Built with signing identity: $CODESIGN_IDENTITY" >&2
fi
echo "$APP"
