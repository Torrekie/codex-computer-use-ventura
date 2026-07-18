#!/usr/bin/env node
import fs from "node:fs";

let input = Buffer.alloc(0);

process.stdin.on("data", (chunk) => {
  input = Buffer.concat([input, chunk]);
  consume();
});

function consume() {
  while (true) {
    const headerEnd = input.indexOf("\r\n\r\n");
    if (headerEnd < 0) return;
    const header = input.subarray(0, headerEnd).toString("ascii");
    const match = /Content-Length:\s*(\d+)/i.exec(header);
    if (match == null) process.exit(2);
    const length = Number(match[1]);
    const bodyStart = headerEnd + 4;
    if (input.length < bodyStart + length) return;
    const message = JSON.parse(input.subarray(bodyStart, bodyStart + length).toString("utf8"));
    input = input.subarray(bodyStart + length);
    handle(message);
  }
}

function handle(message) {
  if (message.method === "notifications/initialized") return;
  if (message.method === "initialize") {
    respond(message.id, {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "claudex-computer-use", version: "test" },
    });
    return;
  }
  if (message.method !== "tools/call") return;

  const { name, arguments: args = {} } = message.params ?? {};
  if (process.env.MOCK_ADAPTER_LOG) {
    fs.appendFileSync(process.env.MOCK_ADAPTER_LOG, `${JSON.stringify({ name, args })}\n`);
  }
  if (name === "list_apps") {
    if (process.env.MOCK_HANG_ONCE_FILE && !fs.existsSync(process.env.MOCK_HANG_ONCE_FILE)) {
      fs.writeFileSync(process.env.MOCK_HANG_ONCE_FILE, "hung");
      return;
    }
    respond(message.id, toolResult({
      apps: [
        { pid: 42, localizedName: "Mock", bundleIdentifier: "com.example.Mock" },
        { pid: 43, localizedName: "No Shot", bundleIdentifier: "com.example.NoShot" },
      ],
    }));
    return;
  }
  if (name === "doctor") {
    respond(message.id, toolResult({ permissions: { accessibilityTrusted: true, screenRecordingTrusted: false } }));
    return;
  }
  if (name === "get_app_state") {
    const noScreenshot = args.app === "com.example.NoShot";
    const result = {
      content: [
        { type: "text", text: "<app_state>\n[0] AXWindow Mock\n[1] AXButton OK\n</app_state>" },
      ],
      structuredContent: {
        snapshot: { app: noScreenshot ? "No Shot" : "Mock", bundleIdentifier: args.app },
        screenshot: noScreenshot ? null : screenshotMetadata(),
      },
    };
    if (!noScreenshot) {
      result.content.push({
        type: "image",
        mimeType: "image/png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+AvzZVwAAAABJRU5ErkJggg==",
      });
    }
    respond(message.id, result);
    return;
  }
  respond(message.id, toolResult({
    snapshot: { app: "Mock", bundleIdentifier: args.app },
    screenshot: screenshotMetadata(),
  }));
}

function screenshotMetadata() {
  return {
    contentRect: { x: 10, y: 20, width: 100, height: 50 },
    pixelWidth: 200,
    pixelHeight: 100,
  };
}

function toolResult(structuredContent) {
  return { content: [{ type: "text", text: "ok" }], structuredContent };
}

function respond(id, result) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result }));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}
