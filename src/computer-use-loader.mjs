// CODEX_COMPUTER_USE_MACOS13_LOADER
import { homedir, release } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const COMPAT_RUNTIME_KEY = Symbol.for("io.github.torrekie.codex-computer-use-macos13.runtime");
const ORIGINAL_WRAPPER_NAME = "computer-use-client.openai-original.mjs";

/**
 * Install the Sky-shaped runtime expected by the bundled Computer Use skill.
 * On supported systems the untouched, locally backed-up OpenAI wrapper remains
 * authoritative. Older systems use the open macOS 13 MCP backend instead.
 */
export async function setupComputerUseRuntime({ globals = globalThis } = {}) {
  const env = requireNodeReplEnv();
  if (!needsMacOS13Backend(env)) {
    const original = await import(originalWrapperURL());
    if (typeof original.setupComputerUseRuntime !== "function") {
      throw new Error("The saved OpenAI Computer Use wrapper is invalid");
    }
    return original.setupComputerUseRuntime({ globals });
  }

  const installedRuntime = Reflect.get(globalThis, COMPAT_RUNTIME_KEY);
  if (installedRuntime != null) {
    Reflect.set(globalThis, "sky", installedRuntime);
    Reflect.set(globals, "sky", installedRuntime);
    return installedRuntime;
  }

  const compatRoot = compatibilityRoot(env);
  const adapterURL = pathToFileURL(path.join(compatRoot, "ventura-sky-adapter.mjs")).href;
  const backendPath =
    env["CODEX_COMPUTER_USE_MACOS13_BACKEND"] ||
    path.join(
      compatRoot,
      "Codex Computer Use for macOS 13.app",
      "Contents",
      "MacOS",
      "codex-computer-use-macos13",
    );
  const adapter = await import(adapterURL);
  if (typeof adapter.createVenturaSkyClient !== "function") {
    throw new Error("The macOS 13 Computer Use adapter is invalid");
  }

  const sky = Object.freeze(adapter.createVenturaSkyClient({ backendPath }));
  Reflect.set(globalThis, COMPAT_RUNTIME_KEY, sky);
  Reflect.set(globalThis, "sky", sky);
  Reflect.set(globals, "sky", sky);
  return sky;
}

function originalWrapperURL() {
  const wrapperDirectory = path.dirname(fileURLToPath(import.meta.url));
  return pathToFileURL(path.join(wrapperDirectory, ORIGINAL_WRAPPER_NAME)).href;
}

function compatibilityRoot(env) {
  if (nonempty(env["CODEX_COMPUTER_USE_MACOS13_HOME"]) != null) {
    return path.resolve(env["CODEX_COMPUTER_USE_MACOS13_HOME"]);
  }
  const codexHome = nonempty(env["CODEX_HOME"]) ?? path.join(homedir(), ".codex");
  return path.join(codexHome, "computer-use-macos13");
}

function needsMacOS13Backend(env) {
  if (env["CODEX_COMPUTER_USE_FORCE_MACOS13"] === "1") {
    return true;
  }
  if (env["CODEX_COMPUTER_USE_DISABLE_MACOS13"] === "1") {
    return false;
  }

  const [major = 0, minor = 0] = release()
    .split(".", 2)
    .map((part) => Number.parseInt(part, 10));
  return major < 23 || (major === 23 && minor < 4);
}

function nonempty(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function requireNodeReplEnv() {
  const nodeRepl = globalThis.nodeRepl;
  if (nodeRepl?.env == null) {
    throw new Error("Computer Use requires nodeRepl.env");
  }
  return nodeRepl.env;
}
