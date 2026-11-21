#!/usr/bin/env node
// Reconcile only generated Computer Use service/environment settings.
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const argumentsList = process.argv.slice(2);
const command = argumentsList.shift();
if (!["apply", "restore"].includes(command)) throw new Error("Usage: patch-services.mjs <apply|restore> --codex-home PATH --install-root PATH");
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
if (command === "apply") await regularFile(skyService);
const canonicalCache = await realpath(path.join(codexHome, "plugins", "cache"));
const sharedCache = await realpath(path.join(path.dirname(installRoot), "plugins", "cache")).catch(() => null);
const pluginRoot = path.join(codexHome, "plugins", "cache", "openai-bundled", "unified-computer-use");
const versionEntries = await readdir(pluginRoot, { withFileTypes: true }).catch((error) => {
  if (error.code === "ENOENT") return [];
  throw error;
});
for (const entry of versionEntries) {
  if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
  const target = path.join(pluginRoot, entry.name, ".mcp.json");
  const bytes = await regularFile(target);
  const manifest = JSON.parse(bytes);
  const server = manifest.mcpServers?.cua_repl;
  const env = server?.env;
  const computerEnabled = env?.CUA_REPL_ENABLED_SURFACES?.split(",").includes("computer");
  if (!env?.CUA_REPL_NODE_REPL_PATH && !computerEnabled) continue;
  const repaired = repairedEnvironment(env);
  if (repaired === env) continue;
  server.env = repaired;
  const updated = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  if (!updated.equals(bytes)) await atomicWrite(target, updated, bytes);
}

const configPath = path.join(codexHome, "config.toml");
const configBytes = await regularFile(configPath);
const configText = configBytes.toString("utf8");
let updatedConfigText = configText;
const sectionPattern = /^\[mcp_servers\.node_repl\.env\][ \t]*\r?\n([\s\S]*?)(?=^\[|(?![\s\S]))/gm;
const sections = [...configText.matchAll(sectionPattern)];
if (sections.length > 1) throw new Error(`Duplicate node_repl environment sections: ${configPath}`);
if (sections.length === 1) {
  const section = sections[0];
  const existing = {};
  for (const key of ["NODE_REPL_TRUSTED_SERVICES", "NODE_REPL_TRUSTED_CODE_PATHS", "CODEX_HOME", "CODEX_COMPUTER_USE_MACOS13_HOME"]) {
    const match = section[1].match(new RegExp(`^${key}[ \\t]*=[ \\t]*(.+)[ \\t]*$`, "m"));
    if (match) existing[key] = parseTomlString(match[1].trim());
  }
  const repaired = repairedEnvironment(existing);
  const selected = ["NODE_REPL_TRUSTED_SERVICES", "NODE_REPL_TRUSTED_CODE_PATHS", "CODEX_HOME", "CODEX_COMPUTER_USE_MACOS13_HOME"];
  let content = section[1];
  for (const key of selected) {
    if (repaired[key] === undefined) {
      content = content.replace(new RegExp(`^${key}[ \\t]*=.*\\n?`, "m"), "");
      continue;
    }
    const line = `${key} = ${JSON.stringify(repaired[key])}`;
    const pattern = new RegExp(`^${key}[ \\t]*=.*$`, "m");
    content = pattern.test(content) ? content.replace(pattern, () => line) : `${content.trimEnd()}\n${line}\n\n`;
  }
  const updatedSection = section[0].slice(0, section[0].length - section[1].length) + content;
  updatedConfigText = configText.slice(0, section.index) + updatedSection + configText.slice(section.index + section[0].length);
}
updatedConfigText = await repairDirectServer(updatedConfigText);
const updatedConfigBytes = Buffer.from(updatedConfigText);
if (!updatedConfigBytes.equals(configBytes)) await atomicWrite(configPath, updatedConfigBytes, configBytes);

async function repairDirectServer(text) {
  const marker = "# CODEX_COMPUTER_USE_MACOS13_DIRECT_SERVER";
  const pattern = /^\[mcp_servers\.computer-use\][ \t]*\r?\n([\s\S]*?)(?=^\[|(?![\s\S]))/gm;
  const sections = [...text.matchAll(pattern)];
  if (sections.length > 1) throw new Error(`Duplicate direct Computer Use sections: ${configPath}`);
  const section = sections[0];
  const backupRoot = path.join(installRoot, "direct-server-backups");
  const backup = path.join(backupRoot, `${path.basename(codexHome)}.toml`);
  const absent = "# No previous computer-use server\n";
  if (command === "restore") {
    if (!section?.[1].includes(marker)) return text;
    const saved = (await regularFile(backup)).toString("utf8");
    const replacement = saved === absent ? "" : saved;
    return text.slice(0, section.index) + replacement + text.slice(section.index + section[0].length);
  }
  if (!section?.[1].includes(marker)) {
    await mkdir(backupRoot, { recursive: true, mode: 0o700 });
    try {
      await writeFile(backup, section?.[0] || absent, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  let content = section?.[1] || "";
  if (!content.includes(marker)) content = `${marker}\n${content}`;
  const wrapper = path.join(installRoot, "computer-use-with-broker.sh");
  const wrapperInfo = await lstat(wrapper).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const directCommand = wrapperInfo?.isFile() && (wrapperInfo.mode & 0o111)
    ? wrapper
    : path.join(installRoot, "Codex Computer Use for macOS 13.app", "Contents", "MacOS", "codex-computer-use-macos13");
  const values = {
    command: JSON.stringify(directCommand),
    args: "[]",
    cwd: JSON.stringify(installRoot),
    enabled: "true",
    startup_timeout_sec: "20",
  };
  for (const [key, value] of Object.entries(values)) {
    const linePattern = new RegExp(`^${key}[ \\t]*=.*$`, "m");
    const line = `${key} = ${value}`;
    content = linePattern.test(content) ? content.replace(linePattern, () => line) : `${content.trimEnd()}\n${line}\n\n`;
  }
  const replacement = `[mcp_servers.computer-use]\n${content}`;
  return section ? text.slice(0, section.index) + replacement + text.slice(section.index + section[0].length) : `${text.trimEnd()}\n\n${replacement}`;
}

function repairedEnvironment(existing) {
  const services = existing.NODE_REPL_TRUSTED_SERVICES ? JSON.parse(existing.NODE_REPL_TRUSTED_SERVICES) : {};
  if (!services || typeof services !== "object" || Array.isArray(services)) throw new Error("Invalid trusted services map");
  if (command === "restore") {
    if (services.sky !== skyService) return existing;
    services.sky = "@oai/sky/service";
    const restored = { ...existing, NODE_REPL_TRUSTED_SERVICES: JSON.stringify(services) };
    if (restored.CODEX_COMPUTER_USE_MACOS13_HOME === installRoot) delete restored.CODEX_COMPUTER_USE_MACOS13_HOME;
    return restored;
  }
  services.sky = skyService;
  const trustedPaths = new Set((existing.NODE_REPL_TRUSTED_CODE_PATHS || "").split(path.delimiter).filter(Boolean));
  trustedPaths.add(codexHome);
  trustedPaths.add(canonicalCache);
  if (sharedCache) trustedPaths.add(sharedCache);
  trustedPaths.add(installRoot);
  return {
    ...existing,
    CODEX_HOME: codexHome,
    CODEX_COMPUTER_USE_MACOS13_HOME: installRoot,
    NODE_REPL_TRUSTED_SERVICES: JSON.stringify(services),
    NODE_REPL_TRUSTED_CODE_PATHS: [...trustedPaths].join(path.delimiter),
  };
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
