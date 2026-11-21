#!/usr/bin/env node
// Keep the existing compatibility LaunchAgent responsible for updates and IPC.
import { spawn } from "node:child_process";
import { lstat, mkdir, unlink } from "node:fs/promises";
import { watch } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const installRoot = process.env.INSTALL_ROOT || path.dirname(fileURLToPath(import.meta.url));
const runtimeRoot = path.join(installRoot, "runtime");
const socketPath = path.join(runtimeRoot, "backend.sock");
const backendPath = path.join(installRoot, "Codex Computer Use for macOS 13.app", "Contents", "MacOS", "codex-computer-use-macos13");
const homes = [...new Set((process.env.CODEX_HOMES || process.env.CODEX_HOME || path.dirname(installRoot)).split(path.delimiter).filter(Boolean))];
const children = new Set(), watchers = [];
let reconcileChild, queued = false, debounce, stopping = false;

await mkdir(runtimeRoot, { recursive: true, mode: 0o700 });
const runtimeInfo = await lstat(runtimeRoot);
if (!runtimeInfo.isDirectory() || runtimeInfo.isSymbolicLink() || runtimeInfo.uid !== process.getuid() || (runtimeInfo.mode & 0o077)) {
  throw new Error("Compatibility IPC requires a private, user-owned runtime directory");
}
try {
  const info = await lstat(socketPath);
  if (!info.isSocket() || info.uid !== process.getuid()) throw new Error("Refusing an unsafe compatibility socket path");
  const live = await new Promise(resolve => {
    const probe = net.createConnection(socketPath);
    probe.once("connect", () => { probe.end(); resolve(true); });
    probe.once("error", () => resolve(false));
  });
  if (live) throw new Error("Compatibility broker is already running");
  await unlink(socketPath);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const server = net.createServer(socket => {
  const child = spawn(backendPath, [], {
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.add(child);
  socket.pipe(child.stdin);
  child.stdout.pipe(socket);
  child.stderr.on("data", chunk => process.stderr.write(chunk));
  child.stdin.on("error", () => socket.destroy());
  child.stdout.on("error", () => socket.destroy());
  child.on("error", error => { console.error(`Compatibility backend: ${error.message}`); socket.destroy(); });
  child.on("exit", () => { children.delete(child); socket.destroy(); });
  socket.on("error", () => {});
  socket.on("close", () => { if (child.exitCode === null) child.kill(); });
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  // A restrictive umask makes the socket private at creation, without a window
  // in which another user could connect before a later chmod.
  const previous = process.umask(0o177);
  server.listen(socketPath, () => { process.umask(previous); resolve(); });
});
server.on("error", error => { console.error(error); shutdown(); });
console.log(`Computer Use compatibility broker ready: ${socketPath}`);

function reconcile() {
  if (stopping) return;
  if (reconcileChild) { queued = true; return; }
  queued = false;
  reconcileChild = spawn(path.join(installRoot, "reapply.sh"), [], {
    env: { ...process.env, CODEX_HOMES: homes.join(path.delimiter), INSTALL_ROOT: installRoot, REAPPLY_SETTLE_SECONDS: "0" },
    stdio: "inherit",
  });
  reconcileChild.on("error", error => console.error(`Compatibility maintenance: ${error.message}`));
  reconcileChild.on("close", code => {
    reconcileChild = null;
    if (code) console.error(`Compatibility maintenance exited ${code}`);
    if (queued && !stopping) schedule();
  });
}
function schedule() {
  clearTimeout(debounce);
  debounce = setTimeout(reconcile, 2000);
}
for (const home of homes) {
  try {
    watchers.push(watch(home, (_, name) => { if (name === "config.toml") schedule(); }));
    watchers.push(watch(path.join(home, "plugins", "cache", "openai-bundled"), { recursive: true }, schedule));
  } catch (error) {
    if (error.code !== "ENOENT") console.error(`Compatibility watch: ${error.message}`);
  }
}
const interval = setInterval(reconcile, 300_000);
reconcile();
function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(interval); clearTimeout(debounce);
  for (const watcher of watchers) watcher.close();
  reconcileChild?.kill();
  for (const child of children) child.kill();
  server.close(() => { unlink(socketPath).catch(() => {}).finally(() => process.exit(0)); });
  setTimeout(() => process.exit(0), 1000).unref();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
