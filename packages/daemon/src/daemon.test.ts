import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

const created = vi.hoisted(() => [] as Server[]);
vi.mock("node:http", async (orig) => {
  const mod = await orig<typeof import("node:http")>();
  return {
    ...mod,
    createServer: (...a: Parameters<typeof mod.createServer>) => {
      const s = mod.createServer(...a);
      created.push(s);
      return s;
    },
  };
});

const spy = vi.hoisted(() => ({ closed: 0, closeThrows: false }));
vi.mock("./store.js", async (orig) => {
  const m = await orig<typeof import("./store.js")>();
  return {
    ...m,
    openStore: (...a: Parameters<typeof m.openStore>) => {
      const s = m.openStore(...a);
      const close = s.close.bind(s);
      s.close = () => {
        spy.closed++;
        close();
        if (spy.closeThrows) throw new Error("close failed");
      };
      return s;
    },
  };
});
const scanSpy = vi.hoisted(() => ({
  calls: 0,
  fail: false,
  gate: null as Promise<void> | null,
  finished: 0,
  stopArg: undefined as (() => boolean) | undefined,
}));
vi.mock("./log-reader.js", async (orig) => {
  const m = await orig<typeof import("./log-reader.js")>();
  return {
    ...m,
    scanLogs: async (...a: Parameters<typeof m.scanLogs>) => {
      scanSpy.calls++;
      scanSpy.stopArg = a[4];
      if (scanSpy.fail) throw new Error("scan boom");
      await scanSpy.gate;
      await m.scanLogs(...a);
      scanSpy.finished++;
    },
  };
});
const rootSpy = vi.hoisted(() => ({
  paths: [] as string[],
  gate: null as Promise<void> | null,
  finished: 0,
}));
vi.mock("./projects.js", async (orig) => {
  const m = await orig<typeof import("./projects.js")>();
  return {
    ...m,
    createRootSaver: () => async (path: string) => {
      rootSpy.paths.push(path);
      await rootSpy.gate;
      rootSpy.finished++;
    },
  };
});
const assignSpy = vi.hoisted(() => ({
  calls: 0,
  gate: null as Promise<void> | null,
}));
vi.mock("./assign.js", async (orig) => {
  const m = await orig<typeof import("./assign.js")>();
  return {
    ...m,
    assignPath: async (...a: Parameters<typeof m.assignPath>) => {
      assignSpy.calls++;
      await assignSpy.gate;
      return m.assignPath(...a);
    },
  };
});
const { startDaemon } = await import("./daemon.js");
type Daemon = Awaited<ReturnType<typeof startDaemon>>;

const running: Daemon[] = [];
afterEach(async () => {
  spy.closeThrows = false;
  scanSpy.fail = false;
  scanSpy.gate = null;
  rootSpy.gate = null;
  rootSpy.paths = [];
  rootSpy.finished = 0;
  assignSpy.calls = 0;
  assignSpy.gate = null;
  while (running.length) await running.pop()?.close();
});

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

async function setup(config: object | string, port?: number) {
  const dir = mkdtempSync(join(tmpdir(), "holk-daemon-"));
  const configPath = join(dir, "config.json");
  const dbPath = join(dir, "holk.db");
  const p = port ?? (await freePort());
  writeFileSync(
    configPath,
    typeof config === "string"
      ? config
      : JSON.stringify({ port: p, ...config }),
  );
  const lines: string[] = [];
  const opts = {
    configPath,
    dbPath,
    version: "9.9.9",
    logWrite: (l: string) => lines.push(l),
    logsDir: mkdtempSync(join(tmpdir(), "holk-emptylogs-")),
  };
  return { opts, dbPath, port: p, lines };
}

describe("startDaemon", () => {
  it("serves status on config.port", async () => {
    const { opts, port } = await setup({});
    const d = await startDaemon(opts);
    running.push(d);
    const res = await fetch(`http://127.0.0.1:${port}/api/status`);
    expect(await res.json()).toEqual({ name: "holk", version: "9.9.9" });
  });

  it("serves usage from its store and config", async () => {
    const { opts, dbPath, port } = await setup({
      clients: [{ id: "c1", name: "C1" }],
      projects: [
        { id: "p1", clientId: "c1", name: "P1", paths: [{ path: "/w/a" }] },
      ],
    });
    const { openStore } = await import("./store.js");
    const seed = openStore(dbPath);
    seed.append({
      kind: "session.message",
      time: Date.now() - 1000,
      itemId: "s1",
      path: "/w/a",
      repo: null,
      branch: null,
      dedupKey: "k1",
      payload: {
        model: "m",
        input: 1,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
      },
    });
    seed.close();
    running.push(await startDaemon(opts));
    const res = await fetch(`http://127.0.0.1:${port}/api/usage`);
    expect(await res.json()).toMatchObject({
      rows: [{ clientId: "c1", projectId: "p1" }],
    });
  });

  it("routes a server error to logWrite", async () => {
    const { opts, lines } = await setup({});
    running.push(await startDaemon(opts));
    created.at(-1)?.emit("error", new Error("runtime"));
    expect(lines).toContain("error server error: runtime");
  });

  it("rejects an invalid config before it opens a database or port", async () => {
    const { opts, dbPath } = await setup({ port: "x" }, 1);
    await expect(startDaemon(opts)).rejects.toThrow(/Invalid config/);
    expect(existsSync(dbPath)).toBe(false);
  });

  it("rejects on a busy port and closes the store", async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
    const busy = (blocker.address() as AddressInfo).port;
    const { opts } = await setup({}, busy);
    spy.closed = 0;
    await expect(startDaemon(opts)).rejects.toThrow(/already in use/);
    await new Promise((r) => blocker.close(r));
    expect(spy.closed).toBe(1);
  });

  it("starts no scan when the server fails to start", async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
    const busy = (blocker.address() as AddressInfo).port;
    const { opts } = await setup({}, busy);
    scanSpy.calls = 0;
    await expect(startDaemon({ ...opts, scanIntervalMs: 1 })).rejects.toThrow(
      /already in use/,
    );
    await new Promise((r) => blocker.close(r));
    expect(scanSpy.calls).toBe(0);
  });

  it("rejects on a database that is too new", async () => {
    const { opts, dbPath } = await setup({});
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA user_version=999");
    db.close();
    await expect(startDaemon(opts)).rejects.toThrow(/newer/);
  });

  it("logs to the writer and hides debug at info", async () => {
    const { opts, lines } = await setup({ logLevel: "info" });
    running.push(await startDaemon(opts));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((l) => l.startsWith("debug"))).toBe(false);
  });

  it("POST /api/shutdown stops the daemon", async () => {
    const { opts, port } = await setup({});
    const d = await startDaemon(opts);
    const res = await fetch(`http://127.0.0.1:${port}/api/shutdown`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    await d.stopped;
    await expect(
      fetch(`http://127.0.0.1:${port}/api/status`),
    ).rejects.toThrow();
  });

  it("still stops when store.close throws", async () => {
    const { opts, port, lines } = await setup({});
    const d = await startDaemon(opts);
    spy.closeThrows = true;
    const res = await fetch(`http://127.0.0.1:${port}/api/shutdown`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    await d.stopped;
    expect(
      lines.some((l) => l.startsWith("error") && l.includes("close failed")),
    ).toBe(true);
  });
});

const logLine = (id: string) =>
  `${JSON.stringify({
    type: "assistant",
    timestamp: "2026-01-02T03:04:05.000Z",
    sessionId: "s1",
    cwd: "/w/app",
    gitBranch: "main",
    message: { id, model: "m", usage: { input_tokens: 1 } },
  })}\n`;
const eventCount = (dbPath: string) => {
  const db = new DatabaseSync(dbPath);
  try {
    return (
      db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }
    ).n;
  } finally {
    db.close();
  }
};
const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++)
    await new Promise((r) => setTimeout(r, 10));
  expect(f()).toBe(true);
};
const logsSetup = async () => {
  const s = await setup({});
  const logsDir = mkdtempSync(join(tmpdir(), "holk-logs-"));
  writeFileSync(join(logsDir, "a.jsonl"), logLine("a"));
  return { ...s, logsDir, opts: { ...s.opts, logsDir, scanIntervalMs: 20 } };
};

describe("log reader wiring", () => {
  it("scans at start and picks up a line written later", async () => {
    const { opts, dbPath, logsDir } = await logsSetup();
    running.push(await startDaemon(opts));
    await until(() => eventCount(dbPath) === 1);
    appendFileSync(join(logsDir, "a.jsonl"), logLine("b"));
    await until(() => eventCount(dbPath) === 2);
  });

  it("defaults logsDir to <home>/.claude/projects", async () => {
    const { opts, dbPath } = await setup({});
    const home = mkdtempSync(join(tmpdir(), "holk-home-"));
    mkdirSync(join(home, ".claude", "projects"), { recursive: true });
    writeFileSync(join(home, ".claude", "projects", "a.jsonl"), logLine("a"));
    vi.stubEnv("HOME", home);
    try {
      running.push(
        await startDaemon({ ...opts, logsDir: undefined, scanIntervalMs: 20 }),
      );
    } finally {
      vi.unstubAllEnvs();
    }
    await until(() => eventCount(dbPath) === 1);
  });

  it("tells a running scan to stop when close starts", async () => {
    const { opts } = await logsSetup();
    scanSpy.calls = 0;
    let release = () => {};
    scanSpy.gate = new Promise<void>((r) => {
      release = r;
    });
    const d = await startDaemon(opts);
    await until(() => scanSpy.calls === 1);
    expect(scanSpy.stopArg?.()).toBe(false);
    const closing = d.close();
    expect(scanSpy.stopArg?.()).toBe(true);
    release();
    await closing;
  });

  it("logs a failing scan at error and keeps the timer running", async () => {
    const { opts, lines } = await logsSetup();
    scanSpy.fail = true;
    scanSpy.calls = 0;
    running.push(await startDaemon(opts));
    await until(() => scanSpy.calls >= 3);
    expect(
      lines.some((l) => l.startsWith("error") && l.includes("scan boom")),
    ).toBe(true);
  });

  it("close waits for a running scan and no scan runs after it", async () => {
    const { opts } = await logsSetup();
    let release = () => {};
    scanSpy.gate = new Promise<void>((r) => {
      release = r;
    });
    scanSpy.calls = 0;
    scanSpy.finished = 0;
    const d = await startDaemon(opts);
    await until(() => scanSpy.calls === 1);
    spy.closed = 0;
    const closing = d.close();
    await new Promise((r) => setTimeout(r, 80));
    expect(spy.closed).toBe(0);
    release();
    await closing;
    expect(scanSpy.finished).toBe(1);
    expect(spy.closed).toBe(1);
    const calls = scanSpy.calls;
    await new Promise((r) => setTimeout(r, 80));
    expect(scanSpy.calls).toBe(calls);
  });

  it("POST /api/shutdown waits for a running scan before it closes the store", async () => {
    const { opts, port } = await logsSetup();
    let release = () => {};
    scanSpy.gate = new Promise<void>((r) => {
      release = r;
    });
    scanSpy.calls = 0;
    scanSpy.finished = 0;
    const d = await startDaemon(opts);
    await until(() => scanSpy.calls === 1);
    spy.closed = 0;
    const res = await fetch(`http://127.0.0.1:${port}/api/shutdown`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 80));
    expect(spy.closed).toBe(0);
    release();
    await d.stopped;
    expect(scanSpy.finished).toBe(1);
    expect(spy.closed).toBe(1);
    const calls = scanSpy.calls;
    await new Promise((r) => setTimeout(r, 80));
    expect(scanSpy.calls).toBe(calls);
  });

  it("does not wait for the first scan before it serves", async () => {
    const { opts, port } = await logsSetup();
    let release = () => {};
    scanSpy.gate = new Promise<void>((r) => {
      release = r;
    });
    const d = await startDaemon(opts);
    running.push(d);
    expect((await fetch(`http://127.0.0.1:${port}/api/status`)).status).toBe(
      200,
    );
    release();
  });
});

describe("GET /api/news wiring", () => {
  it("serves the failed repos of the poller", async () => {
    const s = await setup({
      clients: [
        {
          id: "c1",
          name: "C",
          color: "#000000",
          connections: [
            { id: "n1", provider: "azure-devops", organization: "org" },
          ],
        },
      ],
      projects: [
        {
          id: "p1",
          clientId: "c1",
          name: "P",
          paths: [{ path: "/w", connectionId: "n1", repo: "p/r" }],
        },
      ],
    });
    const d = await startDaemon({
      ...s.opts,
      // No token, so the repo counts as failed at once.
      keyring: {
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
      },
      createProvider: () => {
        throw new Error("not used without a token");
      },
    });
    running.push(d);
    const failed = async () => {
      const res = await fetch(`http://127.0.0.1:${s.port}/api/news`);
      return (await res.json()).failedRepos;
    };
    await vi.waitFor(async () => expect(await failed()).toEqual(["org/p/r"]));
  });
});

describe("POST /api/hook wiring", () => {
  const post = (port: number) =>
    fetch(`http://127.0.0.1:${port}/api/hook`, {
      method: "POST",
      body: JSON.stringify({
        kind: "session.started",
        sessionId: "s1",
        cwd: "/w/a",
      }),
    });

  it("stores the event and calls saveRoot with the cwd", async () => {
    const { opts, port, dbPath } = await setup({});
    const d = await startDaemon(opts);
    running.push(d);
    expect((await post(port)).status).toBe(204);
    await until(() => rootSpy.paths.length === 1);
    expect(rootSpy.paths).toEqual(["/w/a"]);
    await d.close();
    const db = new DatabaseSync(dbPath);
    const rows = db.prepare("SELECT kind, item_id, path FROM events").all();
    db.close();
    expect(rows).toEqual([
      { kind: "session.started", item_id: "s1", path: "/w/a" },
    ]);
  });

  it("answers 204 while saveRoot is slow, and close waits for it", async () => {
    const { opts, port } = await setup({});
    let release = () => {};
    rootSpy.gate = new Promise<void>((r) => {
      release = r;
    });
    const d = await startDaemon(opts);
    expect((await post(port)).status).toBe(204);
    await until(() => rootSpy.paths.length === 1);
    spy.closed = 0;
    const closing = d.close();
    await new Promise((r) => setTimeout(r, 80));
    expect(spy.closed).toBe(0);
    release();
    await closing;
    expect(rootSpy.finished).toBe(1);
    expect(spy.closed).toBe(1);
  });
});

const assignConfig = {
  clients: [{ id: "c1", name: "C1" }],
  projects: [{ id: "p1", clientId: "c1", name: "P1" }],
};
const assign = (
  port: number,
  body: unknown = { path: "/w/a", projectId: "p1" },
) =>
  fetch(`http://127.0.0.1:${port}/api/assign`, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const assignSetup = async (config: object = assignConfig) => {
  const s = await setup(config);
  const d = await startDaemon(s.opts);
  running.push(d);
  return { ...s, d };
};
const rulesIn = (configPath: string) =>
  JSON.parse(readFileSync(configPath, "utf8")).projects[0].paths;

describe("POST /api/assign", () => {
  it("returns 200 with the stored path and writes the rule", async () => {
    const { port, opts } = await assignSetup();
    const res = await assign(port, { path: "/w/a/", projectId: "p1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      path: "/w/a",
      projectId: "p1",
      connectionId: null,
      repo: null,
      remote: null,
    });
    expect(rulesIn(opts.configPath)).toEqual([{ path: "/w/a" }]);
  });

  it("moves a stored session from Unassigned into the project", async () => {
    const { opts, dbPath, port } = await setup(assignConfig);
    const { openStore } = await import("./store.js");
    const seed = openStore(dbPath);
    seed.append({
      kind: "session.message",
      time: Date.now() - 1000,
      itemId: "s1",
      path: "/w/a",
      repo: null,
      branch: null,
      dedupKey: "k1",
      payload: {
        model: "m",
        input: 1,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
      },
    });
    seed.close();
    running.push(await startDaemon(opts));
    const usage = async () =>
      (await fetch(`http://127.0.0.1:${port}/api/usage`)).json();
    expect(await usage()).toMatchObject({ rows: [{ projectId: null }] });
    expect((await assign(port)).status).toBe(200);
    const after = await usage();
    expect(after.rows).toHaveLength(1);
    expect(after).toMatchObject({ rows: [{ projectId: "p1" }] });
  });

  it.each([
    ["bad JSON", "{bad"],
    ["an empty body", ""],
    ["a null body", "null"],
    ["an array body", "[]"],
    ["no path", { projectId: "p1" }],
    ["an empty path", { path: "", projectId: "p1" }],
    ["a relative path", { path: "w/a", projectId: "p1" }],
    ["a number path", { path: 5, projectId: "p1" }],
    ["no projectId", { path: "/w/a" }],
    ["an empty projectId", { path: "/w/a", projectId: "" }],
    ["a number projectId", { path: "/w/a", projectId: 5 }],
    ["an unknown projectId", { path: "/w/a", projectId: "nope" }],
  ])("returns 400 for %s", async (_n, body) => {
    const { port, opts, lines } = await assignSetup();
    const before = readFileSync(opts.configPath, "utf8");
    const res = await assign(port, body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(readFileSync(opts.configPath, "utf8")).toBe(before);
    expect(lines.filter((l) => l.startsWith("error "))).toEqual([]);
  });

  it("returns 409 for a duplicate rule", async () => {
    const { port } = await assignSetup();
    expect((await assign(port)).status).toBe(200);
    const res = await assign(port);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: expect.any(String) });
  });

  it.each(["{bad", '{"nope":1}'])(
    "returns 409 and keeps an invalid config file %s",
    async (text) => {
      const { port, opts } = await assignSetup();
      writeFileSync(opts.configPath, text);
      const res = await assign(port);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: expect.any(String) });
      expect(readFileSync(opts.configPath, "utf8")).toBe(text);
    },
  );

  it("returns 500, logs one error and keeps the config when the write fails", async () => {
    const { port, opts, lines } = await assignSetup();
    const blocker = `${realpathSync(opts.configPath)}.${process.pid}.tmp`;
    mkdirSync(blocker);
    const res = await assign(port);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal error" });
    expect(lines.filter((l) => l.startsWith("error "))).toHaveLength(1);
    // A second try is no duplicate, on disk or in memory.
    rmdirSync(blocker);
    expect(rulesIn(opts.configPath)).toBeUndefined();
    expect((await assign(port)).status).toBe(200);
  });

  it.each(["GET", "PUT", "DELETE"])("returns 405 for %s", async (method) => {
    const { port, opts } = await assignSetup();
    const res = await fetch(`http://127.0.0.1:${port}/api/assign`, { method });
    expect(res.status).toBe(405);
    expect(rulesIn(opts.configPath)).toBeUndefined();
  });

  it("returns 413 for a body over 64 KB", async () => {
    const { port, opts } = await assignSetup();
    const res = await assign(port, {
      path: `/${"a".repeat(64 * 1024)}`,
      projectId: "p1",
    });
    expect(res.status).toBe(413);
    expect(rulesIn(opts.configPath)).toBeUndefined();
  });

  it.each([
    ["Host", { host: "evil.com" }],
    ["Origin", { origin: "http://evil.com" }],
  ])("returns 403 for a wrong %s and writes nothing", async (_n, headers) => {
    const { port, opts } = await assignSetup();
    // fetch forbids setting Host, so use node:http.
    const { request } = await import("node:http");
    const status = await new Promise((resolve, reject) => {
      request({ port, path: "/api/assign", method: "POST", headers }, (res) =>
        resolve(res.resume().statusCode),
      )
        .on("error", reject)
        .end(JSON.stringify({ path: "/w/a", projectId: "p1" }));
    });
    expect(status).toBe(403);
    expect(assignSpy.calls).toBe(0);
    expect(rulesIn(opts.configPath)).toBeUndefined();
  });

  it("keeps both rules when two assigns overlap", async () => {
    const { port } = await assignSetup();
    const both = await Promise.all(
      ["/w/a", "/w/b"].map((path) => assign(port, { path, projectId: "p1" })),
    );
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    // Both rules are in the file and a repeat is a duplicate.
    for (const path of ["/w/a", "/w/b"]) {
      expect((await assign(port, { path, projectId: "p1" })).status).toBe(409);
    }
  });

  it("close waits for a running assign before it closes the store", async () => {
    const { port, opts, d, lines } = await assignSetup();
    let release = () => {};
    assignSpy.gate = new Promise<void>((r) => {
      release = r;
    });
    // close() cuts the connection, so the client gets no response.
    const req = assign(port).catch(() => {});
    await until(() => assignSpy.calls === 1);
    spy.closed = 0;
    const closing = d.close();
    await new Promise((r) => setTimeout(r, 80));
    expect(spy.closed).toBe(0);
    release();
    await closing;
    await req;
    expect(rulesIn(opts.configPath)).toEqual([{ path: "/w/a" }]);
    expect(lines.filter((l) => l.startsWith("error "))).toEqual([]);
  });
});

describe("POST /api/config", () => {
  const conn = { id: "n1", provider: "azure-devops", organization: "org" };
  const client = { id: "c1", name: "C1", connections: [conn] };
  const project = { id: "p1", clientId: "c1", name: "P1" };
  const saved = {
    clients: [client],
    projects: [{ ...project, paths: [{ path: "/w/a" }] }],
  };
  const post = (port: number, body: unknown) =>
    fetch(`http://127.0.0.1:${port}/api/config`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const fileOf = (configPath: string) =>
    JSON.parse(readFileSync(configPath, "utf8"));
  const view = async (port: number) =>
    (await fetch(`http://127.0.0.1:${port}/api/config`)).json();
  const unchanged = async (
    body: unknown,
    status: number,
    config: object = saved,
  ) => {
    const { port, opts, lines } = await assignSetup(config);
    const before = readFileSync(opts.configPath, "utf8");
    const res = await post(port, body);
    const text = await res.text();
    expect(res.status).toBe(status);
    expect(JSON.parse(text)).toEqual({ error: expect.any(String) });
    expect(readFileSync(opts.configPath, "utf8")).toBe(before);
    return { text, lines };
  };

  it("adds a client and a project and saves mascot in one write", async () => {
    const { port, opts } = await assignSetup({});
    const res = await post(port, { mascot: false, client, project });
    expect(res.status).toBe(204);
    expect(fileOf(opts.configPath)).toMatchObject({
      mascot: false,
      clients: [client],
      projects: [project],
    });
    expect(await view(port)).toMatchObject({
      mascot: false,
      clients: [{ id: "c1" }],
      projects: [{ id: "p1" }],
    });
  });

  it("replaces the entry with a known id", async () => {
    const { port, opts } = await assignSetup(saved);
    const res = await post(port, {
      client: { ...client, name: "New" },
      project,
    });
    expect(res.status).toBe(204);
    expect(fileOf(opts.configPath).clients).toEqual([
      { ...client, name: "New" },
    ]);
    expect(fileOf(opts.configPath).projects).toEqual([project]);
  });

  it.each([{ mascot: false }, { client }, { project }])(
    "gives 204 for one key alone %#",
    async (body) => {
      const { port } = await assignSetup(saved);
      expect((await post(port, body)).status).toBe(204);
    },
  );

  it("writes only SPEC 10 keys", async () => {
    const { port, opts } = await assignSetup({});
    const res = await post(port, {
      extra: 1,
      client: {
        ...client,
        extra: 1,
        connections: [{ ...conn, extra: 1, token: "" }],
      },
      project: { ...project, extra: 1, paths: [{ path: "/w/a", extra: 1 }] },
    });
    expect(res.status).toBe(204);
    const file = fileOf(opts.configPath);
    expect(file.extra).toBeUndefined();
    expect(file.clients).toStrictEqual([client]);
    expect(file.projects).toStrictEqual([
      { ...project, paths: [{ path: "/w/a" }] },
    ]);
  });

  it("replaces ~ in a new path and keeps a saved path as it is", async () => {
    const home = mkdtempSync(join(tmpdir(), "holk-home-"));
    vi.stubEnv("HOME", home);
    try {
      const { port, opts } = await assignSetup({
        ...saved,
        projects: [{ ...project, paths: [{ path: "~/old/" }] }],
      });
      const paths = [{ path: "~/old/" }, { path: "~/new/./x/" }, { path: "~" }];
      const res = await post(port, { project: { ...project, paths } });
      expect(res.status).toBe(204);
      expect(rulesIn(opts.configPath)).toEqual([
        { path: "~/old/" },
        { path: join(home, "new/x") },
        { path: home },
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("stores a new path as its main repository root", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "holk-repo-")));
    execFileSync("git", ["-C", dir, "init", "-q"]);
    mkdirSync(join(dir, "sub"));
    const { port, opts } = await assignSetup(saved);
    const res = await post(port, {
      project: { ...project, paths: [{ path: join(dir, "sub") }] },
    });
    expect(res.status).toBe(204);
    expect(rulesIn(opts.configPath)).toEqual([{ path: dir }]);
  });

  const withPath = (path: unknown, extra: object = {}) => ({
    project: { ...project, paths: [{ path, ...extra }] },
  });
  const withConn = (c: object) => ({
    client: { ...client, connections: [{ ...conn, ...c }] },
  });
  it.each<[string, unknown]>([
    ["bad JSON", "{bad"],
    ["a null body", "null"],
    ["an array body", "[]"],
    ["none of the keys", { extra: 1 }],
    ["a text mascot", { mascot: "yes" }],
    ["a null mascot", { mascot: null }],
    ["a null client", { client: null }],
    ["a text project", { project: "p" }],
    ["a client without id", { client: { name: "x" } }],
    ["a number name", { project: { ...project, name: 1 } }],
    ["a bad ticketRegex", { project: { ...project, ticketRegex: "(" } }],
    ["a pollSeconds of 0", { project: { ...project, pollSeconds: 0 } }],
    ["an unknown clientId", { project: { ...project, clientId: "no" } }],
    ["connections not a list", { client: { ...client, connections: 1 } }],
    ["paths not a list", { project: { ...project, paths: 1 } }],
    ["a path that is not an object", { project: { ...project, paths: [1] } }],
    ["a bad organization", withConn({ organization: "a/b" })],
    ["a number token", withConn({ token: 1 })],
    ["a bad repo", withPath("/w/b", { repo: "a/.." })],
    ["a relative path", withPath("w/b")],
    ["a ~user path", withPath("~bob/x")],
    ["a number path", withPath(5)],
    ["an unknown connectionId", withPath("/w/b", { connectionId: "no" })],
    ["a saved connection left out", { client: { ...client, connections: [] } }],
    ["a client without connections", { client: { id: "c1", name: "C1" } }],
  ])("gives 400 for %s", async (_n, body) => {
    const { lines } = await unchanged(body, 400);
    expect(lines.filter((l) => l.startsWith("error "))).toEqual([]);
  });

  it("accepts a connectionId of a connection in the same body", async () => {
    const { port } = await assignSetup({});
    const res = await post(port, {
      client,
      ...withPath("/w/a", { connectionId: "n1", repo: "a/b" }),
    });
    expect(res.status).toBe(204);
  });

  it.each([
    ["twice in one project", [{ path: "/w/b" }, { path: "/w/b/" }]],
    ["of another project", [{ path: "/w/a" }]],
  ])("gives 409 for a path %s", async (_n, paths) => {
    await unchanged({ project: { ...project, id: "p2", paths } }, 409);
  });

  it.each(["{bad", '{"nope":1}'])(
    "gives 409 and keeps an invalid config file %s",
    async (text) => {
      const { port, opts } = await assignSetup(saved);
      writeFileSync(opts.configPath, text);
      const res = await post(port, { mascot: false });
      expect(res.status).toBe(409);
      expect(readFileSync(opts.configPath, "utf8")).toBe(text);
    },
  );

  it("gives 413 for a body over 64 KB", async () => {
    await unchanged({ mascot: false, x: "a".repeat(64 * 1024) }, 413);
  });

  it("gives 405 for a wrong method", async () => {
    const { port } = await assignSetup(saved);
    const res = await fetch(`http://127.0.0.1:${port}/api/config`, {
      method: "DELETE",
    });
    expect(res.status).toBe(405);
  });

  it("gives 503 for a token, saves nothing and does not repeat it", async () => {
    const { text, lines } = await unchanged(
      { mascot: false, ...withConn({ token: "s3cret" }) },
      503,
    );
    expect(text + lines.join()).not.toContain("s3cret");
  });

  it("does not repeat a token in a 400 response", async () => {
    const { text, lines } = await unchanged(
      '{"client":{"token":"s3cret",',
      400,
    );
    expect(text + lines.join()).not.toContain("s3cret");
  });

  it("returns 500 and logs one error when the write fails", async () => {
    const { port, opts, lines } = await assignSetup(saved);
    mkdirSync(`${realpathSync(opts.configPath)}.${process.pid}.tmp`);
    const res = await post(port, { mascot: false });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal error" });
    expect(lines.filter((l) => l.startsWith("error "))).toHaveLength(1);
    expect(await view(port)).toMatchObject({ mascot: true });
  });
});

describe("POST /api/delete", () => {
  const conn = (id: string) => ({
    id,
    provider: "azure-devops",
    organization: "org",
  });
  const config = {
    clients: [
      { id: "full", name: "F" },
      { id: "c1", name: "C1", connections: [conn("n1"), conn("n2")] },
      { id: "bare", name: "B" },
    ],
    projects: [
      { id: "p1", clientId: "full", name: "P1", paths: [{ path: "/w/a" }] },
      { id: "empty", clientId: "full", name: "E", paths: [] },
    ],
  };
  const both: [string, string][] = [
    ["n1", "t1"],
    ["n2", "t2"],
  ];

  const start = async (failing: string[] = [], noKeyring = false) => {
    const tokens = new Map(both);
    const run = <T>(op: string, value: () => T) =>
      failing.includes(op)
        ? Promise.reject(new Error("t1 t2"))
        : Promise.resolve(value());
    const keyring = {
      get: (id: string) => run(`get ${id}`, () => tokens.get(id)),
      set: (id: string, t: string) =>
        run(`set ${id}`, () => void tokens.set(id, t)),
      delete: (id: string) => run(`delete ${id}`, () => void tokens.delete(id)),
    };
    const s = await setup(config);
    const d = await startDaemon(noKeyring ? s.opts : { ...s.opts, keyring });
    running.push(d);
    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${s.port}/api/delete`, {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    const file = () => readFileSync(s.opts.configPath, "utf8");
    return { ...s, post, file, tokens };
  };
  const ids = (list: { id: string }[]) => list.map((e) => e.id);

  it("removes an empty project and keeps the events", async () => {
    const { post, file, port, dbPath } = await start();
    await fetch(`http://127.0.0.1:${port}/api/hook`, {
      method: "POST",
      body: JSON.stringify({
        kind: "session.started",
        sessionId: "s",
        cwd: "/w/a",
      }),
    });
    expect((await post({ projectId: "empty" })).status).toBe(204);
    expect(ids(JSON.parse(file()).projects)).toEqual(["p1"]);
    expect(eventCount(dbPath)).toBe(1);
  });

  it("deletes the tokens of a client and removes it", async () => {
    const { post, file, tokens, port } = await start();
    expect((await post({ clientId: "c1" })).status).toBe(204);
    expect(ids(JSON.parse(file()).clients)).toEqual(["full", "bare"]);
    expect([...tokens]).toEqual([]);
    const res = await fetch(`http://127.0.0.1:${port}/api/config`);
    const view = (await res.json()) as { clients: { id: string }[] };
    expect(ids(view.clients)).toEqual(["full", "bare"]);
  });

  it.each<[string, unknown, number]>([
    ["bad JSON", "{bad", 400],
    ["a null body", "null", 400],
    ["neither key", {}, 400],
    ["both keys", { projectId: "empty", clientId: "bare" }, 400],
    ["a number id", { projectId: 1 }, 400],
    ["an unknown project", { projectId: "no" }, 400],
    ["an unknown client", { clientId: "no" }, 400],
    ["a project with paths", { projectId: "p1" }, 409],
    ["a client with projects", { clientId: "full" }, 409],
    ["a body over 64 KB", { clientId: "a".repeat(64 * 1024) }, 413],
  ])("changes nothing for %s", async (_n, body, status) => {
    const { post, file, tokens, lines } = await start();
    const before = file();
    const res = await post(body);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(file()).toBe(before);
    expect([...tokens]).toEqual(both);
    expect(lines.filter((l) => l.startsWith("error "))).toEqual([]);
  });

  it("gives 409 and keeps an invalid config file", async () => {
    const { post, file, opts, tokens } = await start();
    writeFileSync(opts.configPath, "{bad");
    expect((await post({ clientId: "c1" })).status).toBe(409);
    expect(file()).toBe("{bad");
    expect([...tokens]).toEqual(both);
  });

  it.each<[string, string[], boolean]>([
    ["there is none", [], true],
    ["a read fails", ["get n2"], false],
    ["a later delete fails", ["delete n2"], false],
  ])("gives 503 for a keyring when %s", async (_n, failing, noKeyring) => {
    const { post, file, tokens, lines } = await start(failing, noKeyring);
    const before = file();
    const res = await post({ clientId: "c1" });
    expect(res.status).toBe(503);
    expect((await res.text()) + lines.join()).not.toContain("t1 t2");
    expect(file()).toBe(before);
    expect(tokens).toEqual(new Map(both));
  });

  it("puts the tokens back when the write fails", async () => {
    const { post, file, opts, tokens } = await start();
    const before = file();
    mkdirSync(`${realpathSync(opts.configPath)}.${process.pid}.tmp`);
    expect((await post({ clientId: "c1" })).status).toBe(500);
    expect(file()).toBe(before);
    expect(tokens).toEqual(new Map(both));
  });

  it("deletes a client with no connections without a keyring", async () => {
    const { post, file } = await start([], true);
    expect((await post({ clientId: "bare" })).status).toBe(204);
    expect(ids(JSON.parse(file()).clients)).toEqual(["full", "c1"]);
  });

  it("gives 405 for a wrong method", async () => {
    const { port } = await start();
    const res = await fetch(`http://127.0.0.1:${port}/api/delete`);
    expect(res.status).toBe(405);
  });
});

describe("POST /api/ignore", () => {
  const ignore = (port: number, body: unknown) =>
    fetch(`http://127.0.0.1:${port}/api/ignore`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const ruled = {
    ...assignConfig,
    projects: [{ ...assignConfig.projects[0], paths: [{ path: "/w/a/" }] }],
    ignoredPaths: ["/old/"],
  };
  const fileOf = (configPath: string) => readFileSync(configPath, "utf8");
  const ignoredIn = (configPath: string) =>
    JSON.parse(fileOf(configPath)).ignoredPaths;

  it("stores the path itself with ~ replaced, not the repository root", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "holk-home-")));
    execFileSync("git", ["-C", home, "init", "-q"]);
    mkdirSync(join(home, "sub"));
    vi.stubEnv("HOME", home);
    try {
      const { port, opts } = await assignSetup();
      const res = await ignore(port, { path: "~/sub/", ignored: true });
      expect(res.status).toBe(204);
      expect(ignoredIn(opts.configPath)).toEqual([join(home, "sub")]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("applies to the next read, and removing brings the events back", async () => {
    const { opts, dbPath, port } = await setup(assignConfig);
    const { openStore } = await import("./store.js");
    const seed = openStore(dbPath);
    seed.append({
      kind: "session.message",
      time: Date.now() - 1000,
      itemId: "s1",
      path: "/w/a",
      repo: null,
      branch: null,
      dedupKey: "k1",
      payload: {
        model: "m",
        input: 1,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
      },
    });
    seed.close();
    running.push(await startDaemon(opts));
    const read = async (name: string) =>
      (await fetch(`http://127.0.0.1:${port}/api/${name}`)).json();

    expect((await ignore(port, { path: "/w", ignored: true })).status).toBe(
      204,
    );
    expect(await read("usage")).toEqual({ rows: [] });
    expect(await read("sessions")).toEqual({ sessions: [] });
    expect((await read("config")).ignoredPaths).toEqual(["/w"]);

    expect((await ignore(port, { path: "/w", ignored: false })).status).toBe(
      204,
    );
    expect(await read("usage")).toMatchObject({ rows: [{ input: 1 }] });
    expect((await read("config")).ignoredPaths).toEqual([]);
  });

  it.each([
    ["adding an ignored path", "/old", true, ["/old/"]],
    ["removing an unknown path", "/new", false, ["/old/"]],
    ["removing by the stored value", "/old/", false, []],
  ])("returns 204 for %s", async (_n, path, ignored, left) => {
    const { port, opts } = await assignSetup(ruled);
    expect((await ignore(port, { path, ignored })).status).toBe(204);
    expect(ignoredIn(opts.configPath)).toEqual(left);
  });

  it.each<[string, unknown, number]>([
    ["a relative path", { path: "w/a", ignored: true }, 400],
    ["an empty path", { path: "", ignored: true }, 400],
    ["a ~user path", { path: "~bob", ignored: true }, 400],
    ["a number path", { path: 1, ignored: true }, 400],
    ["no ignored", { path: "/x" }, 400],
    ["a text ignored", { path: "/x", ignored: "true" }, 400],
    ["bad JSON", "{bad", 400],
    ["a null body", "null", 400],
    ["a body over 64 KB", `"${"a".repeat(64 * 1024)}"`, 413],
    ["a project rule", { path: "/w/a", ignored: true }, 409],
  ])("refuses %s and keeps the file", async (_n, body, status) => {
    const { port, opts, lines } = await assignSetup(ruled);
    const before = fileOf(opts.configPath);
    const res = await ignore(port, body);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(fileOf(opts.configPath)).toBe(before);
    expect(lines.filter((l) => l.startsWith("error "))).toEqual([]);
  });

  it.each([
    // The stored path of a sub folder is the repository root.
    ["the folder itself", "sub"],
    ["its repository root", ""],
  ])(
    "gives 409 to assign and config save if %s is ignored",
    async (_n, ignored) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "holk-repo-")));
      execFileSync("git", ["-C", root, "init", "-q"]);
      const path = join(root, "sub");
      mkdirSync(path);
      const { port, opts } = await assignSetup({
        ...assignConfig,
        ignoredPaths: [join(root, ignored)],
      });
      const before = fileOf(opts.configPath);

      const assigned = await assign(port, { path, projectId: "p1" });
      const save = await fetch(`http://127.0.0.1:${port}/api/config`, {
        method: "POST",
        body: JSON.stringify({
          project: { ...assignConfig.projects[0], paths: [{ path }] },
        }),
      });

      expect([assigned.status, save.status]).toEqual([409, 409]);
      expect(fileOf(opts.configPath)).toBe(before);
    },
  );

  it("gives 409 and keeps an invalid config file", async () => {
    const { port, opts } = await assignSetup(ruled);
    writeFileSync(opts.configPath, "{bad");
    const res = await ignore(port, { path: "/x", ignored: true });
    expect(res.status).toBe(409);
    expect(fileOf(opts.configPath)).toBe("{bad");
  });

  it("gives 405 for a wrong method", async () => {
    const { port } = await assignSetup();
    const res = await fetch(`http://127.0.0.1:${port}/api/ignore`);
    expect(res.status).toBe(405);
  });

  it.each([
    ["Host", { host: "evil.com" }],
    ["Origin", { origin: "http://evil.com" }],
  ])("returns 403 for a wrong %s and writes nothing", async (_n, headers) => {
    const { port, opts } = await assignSetup(ruled);
    const before = fileOf(opts.configPath);
    // fetch forbids setting Host, so use node:http.
    const { request } = await import("node:http");
    const status = await new Promise((resolve, reject) => {
      request({ port, path: "/api/ignore", method: "POST", headers }, (res) =>
        resolve(res.resume().statusCode),
      )
        .on("error", reject)
        .end(JSON.stringify({ path: "/x", ignored: true }));
    });
    expect(status).toBe(403);
    expect(fileOf(opts.configPath)).toBe(before);
  });
});
