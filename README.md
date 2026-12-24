# Codex Computer Use for macOS 13

This unofficial compatibility layer runs a locally built Accessibility,
CoreGraphics and ScreenCaptureKit backend on macOS Ventura. It leaves the
ChatGPT app, system libraries, skill files and tool instructions untouched.
OpenAI's JavaScript packages and executables come from your local installation.

## Choose a route

| Route | What handles the request |
| --- | --- |
| Unified with `INSTALL_NATIVE_SKY=1` | The bundled Mac Sky client talks IPC-5 to a signed Ventura listener. It retains the normal `cua` API, approval dialogs and output handling. |
| Existing adapter | The trusted Sky service translates calls to MCP. It supports plain text paste and the ten original Mac operations. |
| Older standalone plugins | A hash-checked loader delegates to the original wrapper on macOS 14.4+ and uses the adapter on earlier systems. |
| Direct MCP | The signed executable accepts the existing 24 stdio tools, including `doctor` and `stop`. |

The native route is opt-in. The verified clients are `@oai/sky` 0.8.5 and
0.8.8 on Apple Silicon macOS 13.7.8. Version 0.8.5 uses a small entrypoint to
forward end-of-turn events. Version 0.8.8 already sends them. The installer
checks the installed Mac client against known SHA-256 digests.

Native Sky binds actions to the selected window and reports changes since
the last capture. The first capture after an action waits for the UI to
settle. App-specific guidance comes from verified resources in the installed
client. Keyboard input uses the current layout where possible and preserves
unmapped Unicode characters. Each LF or CR sends Return, so a CRLF sends two.
Use paste for a literal multiline insert in fields where Return submits a
message. Plain text, HTML and Markdown paste are supported.

System output recording depends on the host's audio and model settings and
separate approval. Only synthetic audio has been used to check conversion and
the five-minute transport limit. Application order, rich text and window
selection can still differ from the official service. Locked desktops are
unsupported. Other Ventura point releases and Intel hardware have not been
qualified.

## Before installing

Use a local ChatGPT or Codex installation with Unified Computer Use, its
signed Codex CLI and `node_repl`, Node.js 20+, and Xcode 15.2 or another
Swift 5.9 toolchain that targets macOS 13. The bundled Node runtimes tested
here require macOS 13.5 or later. Review [the security and site-policy
behavior](SECURITY.md) before enabling the native route.

The backend is built at the revision in [BACKEND_COMMIT](BACKEND_COMMIT).
Set `BACKEND_SOURCE` to a checkout at that exact commit for local or
unpublished work. Otherwise the builder fetches the commit from
[Torrekie's backend fork](https://github.com/Torrekie/open-codex-computer-use).

The builder applies `resources/mcp-click-window.patch` to the pinned backend,
including an explicit `BACKEND_SOURCE` checkout. Direct MCP captures the focused
window and binds coordinate clicks, scrolling and every drag phase to that
captured window. Coordinate-free scrolling retains Accessibility actions and
uses the captured window center when event injection is needed. Stale windows
require a new state capture, and out-of-window coordinates are rejected.
Both drag endpoints must stay inside the captured window; cross-window drags
are not supported. Repeated builds recognize the applied patch. Incompatible
local backend changes stop the build without being overwritten.

## Install native Sky

Use the same signing identity as the existing helper when upgrading. A
different designated requirement stops the upgrade. A first installation can
use an ad-hoc signature, though rebuilding may change its privacy identity.

```bash
BACKEND_SOURCE=/path/to/open-codex-computer-use \
CODESIGN_IDENTITY='Apple Development: Your Name (TEAMID)' \
INSTALL_NATIVE_SKY=1 JOBS=1 ./scripts/install.sh
```

If a local release archive includes the signed app beside this README,
use the bundled binary from the extracted directory. The `native-source/`
directory contains a source snapshot of the pinned revision. For example,
`swift build --package-path native-source -c release --arch arm64 -j 1`
builds the executables locally. The installer expects a signed app bundle
or a Git checkout of the pinned revision for a source installation.

```bash
APP_SOURCE="$PWD/Codex Computer Use for macOS 13.app" \
SKIP_BUILD=1 INSTALL_NATIVE_SKY=1 ./scripts/install.sh
```

The installer preserves an existing signed helper for the previous route
and stages the candidate under `native-sky/`. Native mode uses the desktop
broker launched by the direct MCP server. This disables the old LaunchAgent.
Grant Accessibility and Screen Recording through macOS to the local helper
if needed. Broker startup checks both permissions without prompting.

The first desktop MCP startup starts a private listener for each configured
home. Once a listener is ready, the reconciler updates the matching Unified
manifest and standalone service environment. Start a fresh worker to pick up
the new settings. Already loaded workers retain their current connections.

For a shared installation, set `CODEX_HOME` to the home that owns the actual
installation directory. Set `CODEX_HOMES` to the colon-separated homes to
maintain in the install, broker and restore environments. The trusted broker
normally considers the installation home, the launching home and `~/.codex-2`.
The browser service, existing feature flags and unrelated environment fields
are preserved.

## Verify the connection

Use the normal Unified JavaScript tool. A count avoids printing private app
names or browser tabs.

```js
var apps = await cua.listApps({emit: false});
nodeRepl.write(apps.length);
```

A successful direct `doctor` checks privacy grants. Verify the Unified route
separately by matching `SKY_CUA_SERVICE_NATIVE_PIPE_PATH` in the active
manifest with the live `runtime/sky-*.sock` and its listener record.
See [Troubleshooting](docs/troubleshooting.md) for stale workers and logs.

## Use the existing adapter

For a fresh adapter installation, run `./scripts/install.sh` without the
native option. `INSTALL_TRUSTED_BROKER=1` keeps maintenance under the signed
desktop host. Otherwise `INSTALL_WATCHER=0` disables the optional legacy
LaunchAgent. The installer retains an already enabled native mode on updates.

## Roll back or remove

Run `./scripts/restore.sh --native-only` to restore the previous per-home Sky
settings. The original signed backend remains available and existing native
clients can finish. Reinstall with `INSTALL_NATIVE_SKY=1` to enable the
candidate again.

Run `./scripts/restore.sh` to restore managed services and saved legacy
wrappers while keeping the files. Run `./scripts/uninstall.sh` to restore
and remove the marked installation. Neither command changes macOS privacy
grants. A busy broker or conflicting direct-server edit can prevent removal.

## Development and licensing

See [Architecture](docs/architecture.md), [Testing](docs/testing.md) and
[Third-Party Notices](THIRD_PARTY_NOTICES.md). The bridge and native backend
are MIT-licensed. This project is independent of OpenAI and ships no OpenAI
plugin, skill, service or executable.
