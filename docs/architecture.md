# Architecture

## Native Unified route

The bundled JavaScript keeps its existing API and handles tool approval,
metadata, application guidance and audio packaging. The active service gets a
private `SKY_CUA_SERVICE_NATIVE_PIPE_PATH`. Sky 0.8.8 uses its original entrypoint.
For 0.8.5, `scripts/sky-turn-service.mjs` forwards calls and supplies the
missing end-of-turn hook over a separate connection to the same listener.

The desktop broker owns the original MCP relay and starts one signed native
listener per configured home after checking desktop permissions. A listener
announces readiness after its own permission checks and socket bind. It
authenticates the peer and processes little-endian length-prefixed JSON-RPC
frames with a maximum size of 8 MiB. Screenshots and recordings cross the
native boundary by file URL. The client reads them locally.

Each connection keeps its own pending policy lookups, active turn, AX
references, window geometry and temporary files. Concurrent reads of the
same target consume separate lookups. The service rechecks the application
identity and policy before use. Application discovery runs independently of
serialized desktop actions. An EOF or a matching turn-end frame can cancel a
held key. A client can queue that frame behind a running call. Cancellation
starts when the listener actually receives the notification.

The native endpoint checks both Codex access maps and the existing local
allowlist. See [Security](../SECURITY.md) for site policy and limitations.

### State and input

- The catalog combines regular running apps and recent Spotlight results.
  Frontmost and running apps rank first. Running process names, bundle IDs
  and paths can also identify an application.
- After an action the next capture observes AX changes and checks for loading
  indicators. It checks every 100 ms for native apps or 250 ms for web-style
  apps, looking for 250 ms of quiet. The observation budget is five seconds.
- The focused window takes priority over the main window, followed by the
  last AX window. A single attached sheet or an explicitly shown menu can
  supply the active controls. An independently hosted menu must belong to the
  same PID. A changed window or menu invalidates the previous action target.
- Native state uses window text, stable element IDs, change markers and removed
  ID ranges. The client adds app guidance once and owns its Numbers exclusion.
  The service reads only recognized SHA-256 matches from installed instructions.
  The package contains no copies of these resources.
- AX text areas can expose attributed runs. Bold, italic, underline, strike,
  superscript and subscript markup map back to UTF-16 source offsets. Source
  code fields stay plain. The backend checks the source again before writing
  a selection. When a background WebKit view omits application-level focus,
  the service looks for one focused text field in the current window and
  checks that field during typing and paste. Attachments, links, lists and
  editor-specific marker offsets still depend on the target's Accessibility
  support.
- Typing resolves keys through Carbon's current keyboard layout. Unmapped
  graphemes use Unicode events. Sky's `Delete` sends forward delete and
  `BackSpace` sends backspace. The direct MCP keeps its Mac delete alias.

## Legacy clients

### Clean loader

`src/computer-use-loader.mjs` is installed in place of a recognized local
plugin wrapper. The original bytes are saved beside it and never committed to
this repository.

The loader selects the backend from Darwin's kernel version:

- Darwin 23.4 and newer: delegate to the saved original wrapper.
- Older Darwin versions: create the open macOS backend client.

Tests can override the choice with `CODEX_COMPUTER_USE_FORCE_MACOS13=1` or
`CODEX_COMPUTER_USE_DISABLE_MACOS13=1`.

### Sky-to-MCP adapter

`src/ventura-sky-adapter.mjs` exposes the ten methods expected by the bundled
skill and `target: "mac"`. It starts one native MCP child over stdio, performs
the MCP handshake, and translates tool results into `{ app, text, screenshot }`.

The adapter also provides:

- app-name, bundle-ID, and absolute `.app` path normalization;
- optional Codex elicitation and `codex/toolSurface` response metadata;
- screenshot-relative coordinate conversion using capture metadata;
- strict coordinate bounds and input alias normalization;
- compact line diffs after the first full app state;
- bounded MCP frames, screenshots, stderr, and command output;
- permission prompts and child timeout/restart recovery.

### Native backend

The pinned Swift backend is a public MIT fork of Open Codex Computer Use. It
uses Accessibility, CoreGraphics, AppKit, and ScreenCaptureKit or
`screencapture` fallbacks. Source builds target the host architecture and
macOS 13.0; `ARCH` can explicitly select arm64 or x86_64.

## Install boundary

`scripts/patch-wrappers.mjs` is deliberately conservative:

1. Require a regular, non-symlink wrapper file.
2. Compare its SHA-256 with `resources/wrappers.json`.
3. Save the exact original with exclusive creation.
4. Atomically rename the clean loader into place.
5. Refuse unknown current files and unknown backups during restore.

This keeps proprietary code local and makes every replacement reversible.

The native installer and maintenance scripts leave skill files and tool
instructions untouched. The service reconciler selects the enabled Unified
version from the generated app version or the sole installed version. It
also checks the standalone environment independently. A browser-only surface,
an unknown service or another home's socket stays unchanged.

## Update watcher

The trusted broker watches configuration and bundled plugin changes and
reconciles every five minutes. The legacy installation can instead use its
LaunchAgent. A native rollback restores the previous service and owned path
fields, pauses reapplication and asks native listeners to drain. The previous
backend stays available for the legacy relay during that transition.
