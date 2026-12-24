#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  configDir,
  dataDir,
  deleteToken,
  getToken,
  openUrl,
  setToken,
  startNotifier,
  startTray,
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
});
