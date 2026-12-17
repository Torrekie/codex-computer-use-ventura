#!/usr/bin/env node
// Reconcile only generated Computer Use service/environment settings.
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { nativeEnabled, nativeListener, skyClient, skySocket } from "./sky-route.mjs";

const argumentsList = process.argv.slice(2);
const command = argumentsList.shift();
if (!["apply", "rollback", "restore"].includes(command)) throw new Error("Usage: patch-services.mjs <apply|rollback|restore> --codex-home PATH --install-root PATH");
const options = { codexHome: process.env.CODEX_HOME || path.join(homedir(), ".codex") };
while (argumentsList.length) {
  const flag = argumentsList.shift(), value = argumentsList.shift();
  if (!value || !["--codex-home", "--install-root"].includes(flag)) throw new Error(`Invalid option: ${flag}`);
  options[flag === "--codex-home" ? "codexHome" : "installRoot"] = path.resolve(value);
}
options.installRoot ??= path.dirname(fileURLToPath(import.meta.url));
const installRoot = await realpath(options.installRoot);
const codexHome = path.resolve(options.codexHome);
const skyService = path.join(installRoot, "sky-service.mjs");
const turnService = path.join(installRoot, "sky-turn-service.mjs");
const original = "@oai/sky/service";
if (command === "apply" && existsSync(path.join(installRoot, "native-sky.paused"))) process.exit(0);
const native = nativeEnabled(installRoot);
const endpoint = skySocket(installRoot, codexHome);
const nativeReady = native && nativeListener(installRoot, codexHome);
if (command === "apply" && !native) await regularFile(skyService);
const configPath = path.join(codexHome, "config.toml");
const configBytes = await regularFile(configPath);
const configText = configBytes.toString("utf8");
const reads = ["NODE_REPL_TRUSTED_SERVICES", "NODE_REPL_TRUSTED_CODE_PATHS", "CODEX_HOME",
  "CODEX_COMPUTER_USE_MACOS13_HOME", "SKY_CUA_SERVICE_NATIVE_PIPE_PATH", "NODE_REPL_NODE_MODULE_DIRS",
  "CUA_REPL_ENABLED_SURFACES", "BROWSER_USE_CODEX_APP_VERSION", "SKY_CUA_SERVICE_PATH"];
const sectionPattern = /^\[mcp_servers\.node_repl\.env\][ \t]*\r?\n([\s\S]*?)(?=^\[|(?![\s\S]))/gm;
const sections = [...configText.matchAll(sectionPattern)];
if (sections.length > 1) throw new Error(`Duplicate node_repl environment sections: ${configPath}`);
const section = sections[0], existing = {};
if (section) {
  for (const key of reads) {
    const match = section[1].match(new RegExp(`^${key}[ \\t]*=[ \\t]*(.+)[ \\t]*$`, "m"));
    if (match) existing[key] = parseTomlString(match[1].trim());
  }
}
const disabled = section => /^enabled\s*=\s*false\b/m.test(section || "");
const standalone = configText.match(/^\[mcp_servers\.node_repl\][ \t]*\r?\n([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1];
const unified = configText.match(/^\[plugins\."unified-computer-use@openai-bundled"\][ \t]*\r?\n([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1];
const pluginRoot = path.join(codexHome, "plugins", "cache", "openai-bundled", "unified-computer-use");
const versions = (await readdir(pluginRoot, { withFileTypes: true }).catch(error => {
  if (error.code === "ENOENT") return [];
  throw error;
})).filter(entry => entry.isDirectory());
const active = existing.BROWSER_USE_CODEX_APP_VERSION ?? (versions.length === 1 ? versions[0].name : undefined);
const backupRoot = path.join(installRoot, "sky-route-backups");
const routeBackup = target => path.join(backupRoot, createHash("sha256").update(target).digest("hex") + ".json");
const updates = [];
const restoredRoutes = [];
let hasComputer = false;
for (const entry of versions) {
  const target = path.join(pluginRoot, entry.name, ".mcp.json");
  const selected = !disabled(unified) && entry.name === active;
  const restoring = command !== "apply" && existsSync(routeBackup(target));
  if (!selected && !restoring) continue;
  if (command !== "apply" && !existsSync(target)) continue;
  const bytes = await regularFile(target);
  const manifest = JSON.parse(bytes);
  const server = manifest.mcpServers?.cua_repl;
  if (!server?.env || (!restoring && server.enabled === false)) continue;
  const repaired = await repairedEnvironment(server.env, target, true);
  if (repaired === server.env) continue;
  server.env = repaired;
  const updated = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  if (!updated.equals(bytes)) updates.push([target, updated, bytes]);
}

let updatedConfigText = configText;
if (section && (!disabled(standalone) || (command !== "apply" && existsSync(routeBackup(configPath))))) {
  const repaired = await repairedEnvironment(existing, configPath, false);
  let content = section[1];
  for (const key of reads) {
    if (existing[key] === repaired[key]) continue;
    if (repaired[key] === undefined) {
      content = content.replace(new RegExp(`^${key}[ \\t]*=.*\\n?`, "m"), "");
      continue;
    }
    const line = `${key} = ${JSON.stringify(repaired[key])}`;
    const pattern = new RegExp(`^${key}[ \\t]*=.*$`, "m");
    content = pattern.test(content) ? content.replace(pattern, () => line) : `${line}\n${content}`;
  }
  const updatedSection = section[0].slice(0, section[0].length - section[1].length) + content;
  updatedConfigText = configText.slice(0, section.index) + updatedSection + configText.slice(section.index + section[0].length);
}
if (command === "restore" || (command === "apply" && hasComputer)) updatedConfigText = await repairDirectServer(updatedConfigText);
const updatedConfigBytes = Buffer.from(updatedConfigText);
if (!updatedConfigBytes.equals(configBytes)) updates.push([configPath, updatedConfigBytes, configBytes]);
if (command === "apply" && native && !nativeEnabled(installRoot)) process.exit(0);
for (const update of updates) await atomicWrite(...update);
for (const backup of restoredRoutes) await unlink(backup);

async function repairDirectServer(text) {
  const marker = "# CODEX_COMPUTER_USE_MACOS13_DIRECT_SERVER";
  const pattern = /^\[mcp_servers\.computer-use\][ \t]*\r?\n([\s\S]*?)(?=^\[|(?![\s\S]))/gm;
  const sections = [...text.matchAll(pattern)];
  if (sections.length > 1) throw new Error(`Duplicate direct Computer Use sections: ${configPath}`);
  const section = sections[0];
  const backupRoot = path.join(installRoot, "direct-server-backups");
  const legacyBackup = path.join(backupRoot, path.basename(codexHome) + ".toml");
  const backup = existsSync(legacyBackup) ? legacyBackup :
    path.join(backupRoot, createHash("sha256").update(codexHome).digest("hex") + ".toml");
  const absent = "# No previous computer-use server\n";
  const wrapper = path.join(installRoot, "computer-use-with-broker.sh");
  const executable = path.join(installRoot, "Codex Computer Use for macOS 13.app", "Contents", "MacOS", "codex-computer-use-macos13");
  if (section) {
    if (!section[1].includes(marker)) return text;
    const commandLine = section[1].match(/^command\s*=\s*(.+)$/m);
    if (!commandLine || ![wrapper, executable].includes(parseTomlString(commandLine[1].trim()))) return text;
    if (command === "apply") {
      if (disabled(section[1]) || !existsSync(wrapper) || parseTomlString(commandLine[1].trim()) === wrapper) return text;
      const updated = section[0].replace(/^command\s*=.*$/m, () => "command = " + JSON.stringify(wrapper));
      return text.slice(0, section.index) + updated + text.slice(section.index + section[0].length);
    }
  }
  if (command === "restore") {
    if (!section) return text;
    const saved = (await regularFile(backup)).toString("utf8");
    const replacement = saved === absent ? "" : saved;
    // A user-edited stanza cannot safely be discarded during an uninstall.
    const expected = new Set([marker, "args = []", "enabled = true", "startup_timeout_sec = 20",
      "cwd = " + JSON.stringify(installRoot), "command = " + JSON.stringify(wrapper),
      "command = " + JSON.stringify(executable)]);
    for (const line of section[1].split("\n").map(line => line.trim()).filter(Boolean)) {
      if (!expected.has(line) && !replacement.split("\n").some(original => original.trim() === line)) {
        throw new Error("The managed computer-use server was edited. Preserved the current section in " + configPath);
      }
    }
    return text.slice(0, section.index) + replacement + text.slice(section.index + section[0].length);
  }
  await mkdir(backupRoot, { recursive: true, mode: 0o700 });
  try {
    await writeFile(backup, absent, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const launcher = existsSync(wrapper) ? wrapper : executable;
  const replacement = [
    "[mcp_servers.computer-use]", marker, "command = " + JSON.stringify(launcher), "args = []",
    "cwd = " + JSON.stringify(installRoot), "enabled = true", "startup_timeout_sec = 20", "",
  ].join("\n");
  return text.trimEnd() + "\n\n" + replacement;
}

async function repairedEnvironment(existing, target, unified) {
  const services = existing.NODE_REPL_TRUSTED_SERVICES ? JSON.parse(existing.NODE_REPL_TRUSTED_SERVICES) : {};
  if (!services || typeof services !== "object" || Array.isArray(services)) throw new Error("Invalid trusted services map");
  if (command === "apply" && ![original, skyService, turnService].includes(services.sky)) return existing;
  if (existing.CODEX_HOME && path.resolve(existing.CODEX_HOME) !== codexHome) return existing;
  const surface = existing.CUA_REPL_ENABLED_SURFACES;
  const pipe = existing.SKY_CUA_SERVICE_NATIVE_PIPE_PATH;
  if (pipe !== undefined && pipe !== endpoint) return existing;
  // A past adapter path alone does not make an inactive browser manifest
  // ours to edit. Only roll back a recorded native route on such a surface.
  const computer = (!unified && surface === undefined) || surface?.split(",").includes("computer");
  if (!computer && (command === "apply" || pipe !== endpoint)) return existing;
  const backup = routeBackup(target);
  const repaired = { ...existing };
  if (command !== "apply") {
    if (pipe === endpoint) {
      const prior = JSON.parse(await regularFile(backup));
      restoredRoutes.push(backup);
      delete repaired.SKY_CUA_SERVICE_NATIVE_PIPE_PATH;
      if (services.sky === prior.installed) services.sky = prior.original;
      if (prior.addedPath && existing.NODE_REPL_TRUSTED_CODE_PATHS === prior.installedPaths) {
        if (prior.originalPaths === undefined) delete repaired.NODE_REPL_TRUSTED_CODE_PATHS;
        else repaired.NODE_REPL_TRUSTED_CODE_PATHS = prior.originalPaths;
      }
    }
    if (command === "restore" && services.sky === skyService) {
      services.sky = original;
      if (existing.CODEX_COMPUTER_USE_MACOS13_HOME === installRoot) delete repaired.CODEX_COMPUTER_USE_MACOS13_HOME;
    } else if (pipe !== endpoint) return existing;
  } else {
    hasComputer = true;
    if (native) {
      if (!nativeReady) return existing;
      const client = skyClient(existing.NODE_REPL_NODE_MODULE_DIRS);
      const installed = client.forwardTurn ? turnService : original;
      if (client.forwardTurn) await regularFile(turnService);
      const paths = (existing.NODE_REPL_TRUSTED_CODE_PATHS || "").split(path.delimiter).filter(Boolean);
      const addedPath = client.forwardTurn && !paths.includes(installRoot);
      if (addedPath) repaired.NODE_REPL_TRUSTED_CODE_PATHS = [...paths, installRoot].join(path.delimiter);
      if (pipe === endpoint && services.sky === installed && !addedPath) return existing;
      await mkdir(backupRoot, { recursive: true, mode: 0o700 });
      // Regeneration may replace the whole manifest and drop our pipe. Keep
      // the previous service until the operator explicitly rolls this route back.
      const previous = existsSync(backup) ? JSON.parse(await regularFile(backup)) : null;
      const keepPath = previous?.addedPath && existing.NODE_REPL_TRUSTED_CODE_PATHS === previous.installedPaths;
      const record = {
        original: previous?.original ?? services.sky, installed,
        addedPath: Boolean(addedPath || keepPath),
        originalPaths: keepPath ? previous.originalPaths : existing.NODE_REPL_TRUSTED_CODE_PATHS,
        installedPaths: repaired.NODE_REPL_TRUSTED_CODE_PATHS,
      };
      const data = Buffer.from(JSON.stringify(record) + "\n");
      try { await writeFile(backup, data, { flag: "wx", mode: 0o600 }); }
      catch (error) {
        if (error.code !== "EEXIST") throw error;
        const old = await regularFile(backup);
        if (!data.equals(old)) await atomicWrite(backup, data, old);
      }
      services.sky = installed;
      repaired.SKY_CUA_SERVICE_NATIVE_PIPE_PATH = endpoint;
    } else {
      if (pipe || services.sky === turnService) return existing;
      services.sky = skyService;
      repaired.CODEX_HOME = codexHome;
      repaired.CODEX_COMPUTER_USE_MACOS13_HOME = installRoot;
      const paths = new Set((existing.NODE_REPL_TRUSTED_CODE_PATHS || "").split(path.delimiter).filter(Boolean));
      paths.add(installRoot);
      repaired.NODE_REPL_TRUSTED_CODE_PATHS = [...paths].join(path.delimiter);
    }
  }
  if (services.sky !== JSON.parse(existing.NODE_REPL_TRUSTED_SERVICES || "{}").sky) {
    repaired.NODE_REPL_TRUSTED_SERVICES = JSON.stringify(services);
  }
  return repaired;
}

function parseTomlString(text) {
  if (text.startsWith('"') && text.endsWith('"')) return JSON.parse(text);
  if (text.startsWith("'") && text.endsWith("'") && !text.slice(1, -1).includes("'")) return text.slice(1, -1);
  throw new Error("Refusing an unsupported generated TOML string");
}

async function regularFile(target) {
  const info = await lstat(target);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Expected a regular file: ${target}`);
  return readFile(target);
}

async function atomicWrite(target, bytes, expectedBytes) {
  const temporary = `${target}.macos13-${process.pid}-${randomUUID()}.tmp`;
  try {
    const info = await lstat(target);
    await writeFile(temporary, bytes, { flag: "wx", mode: info.mode & 0o777 });
    if (!(await regularFile(target)).equals(expectedBytes)) throw new Error(`File changed while reconciling: ${target}`);
    await rename(temporary, target);
    process.stdout.write(`Repaired ${target}\n`);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}
