import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const patcher = path.join(repoRoot, "scripts", "patch-guidance.mjs");
const guard = path.join(repoRoot, "resources", "restart-guard.md");
const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "patch-guidance-test-"));
const codexHome = path.join(temporaryDirectory, "codex-home");
const backupRoot = path.join(codexHome, "compat", "guidance-backups");
const manifestPath = path.join(temporaryDirectory, "guidance.json");
const officialBytes = Buffer.from([
  "---",
  "name: computer-use",
  "---",
  "",
  "## Bootstrap",
  "",
  "Original local guidance fixture.",
  "",
].join("\n"));
const officialHash = sha256(officialBytes);
const secondOfficialBytes = Buffer.from([
  "---",
  "name: computer-use-v2",
  "---",
  "",
  "## Bootstrap",
  "",
  "Second recognized local guidance fixture.",
  "",
].join("\n"));
const secondOfficialHash = sha256(secondOfficialBytes);

try {
  await writeFile(manifestPath, JSON.stringify({
    schemaVersion: 1,
    guidance: {
      [officialHash]: { pluginVersions: ["test-1"] },
      [secondOfficialHash]: { pluginVersions: ["test-2"] },
    },
  }));
  const firstTargets = await createPluginVersion("1.0.1", officialBytes);

  run("apply");
  for (const target of firstTargets) {
    const patched = await readFile(target, "utf8");
    assert.equal(count(patched, "CODEX_COMPUTER_USE_MACOS13_RESTART_GUARD"), 1);
    assert.match(patched, /## Bootstrap\n\n<!-- CODEX_COMPUTER_USE_MACOS13_RESTART_GUARD -->/);
    assert.deepEqual(await readFile(backupPath(target)), officialBytes);
    assert.equal((await stat(backupPath(target))).mode & 0o777, 0o600);
    await assert.rejects(readFile(`${target.slice(0, -3)}.openai-original.md`), /ENOENT/);
  }
  run("apply");

  const tamperedTarget = firstTargets[0];
  await writeFile(tamperedTarget, `${await readFile(tamperedTarget, "utf8")}local edit\n`);
  const changedApply = runResult("apply");
  assert.equal(changedApply.status, 2);
  assert.match(changedApply.stderr, /Refusing changed patched Computer Use guidance/);
  const changedRestore = runResult("restore");
  assert.equal(changedRestore.status, 2);
  assert.match(changedRestore.stderr, /Refusing to overwrite changed patched Computer Use guidance/);
  await writeFile(tamperedTarget, injectGuard(officialBytes.toString("utf8"), await readFile(guard, "utf8")));

  run("restore");
  for (const target of firstTargets) assert.deepEqual(await readFile(target), officialBytes);

  await writeFile(firstTargets[0], secondOfficialBytes);
  const staleBackupRefusal = runResult("apply");
  assert.equal(staleBackupRefusal.status, 2);
  assert.match(staleBackupRefusal.stderr, /does not match current guidance/);
  assert.deepEqual(await readFile(firstTargets[0]), secondOfficialBytes);
  await writeFile(firstTargets[0], officialBytes);

  const unknownTargets = await createPluginVersion("1.0.2", Buffer.from("unknown guidance\n"));
  const unknownRefusal = runResult("apply");
  assert.equal(unknownRefusal.status, 2);
  assert.match(unknownRefusal.stderr, /Refusing unknown Computer Use guidance/);
  assert.equal(await readFile(unknownTargets[0], "utf8"), "unknown guidance\n");
  const unknownRestore = runResult("restore");
  assert.equal(unknownRestore.status, 0);
  assert.match(unknownRestore.stdout, /Left untouched unknown Computer Use guidance/);
  assert.equal(await readFile(unknownTargets[0], "utf8"), "unknown guidance\n");

  const symlinkVersion = path.join(
    codexHome,
    "plugins",
    "cache",
    "openai-bundled",
    "computer-use",
    "1.0.3",
    "skills",
    "computer-use",
  );
  await mkdir(symlinkVersion, { recursive: true });
  await symlink(firstTargets[0], path.join(symlinkVersion, "SKILL.md"));
  const symlinkRefusal = runResult("apply");
  assert.equal(symlinkRefusal.status, 2);
  assert.match(symlinkRefusal.stderr, /Expected a regular, non-symlink file/);

  console.log("guidance patcher tests passed");
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}

async function createPluginVersion(version, contents) {
  const root = path.join(
    codexHome,
    "plugins",
    "cache",
    "openai-bundled",
    "computer-use",
    version,
  );
  const targets = [
    path.join(root, "skills", "computer-use", "SKILL.md"),
    path.join(root, ".codex-plugin", "computer-use-node-repl.md"),
  ];
  for (const target of targets) {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
  return targets;
}

function run(command) {
  execFileSync(process.execPath, [
    patcher,
    command,
    "--codex-home",
    codexHome,
    "--backup-root",
    backupRoot,
    "--guard",
    guard,
    "--manifest",
    manifestPath,
  ], { stdio: "pipe" });
}

function runResult(command) {
  return spawnSync(process.execPath, [
    patcher,
    command,
    "--codex-home",
    codexHome,
    "--backup-root",
    backupRoot,
    "--guard",
    guard,
    "--manifest",
    manifestPath,
  ], { encoding: "utf8" });
}

function injectGuard(original, restartGuard) {
  const anchor = "## Bootstrap\n";
  const index = original.indexOf(anchor) + anchor.length;
  return `${original.slice(0, index)}\n${restartGuard.trim()}\n${original.slice(index)}`;
}

function count(value, needle) {
  return value.split(needle).length - 1;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function backupPath(target) {
  const pluginRoot = path.join(
    codexHome,
    "plugins",
    "cache",
    "openai-bundled",
    "computer-use",
  );
  return path.join(backupRoot, path.relative(pluginRoot, target));
}
