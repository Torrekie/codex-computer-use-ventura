# Architecture

## Components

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
`screencapture` fallbacks. The installed executable targets arm64 macOS 13.0.

## Install boundary

`scripts/patch-wrappers.mjs` is deliberately conservative:

1. Require a regular, non-symlink wrapper file.
2. Compare its SHA-256 with `resources/wrappers.json`.
3. Save the exact original with exclusive creation.
4. Atomically rename the clean loader into place.
5. Refuse unknown current files and unknown backups during restore.

This keeps proprietary code local and makes every replacement reversible.

`scripts/patch-guidance.mjs` applies the same policy to the two local Computer
Use instruction variants. It inserts only this project's short restart rule,
saves the recognized original locally, and never ships or commits the OpenAI
instruction file. The rule requires the idempotent bootstrap guard in every
standalone block that references `sky`, because JavaScript globals cannot
survive a new `node_repl` kernel.

## Update watcher

The optional LaunchAgent watches the versioned Computer Use cache root. A new
plugin directory triggers bounded retries of both hash-gated patchers. A
five-minute reconciliation interval covers missed or premature filesystem
events. Neither the loader nor the restart guidance is blindly copied onto an
unfamiliar revision.
