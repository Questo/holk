#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  configDir,
  dataDir,
  deleteToken,
  findUnit,
  getToken,
  installUnit,
  openUrl,
  planUnit,
  removeUnit,
  setToken,
  startNotifier,
  startTray,
  startUnit,
} from "@holk/os";
import { createAzureDevOps } from "@holk/providers";
import { run } from "./cli.js";

// Reads package.json at runtime. Bundling needs another way (later step).
const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

const ac = new AbortController();
process.on("SIGINT", () => ac.abort());
process.on("SIGTERM", () => ac.abort());

async function ask(question: string): Promise<string | undefined> {
  // Without a terminal on stdout, the user cannot see what to confirm.
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await new Promise((resolve) => {
      // Ctrl+C and Ctrl+D close without an answer.
      rl.on("SIGINT", () => rl.close());
      rl.once("close", () => resolve(""));
      rl.question(question, resolve);
    });
  } finally {
    rl.close();
  }
}

process.exitCode = await run(process.argv.slice(2), {
  configDir: configDir(),
  dataDir: dataDir(),
  version,
  // Next to the bundle in dist, in the workspace and in the installed package.
  webDir: fileURLToPath(new URL("web", import.meta.url)),
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  signal: ac.signal,
  startTray,
  openUrl,
  startNotifier,
  keyring: { get: getToken, set: setToken, delete: deleteToken },
  createProvider: createAzureDevOps,
  settingsPath: join(homedir(), ".claude", "settings.json"),
  nodePath: process.execPath,
  distDir: fileURLToPath(new URL(".", import.meta.url)),
  env: process.env,
  ask,
  autostart: { planUnit, installUnit, startUnit, findUnit, removeUnit },
});
