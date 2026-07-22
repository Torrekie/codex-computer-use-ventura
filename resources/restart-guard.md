<!-- CODEX_COMPUTER_USE_MACOS13_RESTART_GUARD -->
### Restart guard

`sky` belongs to the current `node_repl` kernel and disappears after restarting
ChatGPT or Codex CLI, calling `node_repl.js_reset`, recovering from a kernel
crash, or resetting the sandbox/runtime. Every `js` call that uses `sky` must
begin with this idempotent bootstrap in the same code block. Never assume that
an earlier call initialized it.

```js
if (!globalThis.sky) {
  const { setupComputerUseRuntime } = await import("<plugin root>/scripts/computer-use-client.mjs");
  await setupComputerUseRuntime({ globals: globalThis });
}
```

Continue with the intended `sky` operation in that same `js` call.
