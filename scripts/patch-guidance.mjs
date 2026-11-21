#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RESTART_GUARD_MARKER = "CODEX_COMPUTER_USE_MACOS13_RESTART_GUARD";
const BOOTSTRAP_HEADING = "## Bootstrap\n";
const GUIDANCE_TARGETS = Object.freeze([
  path.join("skills", "computer-use", "SKILL.md"),
  path.join(".codex-plugin", "computer-use-node-repl.md"),
]);
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDirectory, "..");

const {
  backupRoot,
  command,
  codexHome,
  guardPath,
  guidanceManifestPath,
  legacyOnly,
} = parseArguments(process.argv.slice(2));
validateBackupRoot(codexHome, backupRoot);
const manifest = JSON.parse(await readFile(guidanceManifestPath, "utf8"));
if (manifest?.schemaVersion !== 1 || manifest?.guidance == null) {
  throw new Error(`Unsupported guidance manifest: ${guidanceManifestPath}`);
}
const knownGuidanceHashes = new Set(Object.keys(manifest.guidance));
const guardText = normalizeGuard(await readFile(guardPath, "utf8"));

const pluginRoot = path.join(
  codexHome,
  "plugins",
  "cache",
  "openai-bundled",
  "computer-use",
);
const versionEntries = await readdir(pluginRoot, { withFileTypes: true });
const targets = [];
for (const entry of versionEntries.filter((candidate) => candidate.isDirectory() || candidate.isSymbolicLink())) {
  if (legacyOnly) {
    try {
      await lstat(path.join(pluginRoot, entry.name, "scripts", "computer-use-client.mjs"));
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
  }
  for (const relativeTarget of GUIDANCE_TARGETS) {
    const target = path.join(pluginRoot, entry.name, relativeTarget);
    try {
      await lstat(target);
      targets.push(target);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}
targets.sort();
if (targets.length === 0) {
  throw new Error(`No cached Computer Use guidance was found under ${pluginRoot}`);
}

let failures = 0;
for (const target of targets) {
  try {
    if (command === "apply") {
      await applyGuard(target);
    } else {
      await restoreOriginal(target);
    }
  } catch (error) {
    failures += 1;
    process.stderr.write(`${error.message}\n`);
  }
}
if (failures > 0) process.exitCode = 2;

async function applyGuard(target) {
  const targetBytes = await readRegularFile(target);
  const targetText = targetBytes.toString("utf8");
  const backup = backupPath(target);

  if (targetText.includes(RESTART_GUARD_MARKER)) {
    const backupBytes = await verifyKnownBackup(backup);
    const expectedBytes = Buffer.from(addRestartGuard(backupBytes.toString("utf8"), guardText));
    if (!targetBytes.equals(expectedBytes)) {
      throw new Error(`Refusing changed patched Computer Use guidance: ${target}`);
    }
    process.stdout.write(`Already patched ${target}\n`);
    return;
  }

  const targetHash = sha256(targetBytes);
  if (!knownGuidanceHashes.has(targetHash)) {
    throw new Error(`Refusing unknown Computer Use guidance ${targetHash}: ${target}`);
  }

  try {
    await mkdir(path.dirname(backup), { recursive: true, mode: 0o700 });
    await writeFile(backup, targetBytes, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    const backupBytes = await verifyKnownBackup(backup);
    const backupHash = sha256(backupBytes);
    if (backupHash !== targetHash) {
      throw new Error(
        `Saved guidance backup ${backupHash} does not match current guidance ${targetHash}: ${target}`,
      );
    }
  }

  await atomicWrite(
    target,
    Buffer.from(addRestartGuard(targetText, guardText)),
    targetBytes,
  );
  process.stdout.write(`Patched ${target}\n`);
}

async function restoreOriginal(target) {
  const targetBytes = await readRegularFile(target);
  const targetText = targetBytes.toString("utf8");
  if (!targetText.includes(RESTART_GUARD_MARKER)) {
    const targetHash = sha256(targetBytes);
    if (knownGuidanceHashes.has(targetHash)) {
      process.stdout.write(`Already restored ${target}\n`);
      return;
    }
    process.stdout.write(`Left untouched unknown Computer Use guidance ${targetHash}: ${target}\n`);
    return;
  }

  const backup = backupPath(target);
  const backupBytes = await verifyKnownBackup(backup);
  const expectedBytes = Buffer.from(addRestartGuard(backupBytes.toString("utf8"), guardText));
  if (!targetBytes.equals(expectedBytes)) {
    throw new Error(`Refusing to overwrite changed patched Computer Use guidance: ${target}`);
  }
  await atomicWrite(target, backupBytes, targetBytes);
  process.stdout.write(`Restored ${target}\n`);
}

function addRestartGuard(originalText, restartGuard) {
  if (originalText.includes(RESTART_GUARD_MARKER)) {
    throw new Error("Computer Use guidance already contains the restart guard marker");
  }
  const headingIndex = originalText.indexOf(BOOTSTRAP_HEADING);
  if (headingIndex < 0 || originalText.indexOf(BOOTSTRAP_HEADING, headingIndex + 1) >= 0) {
    throw new Error("Computer Use guidance must contain exactly one Bootstrap heading");
  }
  const insertionIndex = headingIndex + BOOTSTRAP_HEADING.length;
  return `${originalText.slice(0, insertionIndex)}\n${restartGuard}\n${originalText.slice(insertionIndex)}`;
}

function normalizeGuard(value) {
  const normalized = value.trim();
  if (!normalized.includes(RESTART_GUARD_MARKER)) {
    throw new Error(`Restart guard marker is missing from ${guardPath}`);
  }
  if (normalized.indexOf(RESTART_GUARD_MARKER) !== normalized.lastIndexOf(RESTART_GUARD_MARKER)) {
    throw new Error(`Restart guard marker appears more than once in ${guardPath}`);
  }
  return normalized;
}

async function verifyKnownBackup(backup) {
  const backupBytes = await readRegularFile(backup);
  const backupHash = sha256(backupBytes);
  if (!knownGuidanceHashes.has(backupHash)) {
    throw new Error(`Saved guidance backup has unknown hash ${backupHash}: ${backup}`);
  }
  return backupBytes;
}

async function readRegularFile(filePath) {
  const info = await lstat(filePath);
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`Expected a regular, non-symlink file: ${filePath}`);
  }
  return readFile(filePath);
}

async function atomicWrite(target, bytes, expectedBytes) {
  const temporary = `${target}.macos13-${process.pid}-${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o644 });
    const currentBytes = await readRegularFile(target);
    if (!currentBytes.equals(expectedBytes)) {
      throw new Error(`Refusing to replace Computer Use guidance that changed during patching: ${target}`);
    }
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function backupPath(target) {
  const relativeTarget = path.relative(pluginRoot, target);
  if (relativeTarget.startsWith("..") || path.isAbsolute(relativeTarget)) {
    throw new Error(`Guidance target is outside the plugin cache: ${target}`);
  }
  return path.join(backupRoot, relativeTarget);
}

function validateBackupRoot(home, root) {
  const resolvedHome = path.resolve(home);
  const resolvedRoot = path.resolve(root);
  if (resolvedRoot === resolvedHome || !resolvedRoot.startsWith(`${resolvedHome}${path.sep}`)) {
    throw new Error("Guidance backup root must be a child directory of CODEX_HOME");
  }
}

function parseArguments(argumentsList) {
  const commandName = argumentsList.shift();
  if (!new Set(["apply", "restore"]).has(commandName)) {
    throw new Error(
      "Usage: patch-guidance.mjs <apply|restore> [--codex-home PATH] [--backup-root PATH]",
    );
  }

  const values = {
    backupRoot: undefined,
    command: commandName,
    codexHome: process.env.CODEX_HOME || path.join(homedir(), ".codex"),
    guardPath: path.join(repoRoot, "resources", "restart-guard.md"),
    guidanceManifestPath: path.join(repoRoot, "resources", "guidance.json"),
    legacyOnly: false,
  };
  while (argumentsList.length > 0) {
    const flag = argumentsList.shift();
    const value = argumentsList.shift();
    if (value == null) throw new Error(`Missing value for ${flag}`);
    switch (flag) {
    case "--backup-root":
      values.backupRoot = path.resolve(value);
      break;
    case "--codex-home":
      values.codexHome = path.resolve(value);
      break;
    case "--guard":
      values.guardPath = path.resolve(value);
      break;
    case "--manifest":
      values.guidanceManifestPath = path.resolve(value);
      break;
    case "--legacy-only":
      if (value !== "1") throw new Error("--legacy-only requires 1");
      values.legacyOnly = true;
      break;
    default:
      throw new Error(`Unknown option: ${flag}`);
    }
  }
  values.backupRoot ??= path.join(
    values.codexHome,
    "computer-use-macos13",
    "guidance-backups",
  );
  return values;
}
