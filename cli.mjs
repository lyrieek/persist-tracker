#!/usr/bin/env node
// Launcher: `persist-tracker [path] [--open|--no-open] [--watch=<sec>]`
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = import.meta.dirname;
const bundleEntry = join(root, "dist", "server.mjs");
const userArgs = process.argv.slice(2);
const hasOpenFlag = userArgs.some((a) => a === "--open" || a === "--no-open");
const isImmediateCli = userArgs.some(
  (a) =>
    a === "--help" || a === "-h" || a === "--version" || a === "-v" || a === "--json" || a === "--summary" || a === "--top" || a.startsWith("--top="),
);
const hasProdFlag = userArgs.some((a) => a === "--prod");

if (!hasOpenFlag && !isImmediateCli) userArgs.push("--open");

if (existsSync(bundleEntry)) {
  if (!hasProdFlag) userArgs.push("--prod");
  process.argv = [process.argv[0], bundleEntry, ...userArgs];
  await import(pathToFileURL(bundleEntry).href);
} else {
  // Fallback for local dev before `pnpm build` has run
  const { spawn } = await import("node:child_process");
  const require = createRequire(import.meta.url);
  const tsxCli = require.resolve("tsx/cli");
  const serverEntry = join(root, "server", "index.ts");
  const child = spawn(process.execPath, [tsxCli, serverEntry, ...userArgs], {
    cwd: process.cwd(),
    stdio: "inherit",
  });
  child.on("exit", (code) => process.exit(code ?? 1));
}
