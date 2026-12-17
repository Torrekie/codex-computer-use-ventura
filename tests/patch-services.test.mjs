import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const scratch = await mkdtemp(path.join(os.tmpdir(), "patch-services-test-"));
const home = path.join(scratch, "alternative-home"), installed = path.join(scratch, "default-home/compat");
const manifestPath = path.join(home, "plugins/cache/openai-bundled/unified-computer-use/1/.mcp.json");
const currentManifestPath = path.join(home, "plugins/cache/openai-bundled/unified-computer-use/2/.mcp.json");
const configPath = path.join(home, "config.toml");
const repairer = fileURLToPath(new URL("../scripts/patch-services.mjs", import.meta.url));
try {
  await mkdir(path.dirname(manifestPath), { recursive: true });
  await mkdir(path.dirname(currentManifestPath), { recursive: true });
  await mkdir(installed, { recursive: true });
  await writeFile(path.join(installed, "sky-service.mjs"), "// fixture\n");
  const brokerWrapper = path.join(installed, "computer-use-with-broker.sh");
  await writeFile(brokerWrapper, "#!/bin/bash\n", { mode: 0o700 });
  const env = { CODEX_HOME: home, NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ browser: "official-browser", sky: "@oai/sky/service" }), NODE_REPL_TRUSTED_CODE_PATHS: home, CUA_REPL_NODE_REPL_PATH: "/official/node_repl" };
  const browserOnly = JSON.stringify({ mcpServers: { cua_repl: { command: "official-node", env: {
    ...env, CUA_REPL_ENABLED_SURFACES: "browser",
    NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ browser: "official-browser", sky: path.join(await realpath(installed), "sky-service.mjs") }),
  } } } });
  await writeFile(manifestPath, browserOnly);
  const { CUA_REPL_NODE_REPL_PATH, ...commonEnv } = env;
  const currentServer = {
    command: "/bin/sh",
    args: ["-c", 'exec "$@"', "cua-repl", CUA_REPL_NODE_REPL_PATH],
    env: { ...commonEnv, CUA_REPL_ENABLED_SURFACES: "browser,computer" },
  };
  await writeFile(currentManifestPath, JSON.stringify({ mcpServers: { cua_repl: currentServer } }));
  const unrelated = '[unrelated]\nvalue = "preserve me"\n';
  await writeFile(configPath, `prefix = "preserved"\n[mcp_servers.node_repl.env]\nBROWSER_USE_CODEX_APP_VERSION = "2"\nNODE_REPL_TRUSTED_SERVICES = '${env.NODE_REPL_TRUSTED_SERVICES}'\nNODE_REPL_TRUSTED_CODE_PATHS = ${JSON.stringify(home)}\nCODEX_HOME = ${JSON.stringify(home)}\n\n${unrelated}`);
  function run() {
    const result = spawnSync(process.execPath, [repairer, "apply", "--codex-home", home, "--install-root", installed], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  assert.match(run(), /Repaired/);
  assert.equal(await readFile(manifestPath, "utf8"), browserOnly);
  const current = JSON.parse(await readFile(currentManifestPath, "utf8")).mcpServers.cua_repl;
  const root = await realpath(installed);
  assert.deepEqual(current, {
    ...currentServer,
    env: {
      ...currentServer.env,
      CODEX_COMPUTER_USE_MACOS13_HOME: root,
      NODE_REPL_TRUSTED_CODE_PATHS: home + path.delimiter + root,
      NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ browser: "official-browser", sky: path.join(root, "sky-service.mjs") }),
    },
  });
  const configText = await readFile(configPath, "utf8");
  assert.ok(configText.includes(unrelated));
  assert.ok(configText.includes("[mcp_servers.computer-use]"));
  assert.ok(configText.includes(`command = ${JSON.stringify(path.join(await realpath(installed), path.basename(brokerWrapper)))}`));
  assert.ok(configText.includes('enabled = true'));
  assert.equal(run(), "");
  const restored = spawnSync(process.execPath, [repairer, "restore", "--codex-home", home, "--install-root", installed], { encoding: "utf8" });
  assert.equal(restored.status, 0, restored.stderr);
  assert.ok(!(await readFile(configPath, "utf8")).includes("[mcp_servers.computer-use]"));
  assert.equal(await readFile(manifestPath, "utf8"), browserOnly);
  assert.equal(JSON.parse(JSON.parse(await readFile(currentManifestPath, "utf8")).mcpServers.cua_repl.env.NODE_REPL_TRUSTED_SERVICES).sky, "@oai/sky/service");
  const disabled = [
    "[mcp_servers.node_repl]", "enabled = false", "[mcp_servers.node_repl.env]",
    'BROWSER_USE_CODEX_APP_VERSION = "1"', "NODE_REPL_TRUSTED_SERVICES = '" + env.NODE_REPL_TRUSTED_SERVICES + "'", "",
  ].join("\n");
  await writeFile(configPath, disabled);
  assert.equal(run(), "");
  assert.equal(await readFile(configPath, "utf8"), disabled);
  assert.equal(await readFile(manifestPath, "utf8"), browserOnly);
  console.log("Service environment repair tests passed");
} finally {
  await rm(scratch, { recursive: true, force: true });
}
