import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startDaemon } from "../../src/daemon.js";
import { openStore } from "../../src/store.js";

const hasGit = spawnSync("git", ["--version"]).status === 0;

const running: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  while (running.length) await running.pop()?.close();
});

async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return p;
}

type Ev = { id: string; path: string; ago: number; hook?: boolean };
type Row = { projectId: string | null; input: number; activeMs: number };

async function start(events: Ev[], extra: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), "holk-ignore-"));
  const configPath = join(dir, "config.json");
  const port = await freePort();
  writeFileSync(
    configPath,
    JSON.stringify({
      port,
      clients: [{ id: "c1", name: "C1" }],
      projects: [{ id: "p1", clientId: "c1", name: "P1" }],
      ...extra,
    }),
  );
  const dbPath = join(dir, "holk.db");
  const seed = openStore(dbPath);
  const now = Date.now();
  events.forEach((e, i) => {
    const base = {
      time: now - e.ago,
      itemId: e.id,
      path: e.path,
      repo: null,
      branch: null,
      dedupKey: `k${i}`,
    };
    seed.append(
      e.hook
        ? { ...base, kind: "session.prompt", payload: {} }
        : {
            ...base,
            kind: "session.message",
            payload: {
              model: "m",
              input: 1,
              output: 0,
              cacheWrite: 0,
              cacheRead: 0,
            },
          },
    );
  });
  seed.close();
  running.push(
    await startDaemon({
      configPath,
      dbPath,
      version: "1",
      logsDir: mkdtempSync(join(tmpdir(), "holk-ignore-logs-")),
      logWrite: () => {},
    }),
  );
  const url = `http://127.0.0.1:${port}`;
  const post = (route: string, body: unknown) =>
    fetch(`${url}${route}`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const ignore = async (path: unknown, ignored: unknown = true) =>
    (await post("/api/ignore", { path, ignored })).status;
  const get = async <T>(route: string) =>
    (await (await fetch(`${url}${route}`)).json()) as T;
  const usage = async () =>
    (await get<{ rows: Row[] }>("/api/usage")).rows.map((r) => ({
      projectId: r.projectId,
      input: r.input,
      activeMs: r.activeMs,
    }));
  const sessions = async () =>
    (
      await get<{
        sessions: { id: string; input: number; path: string }[];
      }>("/api/sessions")
    ).sessions;
  const ignoredPaths = async () =>
    (await get<{ ignoredPaths: string[] }>("/api/config")).ignoredPaths;
  const file = () => readFileSync(configPath, "utf8");
  return {
    port,
    url,
    configPath,
    post,
    ignore,
    usage,
    sessions,
    ignoredPaths,
    file,
  };
}

const MIN = 60_000;

it("ignore and unignore apply to usage and sessions without a restart", async () => {
  const d = await start([
    { id: "all", path: "/w/hide/sub", ago: 10 * MIN },
    { id: "all", path: "/w/hide/sub", ago: 9 * MIN },
    { id: "all", path: "/w/hide", ago: 8 * MIN, hook: true },
    { id: "both", path: "/w/keep", ago: 7 * MIN },
    { id: "both", path: "/w/keep", ago: 6 * MIN },
    { id: "both", path: "/w/hide", ago: 1 * MIN },
    { id: "hookonly", path: "/w/hide", ago: MIN, hook: true },
    { id: "sibling", path: "/w/hidden", ago: MIN },
  ]);
  const before = await d.usage();
  expect(before).toEqual([{ projectId: null, input: 6, activeMs: 7 * MIN }]);
  expect(await d.ignoredPaths()).toEqual([]);

  expect(await d.ignore("/w/hide/")).toBe(204);
  expect(await d.ignoredPaths()).toEqual(["/w/hide"]);
  // The interval takes its first event (SPEC 7), so keep -> hide still counts.
  expect(await d.usage()).toEqual([
    { projectId: null, input: 3, activeMs: 6 * MIN },
  ]);
  const rows = await d.sessions();
  expect(rows.map((s) => [s.id, s.input, s.path]).sort()).toEqual([
    ["both", 2, "/w/keep"],
    ["sibling", 1, "/w/hidden"],
  ]);

  const stored = d.file();
  expect(await d.ignore("/w/hide")).toBe(204);
  expect(await d.ignore("/w/never", false)).toBe(204);
  expect(d.file()).toBe(stored);

  expect(await d.ignore("/w/hide", false)).toBe(204);
  expect(await d.ignoredPaths()).toEqual([]);
  expect(await d.usage()).toEqual(before);
  expect(await d.sessions()).toHaveLength(4);
});

it("the longest match wins between project and ignored paths", async () => {
  const d = await start(
    [
      { id: "a", path: "/ig/proj", ago: MIN },
      { id: "b", path: "/ig/other", ago: MIN },
      { id: "c", path: "/pr/x", ago: MIN },
      { id: "d", path: "/pr/ig", ago: MIN },
    ],
    {
      projects: [
        {
          id: "p1",
          clientId: "c1",
          name: "P1",
          paths: [{ path: "/ig/proj" }, { path: "/pr" }],
        },
      ],
      ignoredPaths: ["/ig", "/pr/ig", "rel", "~/x"],
    },
  );
  expect(await d.ignoredPaths()).toEqual(["/ig", "/pr/ig"]);
  expect((await d.sessions()).map((s) => s.id).sort()).toEqual(["a", "c"]);
  expect(await d.usage()).toEqual([{ projectId: "p1", input: 2, activeMs: 0 }]);
});

it("an unnormalised project path inside an ignored folder still counts", async () => {
  const d = await start([{ id: "a", path: "/ig/proj", ago: MIN }], {
    projects: [
      {
        id: "p1",
        clientId: "c1",
        name: "P1",
        paths: [{ path: "/ig//x/../proj/" }],
      },
    ],
    ignoredPaths: ["/ig"],
  });
  expect((await d.sessions()).map((s) => s.id)).toEqual(["a"]);
  expect(await d.usage()).toEqual([{ projectId: "p1", input: 1, activeMs: 0 }]);
  expect(await d.ignore("/ig/./proj")).toBe(409);
});

it("a leading ~ is replaced", async () => {
  const home = mkdtempSync(join(tmpdir(), "holk-home-"));
  vi.stubEnv("HOME", home);
  try {
    const d = await start([]);
    expect(await d.ignore("~/private")).toBe(204);
    expect(await d.ignoredPaths()).toEqual([join(home, "private")]);
  } finally {
    vi.unstubAllEnvs();
  }
});

it.skipIf(!hasGit)(
  "stores the folder itself; assign and config check the repo root",
  async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "holk-ig-repo-")));
    execFileSync("git", ["init", "-q", repo]);
    const sub = join(repo, "sub");
    mkdirSync(sub);
    const d = await start([]);
    expect(await d.ignore(sub)).toBe(204);
    expect(await d.ignoredPaths()).toEqual([sub]);
    expect(await d.ignore(sub, false)).toBe(204);
    expect(await d.ignore(repo)).toBe(204);
    const stored = d.file();
    const assign = await d.post("/api/assign", {
      path: sub,
      projectId: "p1",
    });
    expect(assign.status).toBe(409);
    const save = await d.post("/api/config", {
      project: {
        id: "p1",
        clientId: "c1",
        name: "P1",
        paths: [{ path: sub }],
      },
    });
    expect(save.status).toBe(409);
    expect(d.file()).toBe(stored);
  },
);

it("assign and config save nothing for an ignored path", async () => {
  const d = await start([], { ignoredPaths: ["/w/hide"] });
  const stored = d.file();
  for (const path of ["/w/hide", "/w/hide/"]) {
    const assign = await d.post("/api/assign", { path, projectId: "p1" });
    expect(assign.status).toBe(409);
    const save = await d.post("/api/config", {
      project: { id: "p2", clientId: "c1", name: "P2", paths: [{ path }] },
    });
    expect(save.status).toBe(409);
  }
  expect(d.file()).toBe(stored);
});

it("409 for a project rule and for an invalid file, which stays unchanged", async () => {
  const d = await start([], {
    projects: [
      { id: "p1", clientId: "c1", name: "P1", paths: [{ path: "/w/p/" }] },
    ],
  });
  const stored = d.file();
  expect(await d.ignore("/w/p")).toBe(409);
  expect(d.file()).toBe(stored);
  for (const bad of [
    "{nope",
    JSON.stringify({ ignoredPaths: "/x" }),
    JSON.stringify({ ignoredPaths: [1] }),
    JSON.stringify({ ignoredPaths: null }),
    JSON.stringify({
      ...JSON.parse(stored),
      ignoredPaths: ["/w/p"],
    }),
  ]) {
    writeFileSync(d.configPath, bad);
    expect(await d.ignore("/w/z")).toBe(409);
    expect(d.file()).toBe(bad);
  }
});

it("rejects bad requests and changes nothing", async () => {
  const d = await start([]);
  const stored = d.file();
  for (const body of [
    "{nope",
    "null",
    "[]",
    {},
    { path: "rel", ignored: true },
    { path: "", ignored: true },
    { path: 1, ignored: true },
    { path: "/x" },
    { path: "/x", ignored: "true" },
  ]) {
    expect((await d.post("/api/ignore", body)).status).toBe(400);
  }
  expect((await fetch(`${d.url}/api/ignore`)).status).toBe(405);
  const big = await d.post("/api/ignore", "x".repeat(64 * 1024 + 1));
  expect(big.status).toBe(413);
  const raw = (headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: d.port,
          path: "/api/ignore",
          method: "POST",
          headers,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ path: "/x", ignored: true }));
    });
  expect(await raw({ host: "evil.example" })).toBe(403);
  expect(await raw({ origin: "http://evil.example" })).toBe(403);
  expect(d.file()).toBe(stored);
});
