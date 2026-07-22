# Troubleshooting

## `sky is not defined`

`sky` exists only inside the current `node_repl` kernel. Restarting ChatGPT or
Codex, running `js_reset`, recovering from a kernel crash, or changing the
sandbox clears it. This is separate from native backend startup.

Rerun the installer to apply the restart-guard guidance, then start a new Codex
task so the updated prompt is loaded. The immediate recovery for a default
installation is:

```js
if (!globalThis.sky) {
  var { setupComputerUseRuntime } = await import(
    `${nodeRepl.homeDir}/.codex/computer-use-macos13/computer-use-loader.mjs`
  );
  await setupComputerUseRuntime({ globals: globalThis });
}
```

Keep that idempotent guard in the same JavaScript block as the first `sky`
call. The local guidance patch tells Codex to do this for every standalone
Computer Use block, rather than assuming an earlier kernel is still alive.

## `Sky Computer Use service startup request failed`

The current plugin cache probably contains a fresh original wrapper after an
update. Check `~/.codex/computer-use-macos13/reapply.log`, then rerun:

```bash
./scripts/install.sh
```

Reset `node_repl` or restart the Codex CLI afterward. A runtime initialized
before reapplication remains cached in that process.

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
