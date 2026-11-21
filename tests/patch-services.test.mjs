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
  await mkdir(path.join(scratch, "default-home/plugins/cache"), { recursive: true });
  await mkdir(installed, { recursive: true });
  await writeFile(path.join(installed, "sky-service.mjs"), "// fixture\n");
  const brokerWrapper = path.join(installed, "computer-use-with-broker.sh");
  await writeFile(brokerWrapper, "#!/bin/bash\n", { mode: 0o700 });
  const env = { CODEX_HOME: home, NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ browser: "official-browser", sky: "@oai/sky/service" }), NODE_REPL_TRUSTED_CODE_PATHS: home, CUA_REPL_NODE_REPL_PATH: "/official/node_repl" };
  await writeFile(manifestPath, JSON.stringify({ mcpServers: { cua_repl: { command: "official-node", env } } }));
  const { CUA_REPL_NODE_REPL_PATH, ...commonEnv } = env;
  const currentServer = {
    command: "/bin/sh",
    args: ["-c", 'exec "$@"', "cua-repl", CUA_REPL_NODE_REPL_PATH],
    env: { ...commonEnv, CUA_REPL_ENABLED_SURFACES: "browser,computer" },
  };
  await writeFile(currentManifestPath, JSON.stringify({ mcpServers: { cua_repl: currentServer } }));
  const unrelated = '[unrelated]\nvalue = "preserve me"\n';
  await writeFile(configPath, `prefix = "preserved"\n[mcp_servers.node_repl.env]\nNODE_REPL_TRUSTED_SERVICES = '${env.NODE_REPL_TRUSTED_SERVICES}'\nNODE_REPL_TRUSTED_CODE_PATHS = ${JSON.stringify(home)}\nCODEX_HOME = ${JSON.stringify(home)}\n\n${unrelated}`);
  function run() {
    const result = spawnSync(process.execPath, [repairer, "apply", "--codex-home", home, "--install-root", installed], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  assert.match(run(), /Repaired/);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const repaired = manifest.mcpServers.cua_repl.env;
  assert.deepEqual(JSON.parse(repaired.NODE_REPL_TRUSTED_SERVICES), { browser: "official-browser", sky: path.join(await realpath(installed), "sky-service.mjs") });
  assert.ok(repaired.NODE_REPL_TRUSTED_CODE_PATHS.split(":").includes(await realpath(path.join(scratch, "default-home/plugins/cache"))));
  assert.equal(repaired.CODEX_HOME, home);
  assert.equal(manifest.mcpServers.cua_repl.command, "official-node");
  const current = JSON.parse(await readFile(currentManifestPath, "utf8")).mcpServers.cua_repl;
  assert.deepEqual(current, {
    ...currentServer,
    env: {
      ...currentServer.env,
      CODEX_COMPUTER_USE_MACOS13_HOME: repaired.CODEX_COMPUTER_USE_MACOS13_HOME,
      NODE_REPL_TRUSTED_CODE_PATHS: repaired.NODE_REPL_TRUSTED_CODE_PATHS,
      NODE_REPL_TRUSTED_SERVICES: repaired.NODE_REPL_TRUSTED_SERVICES,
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
  assert.equal(JSON.parse(JSON.parse(await readFile(manifestPath, "utf8")).mcpServers.cua_repl.env.NODE_REPL_TRUSTED_SERVICES).sky, "@oai/sky/service");
  assert.equal(JSON.parse(JSON.parse(await readFile(currentManifestPath, "utf8")).mcpServers.cua_repl.env.NODE_REPL_TRUSTED_SERVICES).sky, "@oai/sky/service");
  console.log("Service environment repair tests passed");
} finally {
  await rm(scratch, { recursive: true, force: true });
}
