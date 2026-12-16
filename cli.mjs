#!/usr/bin/env node
// Launcher: `persist-tracker [path] [--open|--no-open] [--watch=<sec>]`
// Resolves the local tsx installation and hands off to server/index.ts.
import { spawn } from "node:child_process";
import { join } from "node:path";

const root = import.meta.dirname;
const tsxCli = join(root, "node_modules", "tsx", "dist", "cli.mjs");
const serverEntry = join(root, "server", "index.ts");

const userArgs = process.argv.slice(2);
const hasOpenFlag = userArgs.some((a) => a === "--open" || a === "--no-open");
const child = spawn(process.execPath, [tsxCli, serverEntry, ...userArgs, ...(hasOpenFlag ? [] : ["--open"])], { cwd: root, stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 1));
