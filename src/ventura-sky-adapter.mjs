import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, readdir, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_TIMEOUT_MS = 30_000;
const MCP_PROTOCOL_VERSION = "2025-03-26";
const HEADER_SEPARATOR = Buffer.from("\r\n\r\n");
const MAX_MCP_HEADER_BYTES = 64 * 1024;
const MAX_MCP_BODY_BYTES = 32 * 1024 * 1024;
const MAX_SCREENSHOT_BYTES = 16 * 1024 * 1024;
const MAX_SCREENSHOT_FILES = 8;
const MAX_SCREENSHOT_DIRECTORIES = 16;
const MAX_SCREENSHOT_AGE_MS = 24 * 60 * 60 * 1_000;
const MAX_DIFF_ENTRIES = 80;
const MAX_DIFF_LINE_LENGTH = 300;
const PERMISSION_ERROR_PATTERN = /(?:Accessibility|Screen Recording) permission is required/i;
const APP_NOT_FOUND_PATTERN = /appNotFound\(\"([^\"]+)\"\)/;
const BUNDLE_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z0-9.-]+$/;
const ACKNOWLEDGE_MUTATION = { "io.github.torrekie/postActionState": false };

class McpProcessClient {
  constructor(command, timeoutMs = DEFAULT_TIMEOUT_MS, backendEnv, backendConnection) {
    this.command = command;
    this.timeoutMs = timeoutMs;
    this.backendEnv = backendEnv;
    this.backendConnection = backendConnection;
    this.child = null;
    this.initialized = false;
    this.stdoutBuffer = Buffer.alloc(0);
    this.stderrTail = "";
    this.nextRequestId = 1;
    this.pending = new Map();
    this.startPromise = null;
  }

  async start() {
    if (this.child != null && this.child.exitCode == null && this.initialized) {
      return;
    }
    if (this.startPromise != null) {
      return this.startPromise;
    }

    this.startPromise = this.startFreshProcess();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async startFreshProcess() {
    this.stdoutBuffer = Buffer.alloc(0);
    this.stderrTail = "";
    this.initialized = false;
    const child = this.backendConnection
      ? new RemoteMcpBackend(await this.backendConnection())
      : spawn(this.command, [], { stdio: ["pipe", "pipe", "pipe"], env: this.backendEnv });
    this.child = child;

    child.stdout.on("data", (chunk) => {
      if (this.child === child) this.consumeStdout(chunk, child);
    });
    child.stdout.on("error", (error) => this.failProcess(error, child));
    child.stderr.on("data", (chunk) => {
      if (this.child === child) {
        this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-16_384);
      }
    });
    child.stderr.on("error", (error) => this.failProcess(error, child));
    child.stdin.on("error", (error) => this.failProcess(error, child));
    child.on("error", (error) => this.failProcess(error, child));
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.initialized = false;
      const detail = this.stderrTail.trim();
      const suffix = detail ? `: ${detail}` : "";
      this.rejectPending(
        new Error(
          `Ventura Computer Use backend exited (code=${String(code)}, signal=${String(signal)})${suffix}`,
        ),
        child,
      );
    });

    const initializeResult = await this.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: {
        name: "codex-ventura-sky-adapter",
        version: "1.0.0",
      },
    });
    if (
      initializeResult?.protocolVersion !== MCP_PROTOCOL_VERSION ||
      initializeResult?.serverInfo?.name !== "claudex-computer-use"
    ) {
      const error = new Error("Ventura Computer Use backend returned an incompatible MCP handshake");
      this.failProcess(error, child);
      throw error;
    }
    this.notify("notifications/initialized", {});
    if (this.child !== child) {
      throw new Error("Ventura Computer Use backend exited during initialization");
    }
    this.initialized = true;
  }

  consumeStdout(chunk, child) {
    this.stdoutBuffer = Buffer.concat([this.stdoutBuffer, Buffer.from(chunk)]);

    while (true) {
      const headerEnd = this.stdoutBuffer.indexOf(HEADER_SEPARATOR);
      if (headerEnd < 0) {
        if (this.stdoutBuffer.length > MAX_MCP_HEADER_BYTES) {
          this.failProcess(new Error("Ventura Computer Use backend sent an oversized MCP header"), child);
        }
        return;
      }
      if (headerEnd > MAX_MCP_HEADER_BYTES) {
        this.failProcess(new Error("Ventura Computer Use backend sent an oversized MCP header"), child);
        return;
      }

      const header = this.stdoutBuffer.subarray(0, headerEnd).toString("utf8");
      const lengthMatch = /(?:^|\r\n)Content-Length:\s*(\d+)\s*(?:\r\n|$)/i.exec(header);
      if (lengthMatch == null) {
        this.failProcess(new Error(`Invalid MCP header from Ventura backend: ${header}`), child);
        return;
      }

      const bodyLength = Number(lengthMatch[1]);
      if (!Number.isSafeInteger(bodyLength) || bodyLength < 0 || bodyLength > MAX_MCP_BODY_BYTES) {
        this.failProcess(
          new Error(`Ventura Computer Use backend sent an invalid MCP body length: ${lengthMatch[1]}`),
          child,
        );
        return;
      }
      const bodyStart = headerEnd + HEADER_SEPARATOR.length;
      const bodyEnd = bodyStart + bodyLength;
      if (this.stdoutBuffer.length < bodyEnd) {
        return;
      }

      const body = this.stdoutBuffer.subarray(bodyStart, bodyEnd).toString("utf8");
      this.stdoutBuffer = this.stdoutBuffer.subarray(bodyEnd);

      try {
        this.handleMessage(JSON.parse(body));
      } catch (error) {
        this.failProcess(
          new Error(`Invalid MCP message from Ventura backend: ${body}`, { cause: error }),
          child,
        );
        return;
      }
    }
  }

  handleMessage(message) {
    if (message == null || message.id == null) {
      return;
    }

    const pending = this.pending.get(String(message.id));
    if (pending == null) {
      return;
    }
    this.pending.delete(String(message.id));
    clearTimeout(pending.timeout);

    if (message.error != null) {
      pending.reject(
        new Error(message.error.message ?? "Ventura Computer Use backend returned an MCP error"),
      );
      return;
    }
    pending.resolve(message.result);
  }

  async request(method, params, timeoutMs = this.timeoutMs) {
    if (method !== "initialize") {
      await this.start();
    }
    const child = this.child;
    if (child == null || child.exitCode != null || child.stdin.destroyed) {
      throw new Error("Ventura Computer Use backend is not running");
    }

    const id = this.nextRequestId++;
    const response = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(String(id));
        const error = new Error(`Ventura Computer Use backend timed out during ${method}`);
        reject(error);
        this.failProcess(error, child);
      }, timeoutMs);
      this.pending.set(String(id), { resolve, reject, timeout, child });
    });

    try {
      this.writeMessage({ jsonrpc: "2.0", id, method, params }, child);
    } catch (error) {
      const pending = this.pending.get(String(id));
      if (pending != null) {
        clearTimeout(pending.timeout);
        this.pending.delete(String(id));
      }
      this.failProcess(error, child);
      throw error;
    }
    return response;
  }

  notify(method, params) {
    this.writeMessage({ jsonrpc: "2.0", method, params });
  }

  writeMessage(message, expectedChild = this.child) {
    const child = this.child;
    if (child == null || child !== expectedChild || child.stdin.destroyed) {
      throw new Error("Ventura Computer Use backend is not running");
    }
    const body = Buffer.from(JSON.stringify(message), "utf8");
    if (body.length > MAX_MCP_BODY_BYTES) {
      throw new Error(`Ventura Computer Use MCP request is too large: ${body.length}`);
    }
    child.stdin.write(Buffer.concat([
      Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"),
      body,
    ]));
  }

  async callTool(name, args, meta) {
    const result = await this.request("tools/call", {
      name,
      arguments: args ?? {},
      _meta: meta,
    });
    if (result?.isError) {
      const text = result.structuredContent?.error ?? firstTextContent(result);
      throw new Error(text || `Ventura Computer Use tool ${name} failed`);
    }
    return result;
  }

  failProcess(error, expectedChild = this.child) {
    const child = this.child;
    if (child == null || child !== expectedChild) return;
    this.child = null;
    this.initialized = false;
    this.rejectPending(error, child);
    if (child != null && child.exitCode == null) {
      try {
        child.kill();
      } catch {
        // The process may have exited between the state check and kill.
      }
    }
  }

  rejectPending(error, child = null) {
    for (const [id, pending] of this.pending) {
      if (child != null && pending.child !== child) continue;
      clearTimeout(pending.timeout);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  close() {
    const child = this.child;
    if (child == null) return;
    this.child = null;
    this.initialized = false;
    this.rejectPending(new Error("Ventura Computer Use backend was closed"), child);
    child.stdin.destroy();
    if (child.exitCode == null) child.kill();
  }
}

class RemoteMcpBackend extends EventEmitter {
  constructor(stream) {
    super();
    this.exitCode = null;
    this.stdout = stream;
    this.stderr = new EventEmitter();
    this.stdin = {
      on: (...args) => stream.on(...args),
      write: (...args) => stream.write(...args),
      destroy: () => stream.end(),
    };
    this.stream = stream;
    stream.on("close", () => {
      this.exitCode = 0;
      this.emit("exit", 0, null);
    });
  }
  kill() { this.stream.end(); }
}

class VenturaSkyRuntime {
  constructor(command, { timeoutMs = DEFAULT_TIMEOUT_MS, backendEnv, backendConnection } = {}) {
    this.client = new McpProcessClient(command, timeoutMs, backendEnv, backendConnection);
    this.permissionPrompted = false;
    this.screenshotRoot = path.join(tmpdir(), "codex-computer-use-ventura");
    this.screenshotDirectory = path.join(this.screenshotRoot, randomUUID());
    this.windowTransforms = new Map();
    this.fullTextByApp = new Map();
  }

  async listApps() {
    setComputerUseResponseMeta(null);
    const result = await this.client.callTool("list_apps", {});
    const apps = result?.structuredContent?.apps;
    if (!Array.isArray(apps)) {
      throw new Error("Ventura Computer Use returned an invalid app list");
    }
    return apps.map((app) => ({
      id: app.bundleIdentifier ?? app.localizedName ?? String(app.pid),
      displayName: app.localizedName ?? undefined,
      isRunning: true,
    }));
  }

  async getAppState(args) {
    const prepared = await prepareAppCall(args ?? {}, "get_app_state.app");
    await this.authorizeApp(prepared);
    const result = await this.callAppToolWithLaunchRetry("get_app_state", prepared);
    const state = await this.normalizeAppState(prepared, result, args?.disableDiff === true);
    this.rememberWindowTransform(prepared, result, state.screenshot !== null);
    return state;
  }

  async runMutation(name, args) {
    const normalizedArgs = normalizeMutationAliases(name, args ?? {});
    const prepared = await prepareAppCall(normalizedArgs, `${name}.app`);
    await this.authorizeApp(prepared);
    prepared.args = this.mapScreenshotCoordinates(name, prepared);
    await this.callAppToolWithLaunchRetry(name, prepared, ACKNOWLEDGE_MUTATION);
  }

  async authorizeApp(prepared) {
    setComputerUseResponseMeta(prepared.appId);
    const createElicitation = globalThis.nodeRepl?.createElicitation;
    if (typeof createElicitation !== "function") return;

    const result = await createElicitation({
      message: `Allow Computer Use to use "${prepared.displayName}"?`,
      meta: {
        codex_approval_kind: "mcp_tool_call",
        connector_id: "computer-use",
        connector_name: "Computer Use",
        persist: ["session", "always"],
        riskLevel: "low",
        tool_params: { app: prepared.appId },
        tool_params_display: [
          { name: "app", display_name: "App", value: prepared.displayName },
        ],
      },
    });
    if (result?.action !== "accept") {
      throw new Error(`Computer Use was not approved to use ${prepared.displayName}`);
    }
  }

  async callAppToolWithLaunchRetry(name, prepared, meta) {
    const call = () => this.client.callTool(name, prepared.args, meta);
    try {
      return await this.callBackend(call);
    } catch (error) {
      const message = errorMessage(error);
      const appNotFound = APP_NOT_FOUND_PATTERN.exec(message);
      if (appNotFound != null) {
        await launchApplication(prepared, appNotFound[1]);
        await this.waitForRunningApp(prepared);
        try {
          return await this.callBackend(call);
        } catch (retryError) {
          return this.handlePermissionError(retryError);
        }
      }
      return this.handlePermissionError(error);
    }
  }

  async callBackend(operation) {
    const withSuspendedTimeout = globalThis.nodeRepl?.withSuspendedTimeout;
    return typeof withSuspendedTimeout === "function"
      ? withSuspendedTimeout(operation)
      : operation();
  }

  async waitForRunningApp(prepared) {
    const deadline = Date.now() + 5_000;
    do {
      const result = await this.client.callTool("list_apps", {});
      const apps = result?.structuredContent?.apps;
      const match = Array.isArray(apps) ? selectAppMatch(apps, prepared) : null;
      if (match != null) {
        if (typeof match.bundleIdentifier === "string" && match.bundleIdentifier !== "") {
          prepared.appId = match.bundleIdentifier;
          prepared.args = { ...prepared.args, app: match.bundleIdentifier };
        }
        if (typeof match.localizedName === "string" && match.localizedName !== "") {
          prepared.displayName = match.localizedName;
        }
        setComputerUseResponseMeta(prepared.appId);
        return;
      }
      await delay(100);
    } while (Date.now() < deadline);
    throw new Error(`Launched app did not become available: ${prepared.displayName}`);
  }

  async handlePermissionError(error) {
    const message = errorMessage(error);
    if (!PERMISSION_ERROR_PATTERN.test(message)) {
      throw error;
    }

    if (!this.permissionPrompted) {
      await this.promptForPermissions();
    }

    throw new Error(
      `${message} Approve \"Codex Computer Use for macOS 13\" in Privacy & Security, then retry.`,
      { cause: error },
    );
  }

  async promptForPermissions() {
    if (this.permissionPrompted) return;
    this.permissionPrompted = true;
    try {
      await this.client.callTool("doctor", { prompt: true });
    } catch {
      // Permission prompting is best-effort; preserve the originating result.
    }
  }

  async normalizeAppState(prepared, result, disableDiff) {
    const fullText = firstTextContent(result);
    const image = result?.content?.find((item) => item?.type === "image" && item?.data);
    let screenshot = null;
    if (image != null) {
      const bytes = Buffer.from(image.data, "base64");
      if (bytes.length > MAX_SCREENSHOT_BYTES) {
        throw new Error(`Ventura Computer Use screenshot is too large: ${bytes.length}`);
      }
      await pruneScreenshotRoot(this.screenshotRoot, this.screenshotDirectory);
      await mkdir(this.screenshotDirectory, { recursive: true, mode: 0o700 });
      const screenshotPath = path.join(this.screenshotDirectory, `${randomUUID()}.png`);
      await writeFile(screenshotPath, bytes, { mode: 0o600 });
      await pruneScreenshots(this.screenshotDirectory);
      screenshot = { url: pathToFileURL(screenshotPath).href };
    } else if (!this.permissionPrompted) {
      // A windowless app can return an AX tree without a screenshot even with Screen Recording.
      const state = await this.client.callTool("doctor", { prompt: false });
      if (state?.structuredContent?.permissions?.screenRecordingTrusted === false) {
        await this.promptForPermissions();
      }
    }

    const snapshot = result?.structuredContent?.snapshot;
    const appId = snapshot?.bundleIdentifier ?? prepared.appId;
    const displayName = snapshot?.app ?? prepared.displayName;
    setComputerUseResponseMeta(appId);
    const keys = appIdentityKeys(prepared.originalApp, prepared.appId, appId, displayName);
    const previousText = firstMappedValue(this.fullTextByApp, keys);
    for (const key of keys) this.fullTextByApp.set(key, fullText);
    const text = disableDiff || previousText == null
      ? fullText
      : renderLineDiff(previousText, fullText, displayName);

    return {
      app: displayName,
      screenshot,
      text,
    };
  }

  rememberWindowTransform(prepared, result, hasScreenshot) {
    const metadata = result?.structuredContent?.screenshot;
    const snapshot = result?.structuredContent?.snapshot;
    const keys = appIdentityKeys(
      snapshot?.bundleIdentifier,
      prepared.appId,
      prepared.originalApp,
      snapshot?.app,
    );
    // Keep aliases pointing at the latest screenshot, including when capture fails.
    const window = firstMappedValue(this.windowTransforms, keys) ?? {};
    window.transform = hasScreenshot ? screenshotTransform(metadata) : null;
    for (const key of keys) this.windowTransforms.set(key, window);
  }

  mapScreenshotCoordinates(name, prepared) {
    const args = { ...prepared.args };
    if ((name === "click" || name === "scroll") && args.element_index == null && (args.x != null || args.y != null)) {
      const transform = this.requireWindowTransform(prepared);
      args.x = mapCoordinate(
        args.x,
        transform.originX,
        transform.scaleX,
        transform.pixelWidth,
        `${name}.x`,
      );
      args.y = mapCoordinate(
        args.y,
        transform.originY,
        transform.scaleY,
        transform.pixelHeight,
        `${name}.y`,
      );
    } else if (name === "drag") {
      const transform = this.requireWindowTransform(prepared);
      args.from_x = mapCoordinate(args.from_x, transform.originX, transform.scaleX, transform.pixelWidth, "drag.from_x");
      args.from_y = mapCoordinate(args.from_y, transform.originY, transform.scaleY, transform.pixelHeight, "drag.from_y");
      args.to_x = mapCoordinate(args.to_x, transform.originX, transform.scaleX, transform.pixelWidth, "drag.to_x");
      args.to_y = mapCoordinate(args.to_y, transform.originY, transform.scaleY, transform.pixelHeight, "drag.to_y");
    }
    return args;
  }

  requireWindowTransform(prepared) {
    const keys = appIdentityKeys(prepared.appId, prepared.originalApp);
    const transform = firstMappedValue(this.windowTransforms, keys)?.transform;
    if (transform == null) {
      throw new Error(
        `Call get_app_state for ${prepared.displayName} before using screenshot coordinates`,
      );
    }
    return transform;
  }

  close() {
    this.client.close();
  }
}

function firstTextContent(result) {
  const item = result?.content?.find((entry) => entry?.type === "text");
  return typeof item?.text === "string" ? item.text : "";
}

function requireString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function prepareAppCall(rawArgs, label) {
  const originalApp = requireString(rawArgs?.app, label).trim();
  const args = { ...rawArgs };

  if (originalApp.includes("/")) {
    if (!path.isAbsolute(originalApp) || path.extname(originalApp).toLowerCase() !== ".app") {
      throw new TypeError(`${label} must name an app, bundle identifier, or absolute .app path`);
    }
    const bundle = await inspectAppBundle(originalApp);
    return {
      args: { ...args, app: bundle.bundleIdentifier },
      appId: bundle.bundleIdentifier,
      displayName: bundle.displayName,
      launchPath: bundle.path,
      originalApp,
    };
  }

  const displayName = originalApp.toLowerCase().endsWith(".app")
    ? originalApp.slice(0, -4)
    : originalApp;
  return {
    args: { ...args, app: originalApp },
    appId: originalApp,
    displayName,
    launchPath: null,
    originalApp,
  };
}

async function inspectAppBundle(appPath) {
  let resolvedPath;
  try {
    resolvedPath = await realpath(appPath);
    const appStat = await stat(resolvedPath);
    if (!appStat.isDirectory() || path.extname(resolvedPath).toLowerCase() !== ".app") {
      throw new Error("not an app bundle directory");
    }
  } catch (error) {
    throw new TypeError(`Invalid app bundle path: ${appPath}`, { cause: error });
  }

  const infoPlist = path.join(resolvedPath, "Contents", "Info.plist");
  try {
    const infoStat = await stat(infoPlist);
    if (!infoStat.isFile()) throw new Error("Info.plist is not a file");
  } catch (error) {
    throw new TypeError(`App bundle has no readable Info.plist: ${appPath}`, { cause: error });
  }

  const bundleIdentifier = (
    await runCommandCapture(
      "/usr/libexec/PlistBuddy",
      ["-c", "Print :CFBundleIdentifier", infoPlist],
    )
  ).trim();
  if (!BUNDLE_IDENTIFIER_PATTERN.test(bundleIdentifier)) {
    throw new TypeError(`App bundle has an invalid CFBundleIdentifier: ${appPath}`);
  }

  return {
    bundleIdentifier,
    displayName: path.basename(resolvedPath, path.extname(resolvedPath)),
    path: resolvedPath,
  };
}

async function launchApplication(prepared, fallbackIdentifier) {
  const identifier = prepared.launchPath ?? fallbackIdentifier ?? prepared.appId;
  const attempts = prepared.launchPath != null
    ? [[prepared.launchPath]]
    : launchArgumentsForIdentifier(identifier);
  let lastError;
  for (const args of attempts) {
    try {
      await runCommand("/usr/bin/open", args);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Could not launch app ${identifier}`, { cause: lastError });
}

function launchArgumentsForIdentifier(identifier) {
  const value = requireString(identifier, "app identifier").trim();
  if (value.includes("/")) {
    throw new TypeError("Refusing to open a URL or document as a Computer Use app");
  }
  const appName = value.toLowerCase().endsWith(".app") ? value.slice(0, -4) : value;
  return BUNDLE_IDENTIFIER_PATTERN.test(value)
    ? [["-gb", value], ["-ga", appName]]
    : [["-ga", appName]];
}

async function runCommand(command, args) {
  await runCommandCapture(command, args);
}

function runCommandCapture(command, args, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error == null) resolve(value);
      else reject(error);
    };
    const append = (current, chunk) => {
      const next = current + chunk.toString("utf8");
      if (next.length > 65_536) {
        child.kill();
        finish(new Error(`${command} produced too much output`));
        return current;
      }
      return next;
    };
    child.stdout.on("data", (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = append(stderr, chunk);
    });
    child.on("error", (error) => finish(error));
    child.on("exit", (code, signal) => {
      if (code === 0) {
        finish(null, stdout);
      } else {
        finish(
          new Error(
            `${command} failed (code=${String(code)}, signal=${String(signal)}): ${stderr.trim()}`,
          ),
        );
      }
    });
    const timeout = setTimeout(() => {
      child.kill();
      finish(new Error(`${command} timed out`));
    }, timeoutMs);
  });
}

function normalizeMutationAliases(name, rawArgs) {
  const args = { ...rawArgs };
  if (name === "scroll" && typeof args.direction === "string") {
    const directions = { u: "up", d: "down", l: "left", r: "right" };
    const normalized = args.direction.trim().toLowerCase();
    args.direction = directions[normalized] ?? normalized;
  }
  if (name === "click" && args.mouse_button != null) {
    const buttons = {
      0: "left",
      1: "right",
      2: "middle",
      l: "left",
      left: "left",
      r: "right",
      right: "right",
      m: "middle",
      middle: "middle",
    };
    const key = typeof args.mouse_button === "string"
      ? args.mouse_button.trim().toLowerCase()
      : String(args.mouse_button);
    if (buttons[key] == null) {
      throw new TypeError("mouse_button must be left, right, middle, l, r, m, 0, 1, or 2");
    }
    args.mouse_button = buttons[key];
  }
  return args;
}

function selectAppMatch(apps, prepared) {
  const scored = apps
    .map((app) => ({ app, score: appMatchScore(app, prepared) }))
    .filter(({ score }) => score > 0);
  if (scored.length === 0) return null;
  const highestScore = Math.max(...scored.map(({ score }) => score));
  const matches = scored.filter(({ score }) => score === highestScore);
  if (matches.length !== 1) {
    throw new Error(`Launched app identity is ambiguous for: ${prepared.displayName}`);
  }
  return matches[0].app;
}

function appMatchScore(app, prepared) {
  const requested = prepared.appId.toLowerCase();
  const original = prepared.originalApp.toLowerCase().replace(/\.app$/, "");
  const bundleIdentifier = String(app?.bundleIdentifier ?? "").toLowerCase();
  const localizedName = String(app?.localizedName ?? "").toLowerCase();
  const bundleLeaf = bundleIdentifier.split(".").at(-1) ?? "";
  if (bundleIdentifier === requested || bundleIdentifier === original) return 3;
  if (localizedName === requested || localizedName === original) return 2;
  if (bundleLeaf === requested || bundleLeaf === original) return 1;
  return 0;
}

function screenshotTransform(metadata) {
  const rect = metadata?.contentRect;
  const values = [rect?.x, rect?.y, rect?.width, rect?.height, metadata?.pixelWidth, metadata?.pixelHeight];
  if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  if (rect.width <= 0 || rect.height <= 0 || metadata.pixelWidth <= 0 || metadata.pixelHeight <= 0) {
    return null;
  }
  return {
    originX: rect.x,
    originY: rect.y,
    pixelWidth: metadata.pixelWidth,
    pixelHeight: metadata.pixelHeight,
    scaleX: rect.width / metadata.pixelWidth,
    scaleY: rect.height / metadata.pixelHeight,
  };
}

function mapCoordinate(value, origin, scale, maximum, label) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number`);
  }
  if (value < 0 || value >= maximum) {
    throw new RangeError(`${label} must be within the latest screenshot bounds 0..<${maximum}`);
  }
  return origin + value * scale;
}

function appIdentityKeys(...values) {
  return [...new Set(values
    .filter((value) => typeof value === "string" && value.trim() !== "")
    .map((value) => value.trim().toLowerCase()))];
}

function firstMappedValue(map, keys) {
  for (const key of keys) {
    if (map.has(key)) return map.get(key);
  }
  return undefined;
}

function setComputerUseResponseMeta(appId) {
  const setResponseMeta = globalThis.nodeRepl?.setResponseMeta;
  if (typeof setResponseMeta !== "function") return;
  setResponseMeta({
    "codex/toolSurface": {
      app: appId == null ? null : { appId, kind: "appId" },
      kind: "computerUse",
    },
  });
}

async function pruneScreenshots(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  const files = await Promise.all(entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".png"))
    .map(async (entry) => {
      const filePath = path.join(directory, entry.name);
      try {
        return { filePath, mtimeMs: (await stat(filePath)).mtimeMs };
      } catch {
        return null;
      }
    }));
  const stale = files
    .filter((entry) => entry != null)
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
    .slice(MAX_SCREENSHOT_FILES);
  await Promise.all(stale.map(({ filePath }) => unlink(filePath).catch(() => {})));
}

async function pruneScreenshotRoot(root, currentDirectory) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  const directories = (await Promise.all(entries
    .filter((entry) => entry.isDirectory())
    .map(async (entry) => {
      const directoryPath = path.join(root, entry.name);
      try {
        return { directoryPath, mtimeMs: (await stat(directoryPath)).mtimeMs };
      } catch {
        return null;
      }
    })))
    .filter((entry) => entry != null)
    .sort((left, right) => right.mtimeMs - left.mtimeMs);

  const now = Date.now();
  const stale = directories.filter((entry, index) =>
    entry.directoryPath !== currentDirectory
      && (index >= MAX_SCREENSHOT_DIRECTORIES || now - entry.mtimeMs > MAX_SCREENSHOT_AGE_MS));
  await Promise.all(stale.map(({ directoryPath }) =>
    rm(directoryPath, { recursive: true, force: true }).catch(() => {})));
}

function renderLineDiff(previousText, currentText, appName) {
  if (previousText === currentText) {
    return `<app_state_diff app="${escapeDiffAttribute(appName)}">\n(no changes)\n</app_state_diff>`;
  }
  const previous = previousText.split("\n");
  const current = currentText.split("\n");
  let prefix = 0;
  while (prefix < previous.length && prefix < current.length && previous[prefix] === current[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < previous.length - prefix
    && suffix < current.length - prefix
    && previous[previous.length - 1 - suffix] === current[current.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const previousEnd = previous.length - suffix;
  const currentEnd = current.length - suffix;
  const oldMiddle = previous.slice(prefix, previousEnd);
  const newMiddle = current.slice(prefix, currentEnd);
  const entries = [];
  let omitted = 0;
  const addEntry = (lines) => {
    if (entries.length < MAX_DIFF_ENTRIES) entries.push(...lines);
    else omitted += 1;
  };

  if (oldMiddle.length === newMiddle.length) {
    for (let index = 0; index < oldMiddle.length; index += 1) {
      if (oldMiddle[index] === newMiddle[index]) continue;
      addEntry([
        `changed line ${prefix + index + 1}:`,
        `- ${clipDiffLine(oldMiddle[index])}`,
        `+ ${clipDiffLine(newMiddle[index])}`,
      ]);
    }
  } else {
    for (let index = 0; index < oldMiddle.length; index += 1) {
      addEntry([`removed line ${prefix + index + 1}: - ${clipDiffLine(oldMiddle[index])}`]);
    }
    for (let index = 0; index < newMiddle.length; index += 1) {
      addEntry([`added line ${prefix + index + 1}: + ${clipDiffLine(newMiddle[index])}`]);
    }
  }
  if (omitted > 0) entries.push(`... ${omitted} additional changes omitted`);
  return [
    `<app_state_diff app="${escapeDiffAttribute(appName)}">`,
    ...entries,
    "</app_state_diff>",
  ].join("\n");
}

function clipDiffLine(line) {
  return line.length <= MAX_DIFF_LINE_LENGTH
    ? line
    : `${line.slice(0, MAX_DIFF_LINE_LENGTH - 3)}...`;
}

function escapeDiffAttribute(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;");
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

const runtimeByClient = new WeakMap();

export function createVenturaSkyClient({ backendPath, timeoutMs = DEFAULT_TIMEOUT_MS, backendEnv, backendConnection }) {
  const runtime = new VenturaSkyRuntime(backendPath, { timeoutMs, backendEnv, backendConnection });
  const client = Object.freeze({
    target: "mac",
    list_apps: () => runtime.listApps(),
    get_app_state: (args) => runtime.getAppState(args),
    click: (args) => runtime.runMutation("click", args),
    drag: (args) => runtime.runMutation("drag", args),
    perform_secondary_action: (args) => runtime.runMutation("perform_secondary_action", args),
    press_key: (args) => runtime.runMutation("press_key", args),
    scroll: (args) => runtime.runMutation("scroll", args),
    select_text: (args) => runtime.runMutation("select_text", args),
    set_value: (args) => runtime.runMutation("set_value", args),
    type_text: (args) => runtime.runMutation("type_text", args),
  });
  runtimeByClient.set(client, runtime);
  return client;
}

export function closeVenturaSkyClient(client) {
  const runtime = runtimeByClient.get(client);
  if (runtime == null) return false;
  runtime.close();
  runtimeByClient.delete(client);
  return true;
}

export const selectAppMatchForTesting = selectAppMatch;
