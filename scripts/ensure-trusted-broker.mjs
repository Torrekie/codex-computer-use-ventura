#!/usr/bin/env node
// Run only from the trusted Codex MCP parent, not from a login LaunchAgent.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nativeEnabled, nativeExecutable, nativeListener, skySocket } from "./sky-route.mjs";

const installRoot = process.env.INSTALL_ROOT || path.dirname(fileURLToPath(import.meta.url));
const runtimeRoot = path.join(installRoot, "runtime");
const socketPath = path.join(runtimeRoot, "backend.sock");
const brokerPath = path.join(installRoot, "runtime-maintainer.mjs");
const ownerPath = path.join(runtimeRoot, "trusted-broker-owner.json");
const lockPath = path.join(runtimeRoot, "trusted-broker-start.lock");
const stopRequested = process.argv[2] === "--stop";
const retireSky = process.argv[2] === "--retire-sky";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const message = text => process.stderr.write(`Computer Use broker: ${text}\n`);
function maintenanceHomes() {
  if (process.env.CODEX_HOMES) return process.env.CODEX_HOMES;
  // Retain the old agent's two-home maintenance scope after it is disabled.
  const plist = path.join(homedir(), "Library/LaunchAgents/io.github.torrekie.codex-computer-use-macos13.plist");
  try {
    return execFileSync("/usr/bin/plutil", ["-extract", "EnvironmentVariables.CODEX_HOMES", "raw", "-o", "-", plist], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    const homes = [path.dirname(installRoot), process.env.CODEX_HOME, path.join(homedir(), ".codex-2")];
    return [...new Set(homes.filter(Boolean))].join(path.delimiter);
  }
}

function processStamp(pid, env = { ...process.env, LC_ALL: "C" }) {
  try {
    return execFileSync("/bin/ps", ["-ww", "-p", String(pid), "-o", "lstart=", "-o", "command="], { encoding: "utf8", env }).trim();
  } catch { return ""; }
}
function readRecord(file) {
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid()) throw new Error(`Unsafe record: ${file}`);
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
function ownedProcess(record) {
  if (!Number.isInteger(record?.pid) || record.pid <= 1 || !record.processStamp) return false;
  return processStamp(record.pid) === record.processStamp ||
    processStamp(record.pid, process.env) === record.processStamp;
}
function hasOnlyListeningSocket(pid, expected) {
  // Node's child stdout pipe is a socketpair on Darwin, even after the
  // listener has announced readiness. Count only non-stdio connections.
  const sockets = execFileSync("/usr/sbin/lsof", ["-a", "-U", "-p", String(pid), "-d", "^0,^1,^2", "-Fn"], {
    encoding: "utf8",
  }).split("\n").filter(line => line.startsWith("n"));
  return sockets.length === 1 && sockets[0] === "n" + expected;
}
function idleListeners(owner) {
  if (!hasOnlyListeningSocket(owner.pid, socketPath)) return false;
  for (const name of fs.readdirSync(runtimeRoot).filter(name => /^sky-[0-9a-f]{12}\.sock\.json$/.test(name))) {
    const record = readRecord(path.join(runtimeRoot, name));
    if (record?.broker !== owner.pid) continue;
    const endpoint = skySocket(installRoot, record.home);
    if (nativeListener(installRoot, record.home)?.pid !== record.pid ||
        !hasOnlyListeningSocket(record.pid, endpoint)) return false;
  }
  return true;
}
async function stopOwnedBroker(owner) {
  if (!ownedProcess(owner) || !owner.processStamp.includes(brokerPath)) return;
  process.kill(owner.pid, "SIGTERM");
  const deadline = Date.now() + 3000;
  while (ownedProcess(owner) && Date.now() < deadline) await sleep(50);
  if (ownedProcess(owner)) throw new Error("Owned broker did not stop");
}
function doctor() {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = "", done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error("Broker doctor timed out")), 2500);
    socket.once("error", error => finish(error));
    socket.once("end", () => finish(new Error("Broker closed before doctor response")));
    socket.once("connect", () => {
      const requests = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "trusted-broker-start", version: "1" } } },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "doctor", arguments: { prompt: false } } },
      ];
      socket.write(requests.map(request => JSON.stringify(request)).join("\n") + "\n");
    });
    socket.on("data", bytes => {
      buffer += bytes;
      while (buffer.includes("\n")) {
        const index = buffer.indexOf("\n"), line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        try {
          const response = JSON.parse(line);
          if (response.id !== 2) continue;
          const state = response.result?.structuredContent;
          if (!state?.permissions) throw new Error("Broker returned an invalid doctor response");
          finish(null, state);
        } catch (error) { finish(error); }
      }
    });
  });
}
function trusted(state) {
  return state.permissions.accessibilityTrusted && state.permissions.screenRecordingTrusted;
}
async function currentState() {
  try { return await doctor(); }
  catch (error) {
    if (["ENOENT", "ECONNREFUSED"].includes(error.code)) return null;
    throw error;
  }
}

if ((stopRequested || retireSky) && !fs.existsSync(runtimeRoot)) process.exit(0);
fs.mkdirSync(runtimeRoot, { recursive: true, mode: 0o700 });
const info = fs.lstatSync(runtimeRoot);
if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o077)) {
  throw new Error("Compatibility IPC requires a private, user-owned runtime directory");
}
let locked = false;
try {
  const deadline = Date.now() + 10000;
  while (!locked) {
    try {
      const descriptor = fs.openSync(lockPath, "wx", 0o600);
      fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid, processStamp: processStamp(process.pid) }));
      fs.closeSync(descriptor);
      locked = true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let owner;
      try { owner = readRecord(lockPath); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      if (owner && !ownedProcess(owner)) { fs.unlinkSync(lockPath); continue; }
      if (Date.now() >= deadline) throw new Error("Another trusted broker startup is still in progress");
      await sleep(100);
    }
  }
  if (retireSky) {
    const owner = readRecord(ownerPath);
    if (ownedProcess(owner) && owner.skyProtocol === 5 && owner.processStamp.includes(brokerPath)) {
      const current = await currentState();
      if (!current || !trusted(current)) throw new Error("Cannot verify the previous desktop relay");
      process.kill(owner.pid, "SIGUSR2");
    }
  } else if (stopRequested) {
    const owner = readRecord(ownerPath);
    if (ownedProcess(owner)) {
      const state = await currentState();
      if (state?.desktopSession?.active !== false || state?.desktopSession?.externalExclusiveLock !== false ||
          !idleListeners(owner)) throw new Error("The broker has active clients or cannot be verified as idle");
      await stopOwnedBroker(owner);
    }
  } else {
    await startBroker();
  }
} finally {
  if (locked) fs.unlinkSync(lockPath);
}

async function startBroker() {
  let state = await currentState();
  let owner = readRecord(ownerPath);
  const native = nativeEnabled(installRoot);
  const candidate = native ? fs.lstatSync(nativeExecutable(installRoot)).ino : undefined;
  if (state && trusted(state) && (!native || (owner?.skyProtocol === 5 && owner.candidate === candidate))) {
    message("reusing desktop-authorized broker");
  } else {
    if (state) {
      if (state.desktopSession?.active !== false || state.desktopSession?.externalExclusiveLock !== false) {
        throw new Error("Existing broker needs replacement and is busy or its session status is unknown; keep the current session intact");
      }
      if (!ownedProcess(owner) || !owner.processStamp.includes(brokerPath)) {
        throw new Error("Existing broker has no desktop grants and was not started by this wrapper; disable the old compatibility LaunchAgent while idle first");
      }
      if (!idleListeners(owner)) {
        throw new Error("Existing broker has an open client connection; keep the current session intact");
      }
      message("restarting this wrapper's idle broker for the current desktop route");
      await stopOwnedBroker(owner);
    } else if (ownedProcess(owner)) {
      throw new Error("Owned broker is alive but not listening; leaving it untouched");
    }
    const descriptor = fs.openSync(path.join(runtimeRoot, "trusted-broker.log"), "a", 0o600);
    const child = spawn(process.execPath, [brokerPath], {
      detached: true,
      stdio: ["ignore", descriptor, descriptor],
      env: { ...process.env, INSTALL_ROOT: installRoot, CODEX_HOMES: maintenanceHomes(), CODEX_COMPUTER_USE_TRUSTED_BROKER: "1", CLAUDEX_COMPUTER_USE_HEADLESS: "1" },
    });
    fs.closeSync(descriptor);
    await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
    const startedOwner = { pid: child.pid, processStamp: processStamp(child.pid), skyProtocol: 5, candidate };
    owner = startedOwner;
    fs.writeFileSync(ownerPath, JSON.stringify(startedOwner) + "\n", { mode: 0o600 });
    child.unref();
    const deadline = Date.now() + 8000;
    do {
      state = await currentState();
      if (state) break;
      await sleep(100);
    } while (Date.now() < deadline);
    if (!state || !trusted(state)) {
      if (ownedProcess(startedOwner)) process.kill(startedOwner.pid, "SIGTERM");
      throw new Error("Broker started in this context without both desktop grants; no privacy prompt or grant was requested");
    }
    message("started desktop-authorized broker");
  }
  if (native) {
    if (!ownedProcess(owner) || !owner.processStamp.includes(brokerPath)) {
      throw new Error("The active desktop broker does not belong to this installation");
    }
    const homes = maintenanceHomes().split(path.delimiter).filter(home => home && fs.existsSync(path.join(home, "config.toml")));
    const ready = () => homes.every(home => nativeListener(installRoot, home)?.broker === owner.pid);
    if (!ready()) {
      process.kill(owner.pid, "SIGUSR2");
      const limit = Date.now() + 8000;
      while (!ready() && Date.now() < limit) await sleep(100);
      if (!ready()) throw new Error("The native desktop service is not ready. The previous route was retained.");
    }
  }
}
