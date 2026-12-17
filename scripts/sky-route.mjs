import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function nativeExecutable(root) {
  return path.join(root, "native-sky", "Codex Computer Use for macOS 13.app", "Contents", "MacOS", "codex-computer-use-macos13");
}

export function skySocket(installRoot, home) {
  // Two Codex homes may share the same installation, but have different policies.
  const key = createHash("sha256").update(path.resolve(home)).digest("hex").slice(0, 12);
  return path.join(installRoot, "runtime", "sky-" + key + ".sock");
}

export function skyClient(directories) {
  for (const directory of (directories || "").split(path.delimiter).filter(path.isAbsolute)) {
    const require = createRequire(path.join(directory, "package.json"));
    let service;
    try {
      service = pathToFileURL(require.resolve("@oai/sky/service"));
    } catch (error) {
      if (error.code === "MODULE_NOT_FOUND") continue;
      throw error;
    }
    const mac = new URL("./targets/mac/", service);
    const client = readFileSync(new URL("client.js", mac));
    const hash = createHash("sha256").update(client).digest("hex");
    if (hash === "25acfeedfd8379c0392d38e97128045f1091f731cb0c3f66fe91b4503eb783bb") {
      return { service, mac, forwardTurn: true }; // 0.8.5
    }
    if (hash === "db128105a772c1df46ae21f8debd687ea1ad6d0da079b9f0f9f9d1bc54284de1") {
      return { service, mac, forwardTurn: false }; // 0.8.8
    }
    throw new Error("Unrecognized Sky macOS client. Verify its IPC contract before enabling the native route.");
  }
  throw new Error("Cannot locate the official @oai/sky/service in NODE_REPL_NODE_MODULE_DIRS");
}

export function nativeEnabled(root) {
  try {
    const marker = path.join(root, "native-sky.enabled");
    const info = lstatSync(marker);
    if (!info.isFile() || info.uid !== process.getuid() || readFileSync(marker, "utf8").trim() !== "CodexComputerUseIPC-5") {
      throw new Error("Invalid native Computer Use opt-in");
    }
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// Published by the broker after the signed child has successfully bound and
// started listening. A leftover socket inode from a prior run is insufficient.
export function nativeListener(root, home) {
  const socket = skySocket(root, home);
  try {
    const directory = lstatSync(path.dirname(socket));
    const endpoint = lstatSync(socket);
    const record = lstatSync(socket + ".json");
    if (!directory.isDirectory() || !endpoint.isSocket() || !record.isFile() ||
        [directory, endpoint, record].some(info => info.uid !== process.getuid() || (info.mode & 0o077))) {
      throw new Error("Unsafe native Computer Use runtime");
    }
    const listener = JSON.parse(readFileSync(socket + ".json", "utf8"));
    if (!Number.isSafeInteger(listener.pid) || listener.pid <= 1 || listener.ino !== endpoint.ino ||
        listener.home !== home) return null;
    process.kill(listener.pid, 0);
    return listener;
  } catch (error) {
    if (["ENOENT", "ESRCH"].includes(error.code)) return null;
    throw error;
  }
}
