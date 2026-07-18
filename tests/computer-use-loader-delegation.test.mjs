import assert from "node:assert/strict";
import { copyFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "computer-use-loader-delegate-"));
const pluginDirectory = path.join(temporaryDirectory, "plugin");

try {
  await mkdir(pluginDirectory, { recursive: true });
  await copyFile(
    path.join(repoRoot, "src", "computer-use-loader.mjs"),
    path.join(pluginDirectory, "computer-use-client.mjs"),
  );
  await writeFile(
    path.join(pluginDirectory, "computer-use-client.openai-original.mjs"),
    `export async function setupComputerUseRuntime({ globals = globalThis } = {}) {
      const sky = Object.freeze({ target: "official-mock" });
      globals.sky = sky;
      return sky;
    }\n`,
  );

  globalThis.nodeRepl = {
    env: { CODEX_COMPUTER_USE_DISABLE_MACOS13: "1" },
  };
  const loader = await import(
    `${pathToFileURL(path.join(pluginDirectory, "computer-use-client.mjs")).href}?test=delegate`
  );
  const sky = await loader.setupComputerUseRuntime({ globals: globalThis });
  assert.equal(sky.target, "official-mock");
  console.log("newer-mac delegation test passed");
} finally {
  delete globalThis.nodeRepl;
  delete globalThis.sky;
  await rm(temporaryDirectory, { recursive: true, force: true });
}
