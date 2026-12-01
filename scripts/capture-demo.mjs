#!/usr/bin/env node
/* Rebuild the app (if needed) and capture README screenshots + demo.gif. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist", "index.html");

if (!existsSync(dist)) {
  console.log("Building app…");
  const b = spawnSync("npm", ["run", "build"], { cwd: root, stdio: "inherit", shell: true });
  if (b.status !== 0) process.exit(b.status || 1);
}

const r = spawnSync("npx", ["playwright", "test", "e2e/capture-demo.spec.ts"], {
  cwd: root,
  stdio: "inherit",
  shell: true,
  env: { ...process.env, CAPTURE_DEMO: "1" },
});
process.exit(r.status || 0);
