# Troubleshooting

## `sky is not defined`

`sky` exists only inside the current `node_repl` kernel. Restarting ChatGPT or
Codex, running `js_reset`, recovering from a kernel crash, or changing the
sandbox clears it. This is separate from native backend startup.

For a legacy client, initialize the loader in the same JavaScript block
as the first `sky` call. Unified clients use `cua` directly.

```js
if (!globalThis.sky) {
  var { setupComputerUseRuntime } = await import(
    `${nodeRepl.homeDir}/.codex/computer-use-macos13/computer-use-loader.mjs`
  );
  await setupComputerUseRuntime({ globals: globalThis });
}
```

## `Sky Computer Use service startup request failed`

First check which service is loaded. Native mode needs a live listener
matching the home-specific `SKY_CUA_SERVICE_NATIVE_PIPE_PATH`. Look in
`~/.codex/computer-use-macos13/runtime/trusted-broker.log` for startup
errors. Direct `doctor` reports the helper's privacy grants. It cannot confirm
which service an existing Unified worker has loaded.

If the host regenerated the manifest, check the active version's Computer
Use environment and start a fresh worker after reconciliation. For an
unrecognized Mac client, review the new IPC contract before adding a digest.
Use `./scripts/restore.sh --native-only` to return to the previous route.
Older LaunchAgent installations log to `reapply.log`.

## Unknown wrapper hash

The patcher intentionally refuses unreviewed wrapper revisions. Do not bypass
the check blindly. Open an issue with:

- the Computer Use plugin version;
- the SHA-256 printed by the patcher;
- the Codex/ChatGPT version;
- the wrapper diff against the last recognized local backup, without attaching
  the proprietary file itself.

## Accessibility tree but no screenshot

Enable Screen Recording for **Codex Computer Use for macOS 13** in System
Settings, quit any old helper process, and retry. Screen Recording grants may
require restarting the helper.

## Screenshot but no Accessibility tree or actions

Enable Accessibility for the helper. This project does not edit TCC directly.

## Permissions disappear after rebuilding

Ad-hoc signatures are tied closely to the built code. Rebuild with the same
stable local signing identity:

```bash
CODESIGN_IDENTITY='Apple Development: Your Name (TEAMID)' ./scripts/install.sh
```

## Full `.app` path fails

Only absolute paths ending in `.app` are accepted. Document paths and URLs are
rejected to avoid accidentally opening unrelated content during app recovery.

## Restore refuses a file

Restore is fail-closed. It only replaces files carrying this project's marker
and only uses saved originals with recognized hashes. Preserve the files and
inspect them rather than forcing an overwrite.
