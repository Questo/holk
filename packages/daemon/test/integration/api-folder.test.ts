import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Daemon, startDaemon } from "../../src/daemon.js";

const hasGit = spawnSync("git", ["--version"]).status === 0;
const dir = realpathSync(mkdtempSync(join(tmpdir(), "holk-api-folder-")));
const configPath = join(dir, "config.json");
const config = JSON.stringify({ port: 0, logLevel: "debug" });
const logs: string[] = [];
let daemon: Daemon;

beforeAll(async () => {
  // Port 0 is not a valid config value, so take a high random one.
  const port = 30000 + Math.floor(Math.random() * 20000);
  writeFileSync(configPath, config.replace('"port":0', `"port":${port}`));
  daemon = await startDaemon({
    configPath,
    dbPath: join(dir, "holk.db"),
    version: "1",
    logsDir: mkdtempSync(join(dir, "logs-")),
    logWrite: (l) => logs.push(l),
  });
});
afterAll(async () => {
  await daemon?.close();
  rmSync(dir, { recursive: true, force: true });
});

function makeRepo(origin: string) {
  const repo = mkdtempSync(join(dir, "r-"));
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "config", "remote.origin.url", origin]);
  return repo;
}

async function folder(path: string) {
  const res = await fetch(`http://127.0.0.1:${daemon.port}/api/folder`, {
    method: "POST",
    body: JSON.stringify({ path }),
  });
  return { status: res.status, text: await res.text() };
}

describe.skipIf(!hasGit)("POST /api/folder on a running daemon", () => {
  it("leaves config.json unchanged and logs no URL", async () => {
    const before = readFileSync(configPath, "utf8");
    const res = await folder(
      makeRepo("https://bob:s3cret@dev.azure.com/acme/p/_git/r"),
    );
    expect(JSON.parse(res.text).remote).toEqual({
      host: "dev.azure.com",
      organization: "acme",
      repo: "p/r",
    });
    expect(res.text + logs.join()).not.toMatch(/s3cret|bob|_git/);
    expect(readFileSync(configPath, "utf8")).toBe(before);
  });

  it("answers 200 for a path with a NUL byte", async () => {
    const res = await folder(`${dir}/a\0b`);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toMatchObject({
      exists: false,
      remote: null,
    });
  });

  it.skipIf(process.platform === "win32")(
    "ends a git that hangs",
    async () => {
      const bin = mkdtempSync(join(dir, "bin-"));
      writeFileSync(join(bin, "git"), "#!/bin/sh\nexec sleep 60\n");
      chmodSync(join(bin, "git"), 0o755);
      vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
      try {
        const res = await folder(dir);
        expect(res.status).toBe(200);
        expect(JSON.parse(res.text).remote).toBeNull();
      } finally {
        vi.unstubAllEnvs();
      }
    },
    20_000,
  );

  // A token or user with an unencoded "/", "#", "?" or "@" ends up in the host position.
  it.each([
    "https://s3cret/x@dev.azure.com/acme/p/_git/r",
    "https://s3cret#x@github.com/o/r",
    "https://s3cret:12/34@dev.azure.com/acme/p/_git/r",
    "s3cret:x-oauth-basic@github.com/o/r",
    "s3cret:pa@ss@github.com:o/r",
  ])("does not return part of the credentials of %s", async (url) => {
    const res = await folder(makeRepo(url));
    expect(res.status).toBe(200);
    expect(res.text + logs.join()).not.toContain("s3cret");
  });
});
