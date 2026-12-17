import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const patcher = path.join(repoRoot, "scripts", "patch-wrappers.mjs");
const loader = path.join(repoRoot, "src", "computer-use-loader.mjs");
const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "patch-wrappers-test-"));
const codexHome = path.join(temporaryDirectory, "codex-home");
const manifestPath = path.join(temporaryDirectory, "wrappers.json");
const officialBytes = Buffer.from("// local proprietary wrapper fixture\nexport const fixture = true;\n");
const officialHash = createHash("sha256").update(officialBytes).digest("hex");
const secondOfficialBytes = Buffer.from("// second recognized wrapper fixture\nexport const fixture = 2;\n");
const secondOfficialHash = createHash("sha256").update(secondOfficialBytes).digest("hex");

try {
  await writeFile(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      wrappers: {
        [officialHash]: { pluginVersions: ["test-1"] },
        [secondOfficialHash]: { pluginVersions: ["test-2"] },
      },
    }),
  );
  const firstTarget = await createPluginVersion("1.0.1", officialBytes);

  run("apply");
  assert.match(await readFile(firstTarget, "utf8"), /CODEX_COMPUTER_USE_MACOS13_LOADER/);
  assert.deepEqual(
    await readFile(path.join(path.dirname(firstTarget), "computer-use-client.openai-original.mjs")),
    officialBytes,
  );
  assert.equal(
    (
      await stat(path.join(path.dirname(firstTarget), "computer-use-client.openai-original.mjs"))
    ).mode & 0o777,
    0o600,
  );
  run("apply");

  run("restore");
  assert.deepEqual(await readFile(firstTarget), officialBytes);

  await writeFile(firstTarget, secondOfficialBytes);
  const staleBackupRefusal = runResult("apply");
  assert.equal(staleBackupRefusal.status, 2);
  assert.match(staleBackupRefusal.stderr, /does not match current wrapper/);
  assert.deepEqual(await readFile(firstTarget), secondOfficialBytes);
  await writeFile(firstTarget, officialBytes);

  const secondTarget = await createPluginVersion("1.0.2", officialBytes);
  run("apply");
  assert.match(await readFile(secondTarget, "utf8"), /CODEX_COMPUTER_USE_MACOS13_LOADER/);

  const unknownTarget = await createPluginVersion("1.0.3", Buffer.from("unknown wrapper\n"));
  const refusal = runResult("apply");
  assert.equal(refusal.status, 2);
  assert.match(refusal.stderr, /Refusing unknown Computer Use wrapper/);
  assert.equal(await readFile(unknownTarget, "utf8"), "unknown wrapper\n");
  run("restore");
  assert.equal(await readFile(unknownTarget, "utf8"), "unknown wrapper\n");

  console.log("wrapper patcher tests passed");
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}

async function createPluginVersion(version, contents) {
  const directory = path.join(
    codexHome,
    "plugins",
    "cache",
    "openai-bundled",
    "computer-use",
    version,
    "scripts",
  );
  await mkdir(directory, { recursive: true });
  const target = path.join(directory, "computer-use-client.mjs");
  await writeFile(target, contents);
  return target;
}

function run(command) {
  execFileSync(
    process.execPath,
    [patcher, command, "--codex-home", codexHome, "--loader", loader, "--wrappers", manifestPath],
    { stdio: "pipe" },
  );
}

function runResult(command) {
  return spawnSync(
    process.execPath,
    [patcher, command, "--codex-home", codexHome, "--loader", loader, "--wrappers", manifestPath],
    { encoding: "utf8" },
  );
}
