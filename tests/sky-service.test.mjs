import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
process.env.CODEX_COMPUTER_USE_FORCE_MACOS13 = "1";
process.env.CODEX_COMPUTER_USE_MACOS13_BACKEND = fileURLToPath(new URL("./mock-ventura-computer-use-backend.mjs", import.meta.url));
const scratch = await mkdtemp(path.join(os.tmpdir(), "sky-service-test-"));
process.env.MOCK_ADAPTER_LOG = path.join(scratch, "calls.jsonl");
globalThis.nodeRepl = { createElicitation: async () => ({ action: "accept" }) };
try {
  const { handleRpc } = await import("../src/sky-service.mjs");
  const setup = await handleRpc({ type: "setup" });
  assert.equal(setup.target, "mac");
  assert.equal(setup.methods.length, 11);
  assert.ok(setup.methods.includes("paste"));
  await assert.rejects(handleRpc({ type: "execute", method: "constructor", args: [] }), /not available/);
  await assert.rejects(handleRpc({ type: "execute", method: "paste", args: [{ app: "Mock", text: "x", format: "html" }] }), /plain-text paste/);
  const apps = await handleRpc({ type: "execute", method: "list_apps", args: [] });
  assert.equal(apps[0].id, "com.example.Mock");
  await handleRpc({ type: "execute", method: "paste", args: [{ app: "com.example.Mock", text: "hello", format: "text" }] });
  const calls = (await readFile(process.env.MOCK_ADAPTER_LOG, "utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(calls.at(-1), { name: "type_text", args: { app: "com.example.Mock", text: "hello", strategy: "pasteboard" } });
  globalThis.nodeRepl.createElicitation = async () => ({ action: "decline" });
  await assert.rejects(handleRpc({ type: "execute", method: "click", args: [{ app: "Mock", element_index: 1 }] }), /not approved/);
  console.log("Sky trusted-service tests passed");
} finally {
  await rm(scratch, { recursive: true, force: true });
}
process.exit(0); // Closes the mock child using the service's exit hook.
