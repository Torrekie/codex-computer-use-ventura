// CODEX_COMPUTER_USE_MACOS13_SKY_SERVICE
import { createRequire } from "node:module";
import { release } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createVenturaSkyClient, closeVenturaSkyClient } from "./ventura-sky-adapter.mjs";

const installRoot = path.dirname(fileURLToPath(import.meta.url));
let client;
let originalService;

/** Trusted Node REPL service for the current Sky RPC protocol. */
export async function handleRpc(request) {
  if (!needsCompatibilityBackend()) {
    originalService ??= import(originalServiceURL());
    return (await originalService).handleRpc(request);
  }
  client ??= createClient();
  if (request?.type === "setup") {
    return {
      target: client.target,
      methods: Object.keys(client).filter((name) => typeof client[name] === "function"),
    };
  }
  if (request?.type !== "execute" || !Array.isArray(request.args)) {
    throw new TypeError("Unsupported macOS Computer Use service request");
  }
  const method = Object.getOwnPropertyDescriptor(client, request.method)?.value;
  if (typeof method !== "function") {
    throw new Error(`Sky runtime method is not available: ${request.method}`);
  }
  return method(...request.args);
}

function createClient() {
  const backendPath = process.env.CODEX_COMPUTER_USE_MACOS13_BACKEND || path.join(
    installRoot, "Codex Computer Use for macOS 13.app", "Contents", "MacOS", "codex-computer-use-macos13",
  );
  // The backend already supports headless MCP startup. Modern Node REPL child
  // processes cannot initialize NSApplication's WindowServer context on 13.
  const sky = createVenturaSkyClient({
    backendPath,
    backendEnv: { ...process.env, CLAUDEX_COMPUTER_USE_HEADLESS: "1" },
    // The host native-pipe bridge reaches the compatibility broker.
    // A worker's own child process inherits its desktop-inaccessible sandbox.
    backendConnection: typeof globalThis.nodeRepl?.nativePipe?.createConnection === "function"
      ? connectBroker
      : undefined,
  });
  process.once("exit", () => closeVenturaSkyClient(sky));
  return Object.freeze({
    ...sky,
    paste(args) {
      if (args?.format !== "text") {
        throw new Error("The macOS 13 backend supports plain-text paste; use format: 'text'.");
      }
      // The existing native pasteboard strategy saves and restores clipboard data.
      return sky.type_text({ app: args.app, text: args.text, strategy: "pasteboard" });
    },
  });
}

async function connectBroker() {
  const socketPath = process.env.CODEX_COMPUTER_USE_MACOS13_SOCKET || path.join(installRoot, "runtime", "backend.sock");
  const deadline = Date.now() + 5000;
  while (true) {
    try {
      return await globalThis.nodeRepl.nativePipe.createConnection(socketPath);
    } catch (error) {
      if (Date.now() >= deadline || !/No such file|Connection refused/i.test(String(error))) throw error;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
}

function needsCompatibilityBackend() {
  if (process.env.CODEX_COMPUTER_USE_FORCE_MACOS13 === "1") return true;
  if (process.env.CODEX_COMPUTER_USE_DISABLE_MACOS13 === "1") return false;
  const [major = 0, minor = 0] = release().split(".", 2).map(Number);
  return major < 23 || (major === 23 && minor < 4);
}

function originalServiceURL() {
  const moduleDirectories = (process.env.NODE_REPL_NODE_MODULE_DIRS || "").split(path.delimiter);
  for (const directory of moduleDirectories.filter(Boolean)) {
    try {
      const require = createRequire(path.join(directory, "package.json"));
      return pathToFileURL(require.resolve("@oai/sky/service")).href;
    } catch (error) {
      if (error?.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  throw new Error("Cannot locate the original @oai/sky/service in NODE_REPL_NODE_MODULE_DIRS");
}
