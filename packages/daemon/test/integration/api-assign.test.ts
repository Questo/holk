import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startDaemon } from "../../src/daemon.js";
import { openStore } from "../../src/store.js";

const hasGit = spawnSync("git", ["--version"]).status === 0;

// The daemon runs git with the user's config, so move it away.
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), "holk-assign-home-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", home);
});

const running: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  while (running.length) await running.pop()?.close();
  vi.unstubAllEnvs();
});

async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return p;
}

/** A started daemon with a real store that holds one old session per path. */
async function start(paths: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "holk-assign-"));
  const configPath = join(dir, "config.json");
  const port = await freePort();
  writeFileSync(
    configPath,
    JSON.stringify({
      port,
      clients: [{ id: "c1", name: "C1" }],
      projects: [
        { id: "p1", clientId: "c1", name: "P1" },
        { id: "p2", clientId: "c1", name: "P2" },
      ],
    }),
  );
  const dbPath = join(dir, "holk.db");
  const seed = openStore(dbPath);
  paths.forEach((path, i) => {
    seed.append({
      kind: "session.message",
      time: Date.now() - 1000,
      itemId: `s${i}`,
      path,
      repo: null,
      branch: null,
      dedupKey: `k${i}`,
      payload: {
        model: "m",
        input: 1,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
      },
    });
  });
  seed.close();
  const logs: string[] = [];
  running.push(
    await startDaemon({
      configPath,
      dbPath,
      version: "1",
      logsDir: mkdtempSync(join(tmpdir(), "holk-assign-logs-")),
      logWrite: (l) => logs.push(l),
    }),
  );
  const base = `http://127.0.0.1:${port}`;
  const assign = (path: string, projectId = "p1") =>
    fetch(`${base}/api/assign`, {
      method: "POST",
      body: JSON.stringify({ path, projectId }),
    });
  const projects = async () => {
    const usage = (await (await fetch(`${base}/api/usage`)).json()) as {
      rows: { projectId: string | null }[];
    };
    return usage.rows.map((r) => r.projectId).sort();
  };
  const errors = () => logs.filter((l) => l.startsWith("error "));
  return { port, configPath, assign, projects, errors };
}

it("a failed write leaves the file and the config in memory unchanged", async () => {
  const d = await start(["/w/a"]);
  const before = readFileSync(d.configPath, "utf8");
  // A folder at the temp file name stops the write, also for root.
  const blocker = `${realpathSync(d.configPath)}.${process.pid}.tmp`;
  mkdirSync(blocker);
  const res = await d.assign("/w/a");
  expect(res.status).toBe(500);
  expect(await d.projects()).toEqual([null]);
  expect(d.errors()).toHaveLength(1);
  expect(readFileSync(d.configPath, "utf8")).toBe(before);
  rmdirSync(blocker);
  // Control: the same request works when the write works.
  expect((await d.assign("/w/a")).status).toBe(200);
  expect(await d.projects()).toEqual(["p1"]);
});

it("overlapping assigns both apply to the next read", async () => {
  const d = await start(["/w/a", "/w/b"]);
  expect(await d.projects()).toEqual([null]);
  const both = await Promise.all([
    d.assign("/w/a", "p1"),
    d.assign("/w/b", "p2"),
  ]);
  expect(both.map((r) => r.status)).toEqual([200, 200]);
  expect(await d.projects()).toEqual(["p1", "p2"]);
});

it("a wrong Host or Origin gets 403 and changes nothing; a right one assigns", async () => {
  const d = await start(["/w/a"]);
  const before = readFileSync(d.configPath, "utf8");
  const post = (headers: Record<string, string>) =>
    new Promise<number | undefined>((resolve, reject) => {
      request(
        {
          host: "127.0.0.1",
          port: d.port,
          path: "/api/assign",
          method: "POST",
          headers,
          agent: false,
        },
        (res) => resolve(res.resume().statusCode),
      )
        .on("error", reject)
        .end(JSON.stringify({ path: "/w/a", projectId: "p1" }));
    });
  for (const headers of [
    { host: "evil.com" },
    { host: "127.0.0.1:1" },
    { origin: "http://evil.com" },
    { origin: "null" },
  ] as Record<string, string>[]) {
    expect(await post(headers)).toBe(403);
  }
  expect(readFileSync(d.configPath, "utf8")).toBe(before);
  expect(await d.projects()).toEqual([null]);
  expect(await post({ origin: `http://localhost:${d.port}` })).toBe(200);
  expect(await d.projects()).toEqual(["p1"]);
});

it.skipIf(!hasGit)(
  "stores and returns the main repository root of a git subfolder",
  async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "holk-assign-repo-")));
    execFileSync("git", ["init", "-q", repo], {
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
        ),
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
    const sub = join(repo, "sub");
    mkdirSync(sub);
    const d = await start([sub]);
    const res = await d.assign(`${sub}/`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ path: repo, projectId: "p1" });
    expect(
      JSON.parse(readFileSync(d.configPath, "utf8")).projects[0].paths,
    ).toEqual([{ path: repo }]);
    expect(await d.projects()).toEqual(["p1"]);
  },
);

it.each(["/w//a", "/w/b/../a", "/w/./a", "/w//a/"])(
  "the path %s moves a /w/a session, and gives 409 when /w/a is a rule",
  async (path) => {
    const fresh = await start(["/w/a"]);
    const res = await fresh.assign(path);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ path: "/w/a", projectId: "p1" });
    expect(await fresh.projects()).toEqual(["p1"]);
    await running.pop()?.close();

    const taken = await start(["/w/a"]);
    expect((await taken.assign("/w/a")).status).toBe(200);
    const before = readFileSync(taken.configPath, "utf8");
    expect((await taken.assign(path, "p2")).status).toBe(409);
    expect(readFileSync(taken.configPath, "utf8")).toBe(before);
    expect(await taken.projects()).toEqual(["p1"]);
  },
);
