import assert from "node:assert/strict";
import { chmod, copyFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "computer-use-loader-test-"));
const pluginDirectory = path.join(temporaryDirectory, "plugin");
const compatDirectory = path.join(temporaryDirectory, "compat");
const backendPath = path.join(temporaryDirectory, "mock-backend.mjs");

try {
  await mkdir(pluginDirectory, { recursive: true });
  await mkdir(compatDirectory, { recursive: true });
  await copyFile(
    path.join(repoRoot, "src", "computer-use-loader.mjs"),
    path.join(pluginDirectory, "computer-use-client.mjs"),
  );
  await copyFile(
    path.join(repoRoot, "src", "ventura-sky-adapter.mjs"),
    path.join(compatDirectory, "ventura-sky-adapter.mjs"),
  );
  await copyFile(
    path.join(repoRoot, "tests", "mock-ventura-computer-use-backend.mjs"),
    backendPath,
  );
  await chmod(backendPath, 0o755);

  globalThis.nodeRepl = {
    env: {
      CODEX_COMPUTER_USE_FORCE_MACOS13: "1",
      CODEX_COMPUTER_USE_MACOS13_HOME: compatDirectory,
      CODEX_COMPUTER_USE_MACOS13_BACKEND: backendPath,
    },
    setResponseMeta() {},
  };

  const loader = await import(
    `${pathToFileURL(path.join(pluginDirectory, "computer-use-client.mjs")).href}?test=macos13`
  );
  const sky = await loader.setupComputerUseRuntime({ globals: globalThis });
  assert.equal(sky.target, "mac");
  assert.equal((await sky.list_apps()).length, 2);

  const adapter = await import(pathToFileURL(path.join(compatDirectory, "ventura-sky-adapter.mjs")));
  assert.equal(adapter.closeVenturaSkyClient(sky), true);
  console.log("macOS 13 loader test passed");
} finally {
  delete globalThis.nodeRepl;
  delete globalThis.sky;
  await rm(temporaryDirectory, { recursive: true, force: true });
}
