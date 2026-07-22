#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

if (path.basename(process.argv[1]) !== "patch-wrappers.mjs") {
  process.exit(0);
}

const statePath = process.env.REAPPLY_TEST_STATE;
if (!statePath) throw new Error("REAPPLY_TEST_STATE is required");
const previous = Number.parseInt(await readFile(statePath, "utf8").catch(() => "0"), 10);
const current = previous + 1;
await writeFile(statePath, String(current));
const failUntil = Number.parseInt(process.env.REAPPLY_TEST_FAIL_UNTIL ?? "0", 10);
if (current <= failUntil) process.exit(2);
