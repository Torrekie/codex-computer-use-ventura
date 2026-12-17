#!/bin/bash
# MCP stdout belongs solely to the signed native backend.
set -euo pipefail
broker_install_root=${INSTALL_ROOT:-$(cd -- "$(dirname -- "$0")" && pwd -P)}
broker_node=${NODE:-$(command -v node || true)}
if [[ -z "$broker_node" ]]; then
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node \
    "/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node" \
    "/Applications/Codex.app/Contents/Resources/cua_node/bin/node"
  do
    if [[ -x "$candidate" ]]; then broker_node=$candidate; break; fi
  done
fi
if [[ -z "$broker_node" ]] || \
   ! INSTALL_ROOT="$broker_install_root" "$broker_node" "$broker_install_root/ensure-trusted-broker.mjs"; then
  printf '%s\n' 'Computer Use broker startup failed; continuing with the direct native MCP backend.' >&2
elif [[ -f "$broker_install_root/native-sky.enabled" ]]; then
  broker_install_root="$broker_install_root/native-sky"
fi
exec "$broker_install_root/Codex Computer Use for macOS 13.app/Contents/MacOS/codex-computer-use-macos13" "$@"
