#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  lstat,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LOADER_MARKER = "CODEX_COMPUTER_USE_MACOS13_LOADER";
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDirectory, "..");

const { command, codexHome, loaderPath, wrapperManifestPath } = parseArguments(process.argv.slice(2));
const manifest = JSON.parse(await readFile(wrapperManifestPath, "utf8"));
if (manifest?.schemaVersion !== 1 || manifest?.wrappers == null) {
  throw new Error(`Unsupported wrapper manifest: ${wrapperManifestPath}`);
}
const knownWrapperHashes = new Set(Object.keys(manifest.wrappers));
const loaderBytes = await readFile(loaderPath);
if (!loaderBytes.toString("utf8").includes(LOADER_MARKER)) {
  throw new Error(`Loader marker is missing from ${loaderPath}`);
}

const pluginRoot = path.join(
  codexHome,
  "plugins",
  "cache",
  "openai-bundled",
  "computer-use",
);
const versionEntries = await readdir(pluginRoot, { withFileTypes: true }).catch(error => {
  if (command === "restore" && error.code === "ENOENT") return [];
  throw error;
});
const targets = [];
for (const entry of versionEntries.filter((item) => item.isDirectory() || item.isSymbolicLink())) {
  const target = path.join(pluginRoot, entry.name, "scripts", "computer-use-client.mjs");
  try {
    await lstat(target);
    targets.push(target);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}
targets.sort();
if (targets.length === 0) {
  if (command === "restore") process.exit(0);
  throw new Error(`No cached Computer Use plugin was found under ${pluginRoot}`);
}

let failures = 0;
for (const target of targets) {
  try {
    if (command === "apply") {
      await applyLoader(target);
    } else {
      await restoreOriginal(target);
    }
  } catch (error) {
    failures += 1;
    process.stderr.write(`${error.message}\n`);
  }
}
if (failures > 0) {
  process.exitCode = 2;
}

async function applyLoader(target) {
  const targetBytes = await readRegularFile(target);
  const backup = backupPath(target);
  const targetIsLoader = targetBytes.toString("utf8").includes(LOADER_MARKER);

  if (targetIsLoader) {
    await verifyKnownBackup(backup);
    if (sha256(targetBytes) === sha256(loaderBytes)) {
      process.stdout.write(`Already patched ${target}\n`);
      return;
    }
    await atomicWrite(target, loaderBytes, targetBytes);
    process.stdout.write(`Updated ${target}\n`);
    return;
  }

  const targetHash = sha256(targetBytes);
  if (!knownWrapperHashes.has(targetHash)) {
    throw new Error(`Refusing unknown Computer Use wrapper ${targetHash}: ${target}`);
  }

  try {
    await writeFile(backup, targetBytes, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    const backupBytes = await verifyKnownBackup(backup);
    const backupHash = sha256(backupBytes);
    if (backupHash !== targetHash) {
      throw new Error(
        `Saved wrapper backup ${backupHash} does not match current wrapper ${targetHash}: ${target}`,
      );
    }
  }
  await atomicWrite(target, loaderBytes, targetBytes);
  process.stdout.write(`Patched ${target}\n`);
}

async function restoreOriginal(target) {
  const targetBytes = await readRegularFile(target);
  const targetIsLoader = targetBytes.toString("utf8").includes(LOADER_MARKER);
  if (!targetIsLoader) {
    // A native-only installation may coexist with a newer, untouched plugin.
    if (!existsSync(backupPath(target))) return;
    const targetHash = sha256(targetBytes);
    if (knownWrapperHashes.has(targetHash)) {
      process.stdout.write(`Already restored ${target}\n`);
      return;
    }
    throw new Error(`Refusing to overwrite an unknown current wrapper: ${target}`);
  }

  const backup = backupPath(target);
  const backupBytes = await verifyKnownBackup(backup);
  await atomicWrite(target, backupBytes, targetBytes);
  process.stdout.write(`Restored ${target}\n`);
}

async function verifyKnownBackup(backup) {
  const backupBytes = await readRegularFile(backup);
  const backupHash = sha256(backupBytes);
  if (!knownWrapperHashes.has(backupHash)) {
    throw new Error(`Saved wrapper backup has unknown hash ${backupHash}: ${backup}`);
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
      throw new Error(`Refusing to replace a Computer Use wrapper that changed during patching: ${target}`);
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
  const extension = path.extname(target);
  const base = extension === ".mjs" ? target.slice(0, -extension.length) : target;
  return `${base}.openai-original.mjs`;
}

function parseArguments(argumentsList) {
  const commandName = argumentsList.shift();
  if (!new Set(["apply", "restore"]).has(commandName)) {
    throw new Error("Usage: patch-wrappers.mjs <apply|restore> [--codex-home PATH]");
  }

  const values = {
    command: commandName,
    codexHome: process.env.CODEX_HOME || path.join(homedir(), ".codex"),
    loaderPath: path.join(repoRoot, "src", "computer-use-loader.mjs"),
    wrapperManifestPath: path.join(repoRoot, "resources", "wrappers.json"),
  };
  while (argumentsList.length > 0) {
    const flag = argumentsList.shift();
    const value = argumentsList.shift();
    if (value == null) throw new Error(`Missing value for ${flag}`);
    switch (flag) {
    case "--codex-home":
      values.codexHome = path.resolve(value);
      break;
    case "--loader":
      values.loaderPath = path.resolve(value);
      break;
    case "--wrappers":
      values.wrapperManifestPath = path.resolve(value);
      break;
    default:
      throw new Error(`Unknown option: ${flag}`);
    }
  }
  return values;
}
