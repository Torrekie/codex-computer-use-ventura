import assert from "node:assert/strict";
import { access, chmod, mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  closeVenturaSkyClient,
  createVenturaSkyClient,
  selectAppMatchForTesting,
} from "../src/ventura-sky-adapter.mjs";

const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "ventura-adapter-test-"));
const backendPath = fileURLToPath(new URL("./mock-ventura-computer-use-backend.mjs", import.meta.url));
const logPath = path.join(temporaryDirectory, "calls.jsonl");
const mockAppPath = path.join(temporaryDirectory, "Mock.app");
const screenshotRoot = path.join(os.tmpdir(), "codex-computer-use-ventura");
const staleScreenshotDirectory = path.join(screenshotRoot, `stale-test-${process.pid}`);

try {
  await chmod(backendPath, 0o755);
  await mkdir(path.join(mockAppPath, "Contents"), { recursive: true });
  await writeFile(path.join(mockAppPath, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.example.Mock</string></dict></plist>\n`);
  await mkdir(staleScreenshotDirectory, { recursive: true });
  await writeFile(path.join(staleScreenshotDirectory, "private.png"), "stale");
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1_000);
  await utimes(staleScreenshotDirectory, twoDaysAgo, twoDaysAgo);
  process.env.MOCK_ADAPTER_LOG = logPath;

  const elicitations = [];
  const responseMetadata = [];
  globalThis.nodeRepl = {
    createElicitation: async (request) => {
      elicitations.push(request);
      return { action: "accept", _meta: { persist: "session" } };
    },
    setResponseMeta: (metadata) => responseMetadata.push(metadata),
    withSuspendedTimeout: async (operation) => operation(),
  };

  const preparedName = { appId: "Mock", originalApp: "Mock", displayName: "Mock" };
  assert.equal(
    selectAppMatchForTesting([
      { localizedName: "Other", bundleIdentifier: "org.example.Mock" },
      { localizedName: "Mock", bundleIdentifier: "com.example.Real" },
    ], preparedName).bundleIdentifier,
    "com.example.Real",
  );
  assert.throws(
    () => selectAppMatchForTesting([
      { localizedName: "First", bundleIdentifier: "org.first.Mock" },
      { localizedName: "Second", bundleIdentifier: "org.second.Mock" },
    ], preparedName),
    /identity is ambiguous/,
  );

  const sky = createVenturaSkyClient({ backendPath, timeoutMs: 1_000 });
  assert.equal(sky.target, "mac");
  assert.equal((await sky.list_apps()).length, 2);

  const first = await sky.get_app_state({ app: mockAppPath });
  assert.match(first.text, /<app_state>/);
  assert.ok(first.screenshot?.url.startsWith("file://"));
  await assert.rejects(access(staleScreenshotDirectory));

  const unchanged = await sky.get_app_state({ app: mockAppPath });
  assert.match(unchanged.text, /\(no changes\)/);
  const forcedFull = await sky.get_app_state({ app: mockAppPath, disableDiff: true });
  assert.match(forcedFull.text, /<app_state>/);
  assert.doesNotMatch(forcedFull.text, /app_state_diff/);

  await sky.click({ app: mockAppPath, x: 20, y: 10, mouse_button: "r" });
  await assert.rejects(
    sky.click({ app: mockAppPath, x: 200, y: 10 }),
    /screenshot bounds/,
  );
  await sky.drag({ app: mockAppPath, from_x: 0, from_y: 0, to_x: 199, to_y: 99 });
  await sky.scroll({ app: mockAppPath, element_index: 1, direction: "d", pages: 1 });
  await sky.scroll({ app: mockAppPath, x: 24, y: 18, direction: "d" });
  assert.equal((await sky.get_app_state({ app: "Mock" })).screenshot, null);
  await assert.rejects(
    sky.scroll({ app: mockAppPath, x: 24, y: 18, direction: "d" }),
    /Call get_app_state/,
  );
  await sky.get_app_state({ app: "com.example.NoShot" });
  closeVenturaSkyClient(sky);

  const calls = (await readFile(logPath, "utf8")).trim().split("\n").map(JSON.parse);
  const getState = calls.find((call) => call.name === "get_app_state");
  assert.equal(getState.args.app, "com.example.Mock");
  assert.equal(getState._meta, undefined);
  const click = calls.find((call) => call.name === "click");
  assert.deepEqual(
    { x: click.args.x, y: click.args.y, button: click.args.mouse_button },
    { x: 20, y: 25, button: "right" },
  );
  assert.deepEqual(click._meta, { "io.github.torrekie/postActionState": false });
  const drag = calls.find((call) => call.name === "drag");
  assert.deepEqual(
    [drag.args.from_x, drag.args.from_y, drag.args.to_x, drag.args.to_y],
    [10, 20, 109.5, 69.5],
  );
  assert.equal(calls.find((call) => call.name === "scroll").args.direction, "down");
  const coordinateScroll = calls.find((call) => call.name === "scroll" && call.args.x != null);
  assert.deepEqual([coordinateScroll.args.x, coordinateScroll.args.y], [22, 29]);
  assert.ok(calls.some((call) => call.name === "doctor"));
  assert.ok(elicitations.length >= 1);
  assert.ok(responseMetadata.some((metadata) => metadata["codex/toolSurface"]?.kind === "computerUse"));

  const hangMarker = path.join(temporaryDirectory, "hung-once");
  process.env.MOCK_HANG_ONCE_FILE = hangMarker;
  const restartable = createVenturaSkyClient({ backendPath, timeoutMs: 1_000 });
  await assert.rejects(restartable.list_apps(), /timed out/);
  assert.equal((await restartable.list_apps()).length, 2);
  closeVenturaSkyClient(restartable);

  const processDescriptor = Object.getOwnPropertyDescriptor(globalThis, "process");
  assert.ok(processDescriptor);
  try {
    assert.equal(Reflect.deleteProperty(globalThis, "process"), true);
    const processless = createVenturaSkyClient({ backendPath, timeoutMs: 1_000 });
    assert.equal(processless.target, "mac");
    assert.equal((await processless.list_apps()).length, 2);
    const processlessState = await processless.get_app_state({
      app: mockAppPath,
      disableDiff: true,
    });
    assert.match(processlessState.text, /<app_state>/);
    assert.ok(processlessState.screenshot?.url.startsWith("file://"));
    closeVenturaSkyClient(processless);
  } finally {
    Object.defineProperty(globalThis, "process", processDescriptor);
  }

  console.log("ventura-sky-adapter tests passed");
} finally {
  delete process.env.MOCK_ADAPTER_LOG;
  delete process.env.MOCK_HANG_ONCE_FILE;
  delete globalThis.nodeRepl;
  await rm(staleScreenshotDirectory, { recursive: true, force: true });
  await rm(temporaryDirectory, { recursive: true, force: true });
}
