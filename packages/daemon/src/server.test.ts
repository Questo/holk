import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import type { HookKind } from "@holk/shared";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "./config.js";
import { createLogger } from "./log.js";
import { startServer, type TokenState } from "./server.js";
import { openStore, type Store } from "./store.js";

const quiet = createLogger("error", () => {});
// Options that only /api/usage reads.
const noUsage = {
  store: {} as Store,
  getConfig: () => ({}) as Config,
  tokenStates: new Map(),
  failedRepos: () => [],
};
const noHook = {
  onHook: () => {},
  onHookSent: () => {},
  onAssign: async (path: string) => ({
    path,
    connectionId: null,
    repo: null,
    remote: null,
  }),
  onSave: async () => {},
  onDelete: async () => {},
  onIgnore: async () => {},
  ...noUsage,
};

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

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

const open: { port: number; close: () => Promise<void> }[] = [];
afterEach(async () => {
  while (open.length) await open.pop()?.close();
});

async function setup() {
  const port = await freePort();
  const onShutdown = vi.fn();
  open.push(
    await startServer({
      port,
      version: "1.2.3",
      onShutdown,
      log: quiet,
      ...noHook,
    }),
  );
  const base = `http://127.0.0.1:${port}`;
  return { port, base, onShutdown };
}

// fetch forbids setting Host, so use node:http for header control.
function raw(
  port: number,
  headers: Record<string, string>,
  method = "GET",
  path = "/api/status",
  host = "127.0.0.1",
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    import("node:http").then(({ request }) => {
      const req = request({ host, port, method, path, headers }, (res) => {
        let body = "";
        res.on("data", (c) => {
          body += c;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.end();
    });
  });
}

describe("startServer", () => {
  it("listens on 127.0.0.1 only", async () => {
    const { port } = await setup();
    const res = await raw(port, { Host: `127.0.0.1:${port}` });
    expect(res.status).toBe(200);
  });

  it("rejects a foreign Host with 403", async () => {
    const { port } = await setup();
    const res = await raw(port, { Host: "evil.com" });
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ error: expect.any(String) });
  });

  it("accepts localhost:<port> as Host", async () => {
    const { port } = await setup();
    expect((await raw(port, { Host: `localhost:${port}` })).status).toBe(200);
  });

  it("rejects a foreign Origin with 403", async () => {
    const { port } = await setup();
    const res = await raw(port, {
      Host: `127.0.0.1:${port}`,
      Origin: "http://evil.com",
    });
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ error: expect.any(String) });
  });

  it("accepts a matching Origin and no Origin", async () => {
    const { port } = await setup();
    const ok = await raw(port, {
      Host: `127.0.0.1:${port}`,
      Origin: `http://localhost:${port}`,
    });
    expect(ok.status).toBe(200);
  });

  it("checks Host and Origin on / too", async () => {
    const { port } = await setup();
    const res = await raw(port, { Host: "evil.com" }, "GET", "/");
    expect(res.status).toBe(403);
  });

  it("GET /api/status returns name and version", async () => {
    const { base } = await setup();
    const res = await fetch(`${base}/api/status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: "holk", version: "1.2.3" });
  });

  it("POST /api/shutdown returns 200 then calls onShutdown", async () => {
    const { base, onShutdown } = await setup();
    const res = await fetch(`${base}/api/shutdown`, { method: "POST" });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(onShutdown).toHaveBeenCalledOnce());
  });

  it("GET /api/shutdown returns 405 and does not call onShutdown", async () => {
    const { base, onShutdown } = await setup();
    const res = await fetch(`${base}/api/shutdown`);
    expect(res.status).toBe(405);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(onShutdown).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown /api path", async () => {
    const { base } = await setup();
    const res = await fetch(`${base}/api/nope`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: expect.any(String) });
  });

  it("GET / returns an HTML page with Holk and the version", async () => {
    const { base } = await setup();
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const text = await res.text();
    expect(text).toContain("Holk");
    expect(text).toContain("1.2.3");
  });

  it("does not accept connections on other addresses", async () => {
    const { port } = await setup();
    const external = Object.values(networkInterfaces())
      .flat()
      .find((i) => i?.family === "IPv4" && !i.internal)?.address;
    // 127.0.0.2 is loopback on Linux but is not the bound address.
    for (const host of [external, "127.0.0.2"].filter(Boolean) as string[]) {
      await expect(
        raw(port, { Host: `${host}:${port}` }, "GET", "/api/status", host),
      ).rejects.toMatchObject({ code: "ECONNREFUSED" });
    }
  });

  it("rejects when the port is busy and does not fall back", async () => {
    const busy = createServer((_req, res) => res.end("original"));
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", r));
    const { port } = busy.address() as AddressInfo;
    try {
      await expect(
        startServer({
          port,
          version: "1",
          onShutdown: () => {},
          ...noHook,
          log: quiet,
        }),
      ).rejects.toThrow(String(port));
      const res = await raw(port, { Host: `127.0.0.1:${port}` });
      expect(res.body).toBe("original");
      const next = await raw(port + 1, { Host: `127.0.0.1:${port + 1}` }).catch(
        (e) => e.code,
      );
      expect(next).toBe("ECONNREFUSED");
    } finally {
      await new Promise((r) => busy.close(r));
    }
  });

  it("works with port 0 (Host and Origin use the bound port)", async () => {
    const srv = await startServer({
      port: 0,
      version: "1",
      onShutdown: () => {},
      ...noHook,
      log: quiet,
    });
    open.push(srv);
    expect(srv.port).toBeGreaterThan(0);
    const res = await raw(srv.port, {
      Host: `127.0.0.1:${srv.port}`,
      Origin: `http://127.0.0.1:${srv.port}`,
    });
    expect(res.status).toBe(200);
  });

  it("survives an onShutdown that throws", async () => {
    const port = await freePort();
    const onShutdown = vi.fn(() => {
      throw new Error("boom");
    });
    open.push(
      await startServer({
        port,
        version: "1",
        onShutdown,
        log: quiet,
        ...noHook,
      }),
    );
    const res = await fetch(`http://127.0.0.1:${port}/api/shutdown`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(onShutdown).toHaveBeenCalled());
    const after = await fetch(`http://127.0.0.1:${port}/api/status`);
    expect(after.status).toBe(200);
  });

  it("keeps an error handler after listen", async () => {
    await setup();
    const server = created.at(-1) as Server;
    // The listen-time handler must not count: emit twice.
    for (let i = 0; i < 2; i++) {
      expect(() => server.emit("error", new Error("runtime"))).not.toThrow();
    }
  });

  it("logs an onShutdown failure through the logger", async () => {
    const port = await freePort();
    const lines: string[] = [];
    const onShutdown = vi.fn(() => {
      throw new Error("boom");
    });
    open.push(
      await startServer({
        port,
        version: "1",
        onShutdown,
        ...noHook,
        log: createLogger("error", (l) => lines.push(l)),
      }),
    );
    await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST" });
    await vi.waitFor(() =>
      expect(lines).toEqual(["error onShutdown failed: boom"]),
    );
  });

  it("logs a server error through the logger", async () => {
    const port = await freePort();
    const lines: string[] = [];
    open.push(
      await startServer({
        port,
        version: "1",
        onShutdown: () => {},
        ...noHook,
        log: createLogger("error", (l) => lines.push(l)),
      }),
    );
    (created.at(-1) as Server).emit("error", new Error("runtime"));
    expect(lines).toEqual(["error server error: runtime"]);
  });

  it("POST /api/status returns 405", async () => {
    const { base } = await setup();
    const res = await fetch(`${base}/api/status`, { method: "POST" });
    expect(res.status).toBe(405);
    expect(await res.json()).toEqual({ error: expect.any(String) });
  });
});

describe("POST /api/hook", () => {
  const valid = { kind: "session.prompt", sessionId: "s1", cwd: "/w/a" };
  async function hookSetup(onHook = vi.fn()) {
    const port = await freePort();
    const onHookSent = vi.fn();
    open.push(
      await startServer({
        port,
        version: "1",
        onShutdown: () => {},
        log: quiet,
        ...noUsage,
        onHook,
        onHookSent,
        onAssign: noHook.onAssign,
        onSave: noHook.onSave,
        onDelete: noHook.onDelete,
        onIgnore: noHook.onIgnore,
      }),
    );
    const post = (body: string, headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${port}/api/hook`, {
        method: "POST",
        body,
        headers,
      });
    return { port, onHook, onHookSent, post };
  }

  it("stores one event and returns 204 with no body", async () => {
    const before = Date.now();
    const { post, onHook, onHookSent } = await hookSetup();
    const res = await post(JSON.stringify({ ...valid, extra: 1 }));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(onHook).toHaveBeenCalledTimes(1);
    const e = onHook.mock.calls[0][0];
    expect(e).toEqual({
      kind: "session.prompt",
      itemId: "s1",
      path: "/w/a",
      repo: null,
      branch: null,
      payload: {},
      dedupKey: null,
      time: expect.any(Number),
    });
    expect(e.time).toBeGreaterThanOrEqual(before);
    expect(e.time).toBeLessThanOrEqual(Date.now());
    await vi.waitFor(() => expect(onHookSent).toHaveBeenCalledWith("/w/a"));
  });

  it("stores two events for two identical posts", async () => {
    const { post, onHook } = await hookSetup();
    await post(JSON.stringify(valid));
    await post(JSON.stringify(valid));
    expect(onHook).toHaveBeenCalledTimes(2);
  });

  it.each([
    "session.started",
    "session.stopped",
    "session.prompt",
    "session.idle",
    "session.waiting",
  ])("accepts kind %s", async (kind) => {
    const { post } = await hookSetup();
    expect((await post(JSON.stringify({ ...valid, kind }))).status).toBe(204);
  });

  it.each([
    ["session.message", { ...valid, kind: "session.message" }],
    ["pr kind", { ...valid, kind: "pr.updated" }],
    ["missing kind", { sessionId: "s", cwd: "/a" }],
    ["missing sessionId", { kind: "session.idle", cwd: "/a" }],
    ["empty sessionId", { ...valid, sessionId: "" }],
    ["number sessionId", { ...valid, sessionId: 1 }],
    ["missing cwd", { kind: "session.idle", sessionId: "s" }],
    ["empty cwd", { ...valid, cwd: "" }],
    ["null cwd", { ...valid, cwd: null }],
  ])("returns 400 for %s", async (_n, body) => {
    const { post, onHook, onHookSent } = await hookSetup();
    const res = await post(JSON.stringify(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(onHook).not.toHaveBeenCalled();
    expect(onHookSent).not.toHaveBeenCalled();
  });

  it.each(["{bad", "", "[]", '"x"', "null", "5"])(
    "returns 400 for body %j",
    async (body) => {
      const { post } = await hookSetup();
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: expect.any(String) });
    },
  );

  it("returns 405 for other methods", async () => {
    const { port } = await hookSetup();
    for (const method of ["GET", "PUT", "DELETE"]) {
      const res = await fetch(`http://127.0.0.1:${port}/api/hook`, { method });
      expect(res.status).toBe(405);
    }
  });

  it("returns 413 above 64 KB and stops reading", async () => {
    const { port, onHook } = await hookSetup();
    const { request } = await import("node:http");
    const result = await new Promise<{ status: number; sent: number }>(
      (resolve, reject) => {
        let sent = 0;
        const req = request(
          {
            host: "127.0.0.1",
            port,
            method: "POST",
            path: "/api/hook",
            headers: { "content-type": "application/json" },
          },
          (res) => {
            res.resume();
            res.on("end", () => resolve({ status: res.statusCode ?? 0, sent }));
          },
        );
        req.on("error", () => {});
        const chunk = Buffer.alloc(16 * 1024, 0x61);
        const write = () => {
          if (req.destroyed || sent >= 50) return req.end();
          sent++;
          req.write(chunk, () => setTimeout(write, 1));
        };
        write();
        setTimeout(() => reject(new Error("timeout")), 4000);
      },
    );
    expect(result.status).toBe(413);
    expect(result.sent).toBeLessThan(50);
    expect(onHook).not.toHaveBeenCalled();
  });

  it("accepts a body of exactly 64 KB", async () => {
    const { post } = await hookSetup();
    const base = JSON.stringify({ ...valid, pad: "" });
    const pad = "a".repeat(64 * 1024 - Buffer.byteLength(base));
    const body = JSON.stringify({ ...valid, pad });
    expect(Buffer.byteLength(body)).toBe(64 * 1024);
    expect((await post(body)).status).toBe(204);
  });

  it("checks Host and Origin", async () => {
    const { port, onHook } = await hookSetup();
    const bad = await raw(port, { Host: "evil.com" }, "POST", "/api/hook");
    expect(bad.status).toBe(403);
    const origin = await raw(
      port,
      { Host: `127.0.0.1:${port}`, Origin: "http://evil.com" },
      "POST",
      "/api/hook",
    );
    expect(origin.status).toBe(403);
    expect(onHook).not.toHaveBeenCalled();
  });

  it("returns 500 and skips onHookSent when onHook throws", async () => {
    const { post, onHookSent } = await hookSetup(
      vi.fn(() => {
        throw new Error("db");
      }),
    );
    expect((await post(JSON.stringify(valid))).status).toBe(500);
    expect(onHookSent).not.toHaveBeenCalled();
  });
});

describe("GET /api/usage", () => {
  const HOUR = 3_600_000;
  const dir = mkdtempSync(join(tmpdir(), "holk-api-usage-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const stores: Store[] = [];
  afterEach(() => {
    while (stores.length) stores.pop()?.close();
  });
  let n = 0;

  const config = (projectId = "p1"): Config => ({
    port: 1,
    logLevel: "info",
    activeGapMinutes: 5,
    mascot: true,
    prices: {},
    clients: [{ id: "c1", name: "C1", ticketRegex: "[A-Z]+-\\d+" }],
    projects: [
      {
        id: projectId,
        clientId: "c1",
        name: "P",
        paths: [{ path: "/work/a" }],
      },
    ],
    ignoredPaths: [],
  });

  async function usageSetup() {
    const store = openStore(join(dir, `s${n++}.db`));
    stores.push(store);
    const current = { config: config() };
    const lines: string[] = [];
    const srv = await startServer({
      ...noHook,
      port: 0,
      version: "1",
      onShutdown: () => {},
      log: createLogger("warn", (l) => lines.push(l)),
      store,
      getConfig: () => current.config,
    });
    open.push(srv);
    const add = (time: number, input = 1) =>
      store.append({
        kind: "session.message",
        time,
        itemId: "s1",
        path: "/work/a",
        repo: null,
        branch: "feat/AB-1",
        dedupKey: `${time}-${input}`,
        payload: {
          model: "m",
          input,
          output: 0,
          cacheWrite: 0,
          cacheRead: 0,
        },
      });
    const get = async (query = "") => {
      const res = await fetch(`http://127.0.0.1:${srv.port}/api/usage${query}`);
      return { status: res.status, body: await res.json() };
    };
    return { port: srv.port, store, current, lines, add, get };
  }

  it("returns 200 with rows grouped by project by default", async () => {
    const { add, get } = await usageSetup();
    add(Date.now() - 1000, 7);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      rows: [
        {
          clientId: "c1",
          projectId: "p1",
          input: 7,
          output: 0,
          cacheWrite: 0,
          cacheRead: 0,
          cost: null,
          unpricedModels: ["m"],
          activeMs: 0,
        },
      ],
    });
  });

  it("accepts groupBy client, project and ticket; else 400", async () => {
    const { add, get } = await usageSetup();
    add(Date.now() - 1000);
    const keys = async (groupBy: string) => {
      const res = await get(`?groupBy=${groupBy}`);
      expect(res.status).toBe(200);
      const [row] = (res.body as { rows: Record<string, unknown>[] }).rows;
      return ["clientId", "projectId", "ticket"].map((k) => row?.[k]);
    };
    expect(await keys("client")).toEqual(["c1", undefined, undefined]);
    expect(await keys("project")).toEqual(["c1", "p1", undefined]);
    expect(await keys("ticket")).toEqual(["c1", "p1", "AB-1"]);
    for (const bad of ["day", "", "Project"]) {
      const res = await get(`?groupBy=${bad}`);
      expect(res).toEqual({ status: 400, body: { error: expect.any(String) } });
    }
  });

  it("uses [from, to); to defaults to now, from to to - 24h", async () => {
    const { add, get } = await usageSetup();
    const now = Date.now();
    add(now - 25 * HOUR, 1);
    add(now - 23 * HOUR, 2);
    add(now - 1000, 4);
    add(now + HOUR, 8);
    const input = async (query = "") => {
      const res = await get(query);
      expect(res.status).toBe(200);
      const { rows } = res.body as { rows: { input: number }[] };
      return rows[0]?.input;
    };
    expect(await input()).toBe(6);
    // from alone moves only the start; to stays now.
    expect(await input(`?from=${now - 26 * HOUR}`)).toBe(7);
    // to alone: from is to - 24h.
    expect(await input(`?to=${now - 2 * HOUR}`)).toBe(3);
    // from is inclusive, to is exclusive.
    expect(await input(`?from=${now - 23 * HOUR}&to=${now - 1000}`)).toBe(2);
  });

  it.each([
    "from=abc",
    "to=abc",
    "from=",
    "to=",
    "from=-1",
    "to=-1",
    "from=1.5",
    "to=1e3",
    "from=0x10",
    "to=99999999999999999999",
    "from=2000&to=1000",
  ])("returns 400 for %s", async (query) => {
    const { get } = await usageSetup();
    const res = await get(`?${query}`);
    expect(res).toEqual({ status: 400, body: { error: expect.any(String) } });
  });

  it.each([
    "from=abc&from=0&to=1",
    "from=0&from=0&to=1",
    "to=1&to=2&from=0",
    "groupBy=day&groupBy=client",
  ])("returns 400 for a repeated parameter: %s", async (query) => {
    const { get } = await usageSetup();
    const res = await get(`?${query}`);
    expect(res).toEqual({ status: 400, body: { error: expect.any(String) } });
  });

  it("accepts a range of 32 days and rejects 1 ms more", async () => {
    const { get } = await usageSetup();
    const days32 = 32 * 24 * HOUR;
    expect((await get(`?from=0&to=${days32}`)).status).toBe(200);
    expect(await get(`?from=0&to=${days32 + 1}`)).toEqual({
      status: 400,
      body: { error: expect.any(String) },
    });
  });

  it("returns no rows when from equals to", async () => {
    const { add, get } = await usageSetup();
    add(999, 1);
    add(1000, 2);
    add(1001, 4);
    expect(await get("?from=1000&to=1000")).toEqual({
      status: 200,
      body: { rows: [] },
    });
  });

  it("gives 405 for other methods and keeps the Host and Origin checks", async () => {
    const { port } = await usageSetup();
    const Host = `127.0.0.1:${port}`;
    for (const method of ["POST", "PUT", "DELETE"]) {
      const res = await raw(port, { Host }, method, "/api/usage");
      expect(res.status).toBe(405);
      expect(JSON.parse(res.body)).toEqual({ error: expect.any(String) });
    }
    const foreign: Record<string, string>[] = [
      { Host: "evil.com" },
      { Host, Origin: "http://evil.com" },
    ];
    for (const headers of foreign) {
      expect((await raw(port, headers, "GET", "/api/usage")).status).toBe(403);
    }
  });

  it("shows a config change in the next request", async () => {
    const { add, get, current } = await usageSetup();
    add(Date.now() - 1000);
    expect((await get()).body).toMatchObject({ rows: [{ projectId: "p1" }] });
    current.config = config("p2");
    expect((await get()).body).toMatchObject({ rows: [{ projectId: "p2" }] });
  });

  it("returns 500, logs and keeps running when the rollup fails", async () => {
    const { get, store, lines } = await usageSetup();
    const messages = store.messages;
    store.messages = () => {
      throw new Error("db boom");
    };
    expect(await get()).toEqual({
      status: 500,
      body: { error: "Internal error" },
    });
    expect(lines).toEqual(["error usage failed: db boom"]);
    store.messages = messages;
    expect((await get()).status).toBe(200);
  });

  it("gives ticket null and logs a warning for a slow ticketRegex", async () => {
    const { store, get, current, lines } = await usageSetup();
    const slow = config();
    slow.clients = [{ id: "c1", name: "C1", ticketRegex: "([A-Z]+-?)+\\d+$" }];
    current.config = slow;
    store.append({
      kind: "session.message",
      time: Date.now() - 1000,
      itemId: "s1",
      path: "/work/a",
      repo: null,
      branch: `${"A".repeat(27)}!`,
      dedupKey: "slow",
      payload: {
        model: "m",
        input: 7,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
      },
    });
    const res = await get("?groupBy=ticket");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ rows: [{ ticket: null, input: 7 }] });
    expect(lines).toEqual([
      'warn ticketRegex of client "C1" took over 100 ms and is off until restart',
    ]);
  });
});

describe("GET /api/sessions", () => {
  const HOUR = 3_600_000;
  const NOW = 1_800_000_000_000;
  const dir = mkdtempSync(join(tmpdir(), "holk-api-sessions-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const stores: Store[] = [];
  afterEach(() => {
    while (stores.length) stores.pop()?.close();
  });
  let n = 0;

  const config: Config = {
    port: 1,
    logLevel: "info",
    activeGapMinutes: 5,
    mascot: true,
    prices: { m: { input: 1, output: 0, cacheWrite: 0, cacheRead: 0 } },
    clients: [
      { id: "c1", name: "C1", ticketRegex: "[A-Z]+-\\d+" },
      { id: "c2", name: "C2", ticketRegex: "feat" },
    ],
    projects: [
      { id: "p1", clientId: "c1", name: "P1", paths: [{ path: "/work/a" }] },
      { id: "p2", clientId: "c1", name: "P2", paths: [{ path: "/work/b" }] },
      { id: "p3", clientId: "c2", name: "P3", paths: [{ path: "/work/c" }] },
    ],
    ignoredPaths: ["/ign"],
  };

  type Extra = {
    id?: string;
    path?: string;
    branch?: string | null;
    input?: number;
  };

  async function sessionsSetup() {
    const store = openStore(join(dir, `s${n++}.db`));
    stores.push(store);
    const clock = { now: NOW };
    const lines: string[] = [];
    const srv = await startServer({
      ...noHook,
      port: 0,
      version: "1",
      onShutdown: () => {},
      log: createLogger("warn", (l) => lines.push(l)),
      store,
      getConfig: () => config,
      now: () => clock.now,
    });
    open.push(srv);
    let key = 0;
    const msg = (time: number, x: Extra = {}) =>
      store.append({
        kind: "session.message",
        time,
        itemId: x.id ?? "s1",
        path: x.path ?? "/work/a",
        repo: null,
        branch: x.branch === undefined ? "feat/AB-1" : x.branch,
        dedupKey: `k${key++}`,
        payload: {
          model: "m",
          input: x.input ?? 1,
          output: 0,
          cacheWrite: 0,
          cacheRead: 0,
        },
      });
    const hook = (kind: HookKind, time: number, x: Extra = {}) =>
      store.append({
        kind,
        time,
        itemId: x.id ?? "s1",
        path: x.path ?? "/work/a",
        repo: null,
        branch: null,
        dedupKey: null,
        payload: {},
      });
    const get = async (query = "") => {
      const res = await fetch(
        `http://127.0.0.1:${srv.port}/api/sessions${query}`,
      );
      return { status: res.status, body: await res.json() };
    };
    const sessions = async (query = "") => {
      const res = await get(query);
      expect(res.status).toBe(200);
      return (res.body as { sessions: Record<string, unknown>[] }).sessions;
    };
    return { port: srv.port, store, clock, lines, msg, hook, get, sessions };
  }

  it("gives ticket null and logs a warning for a slow ticketRegex", async () => {
    const { msg, sessions, lines } = await sessionsSetup();
    const p1 = config.projects[0] as Config["projects"][number];
    p1.ticketRegex = "([A-Z]+-?)+\\d+$|SESSIONS";
    msg(NOW - 1000, { branch: `${"A".repeat(27)}!` });
    try {
      expect(await sessions()).toMatchObject([{ ticket: null }]);
    } finally {
      delete p1.ticketRegex;
    }
    expect(lines).toEqual([
      'warn ticketRegex of project "P1" took over 100 ms and is off until restart',
    ]);
  });

  it("returns 200 with an empty list when there are no events", async () => {
    const { get } = await sessionsSetup();
    expect(await get()).toEqual({ status: 200, body: { sessions: [] } });
  });

  it.each([
    "from=abc",
    "to=",
    "from=2000&to=1000",
    `from=0&to=${32 * 24 * HOUR + 1}`,
    "from=0&from=0&to=1",
    "to=1&to=2&from=0",
  ])("returns 400 for %s", async (query) => {
    const { get } = await sessionsSetup();
    const res = await get(`?${query}`);
    expect(res).toEqual({ status: 400, body: { error: expect.any(String) } });
  });

  it("gives 405 for other methods", async () => {
    const { port } = await sessionsSetup();
    for (const method of ["POST", "PUT", "DELETE"]) {
      const res = await raw(
        port,
        { Host: `127.0.0.1:${port}` },
        method,
        "/api/sessions",
      );
      expect(res.status).toBe(405);
    }
  });

  it("does not list a session with only ignored events", async () => {
    const { msg, hook, sessions } = await sessionsSetup();
    msg(NOW - 2000, { path: "/ign/sub" });
    hook("session.prompt", NOW - 1000, { path: "/ign" });
    hook("session.started", NOW - 1000, { id: "s2", path: "/ign" });
    expect(await sessions()).toEqual([]);
  });

  it("counts only the events that are not ignored in a mixed session", async () => {
    const { msg, hook, sessions } = await sessionsSetup();
    msg(NOW - 4000, { input: 10, path: "/ign", branch: "feat/XY-9" });
    msg(NOW - 3000);
    msg(NOW - 2000, { input: 10, path: "/ign", branch: "feat/XY-9" });
    hook("session.stopped", NOW - 1000, { path: "/ign" });
    expect(await sessions()).toMatchObject([
      {
        // The state comes from the latest hook event, ignored or not.
        state: "ended",
        path: "/work/a",
        ticket: "AB-1",
        firstTime: NOW - 3000,
        lastTime: NOW - 3000,
        input: 1,
        activeMs: 1000,
      },
    ]);
  });

  it("lists each session with any event in [from, to), newest lastTime first", async () => {
    const { msg, hook, sessions } = await sessionsSetup();
    msg(999, { id: "before" });
    msg(1000, { id: "message" });
    msg(1500, { id: "message" });
    hook("session.prompt", 1800, { id: "hook" });
    hook("session.started", 2000, { id: "at-to" });
    const list = await sessions("?from=1000&to=2000");
    expect(list.map((s) => [s.id, s.firstTime, s.lastTime])).toEqual([
      ["hook", 1800, 1800],
      ["message", 1000, 1500],
    ]);
  });

  it("takes firstTime and lastTime from events in the range only", async () => {
    const { msg, hook, sessions } = await sessionsSetup();
    msg(500);
    hook("session.prompt", 1100);
    msg(1200);
    hook("session.idle", 1300);
    msg(2500);
    const list = await sessions("?from=1000&to=2000");
    expect(list.map((s) => [s.firstTime, s.lastTime])).toEqual([[1100, 1300]]);
  });

  it("takes path from the latest event and branch from the latest event with a branch", async () => {
    const { msg, hook, sessions } = await sessionsSetup();
    msg(1000, { path: "/work/a", branch: "feat/AB-1" });
    msg(1100, { path: "/work/a", branch: "feat/AB-2" });
    hook("session.idle", 1200, { path: "/work/b" });
    hook("session.started", 1300, { id: "bare", path: "/elsewhere" });
    const list = await sessions("?from=0&to=2000");
    expect(
      list.map(({ id, path, branch, clientId, projectId, ticket }) => ({
        id,
        path,
        branch,
        clientId,
        projectId,
        ticket,
      })),
    ).toEqual([
      {
        id: "bare",
        path: "/elsewhere",
        branch: null,
        clientId: null,
        projectId: null,
        ticket: null,
      },
      {
        id: "s1",
        path: "/work/b",
        branch: "feat/AB-2",
        clientId: "c1",
        projectId: "p2",
        ticket: "AB-2",
      },
    ]);
  });

  it.each([
    ["no project", "/elsewhere", null],
    ["a project with another ticketRegex", "/work/c", "p3"],
  ])(
    "takes ticket from the branch's project when the later path is in %s",
    async (_, path, projectId) => {
      const { msg, hook, sessions } = await sessionsSetup();
      msg(1000);
      hook("session.idle", 1100, { path });
      const list = await sessions("?from=0&to=2000");
      expect(list).toMatchObject([
        { path, projectId, branch: "feat/AB-1", ticket: "AB-1" },
      ]);
      expect(list[0]).not.toHaveProperty("branchPath");
    },
  );

  it("totals only the range, per session", async () => {
    const { msg, sessions } = await sessionsSetup();
    msg(NOW - 2 * HOUR - 60_000, { input: 100 });
    msg(NOW - 2 * HOUR + 60_000, { input: 2_000_000 });
    msg(NOW - 2 * HOUR + 180_000, { input: 1_000_000 });
    msg(NOW - HOUR, { id: "s2", input: 5 });
    const list = await sessions(`?from=${NOW - 2 * HOUR}&to=${NOW}`);
    const totals = list.map((s) => ({
      id: s.id,
      input: s.input,
      output: s.output,
      cacheWrite: s.cacheWrite,
      cacheRead: s.cacheRead,
      cost: s.cost,
      unpricedModels: s.unpricedModels,
      activeMs: s.activeMs,
    }));
    const zero = { output: 0, cacheWrite: 0, cacheRead: 0, unpricedModels: [] };
    expect(totals).toEqual([
      { id: "s2", ...zero, input: 5, cost: 0.000005, activeMs: 0 },
      // 60 s of the interval that starts before `from`, plus 120 s.
      { id: "s1", ...zero, input: 3_000_000, cost: 3, activeMs: 180_000 },
    ]);
  });

  it("gives zero totals to a session with hook events only", async () => {
    const { hook, sessions } = await sessionsSetup();
    hook("session.prompt", NOW - 1000);
    expect(await sessions()).toMatchObject([
      {
        input: 0,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
        cost: null,
        unpricedModels: [],
        activeMs: 0,
      },
    ]);
  });

  it.each([
    ["session.started", "idle"],
    ["session.idle", "idle"],
    ["session.prompt", "running"],
    ["session.waiting", "waiting"],
    ["session.stopped", "ended"],
  ] as const)("gives %s the state %s", async (kind, state) => {
    const { msg, hook, sessions } = await sessionsSetup();
    const older =
      kind === "session.prompt" ? "session.stopped" : "session.prompt";
    hook(older, NOW - 3000);
    hook(kind, NOW - 2000);
    msg(NOW - 1000);
    expect(await sessions()).toMatchObject([{ state }]);
  });

  it("gives unknown to a session with no hook event", async () => {
    const { msg, sessions } = await sessionsSetup();
    msg(NOW - 1000);
    expect(await sessions()).toMatchObject([{ state: "unknown" }]);
  });

  it("takes state from the latest hook at any time, outside the range too", async () => {
    const { msg, hook, sessions } = await sessionsSetup();
    msg(NOW - 3000);
    hook("session.waiting", NOW - 1000);
    const query = `?from=${NOW - HOUR}&to=${NOW - 2000}`;
    expect(await sessions(query)).toMatchObject([
      { state: "waiting", lastTime: NOW - 3000 },
    ]);
  });

  it("gets the state of a hook in the range when the messages are old", async () => {
    const { msg, hook, sessions } = await sessionsSetup();
    msg(NOW - 48 * HOUR);
    hook("session.prompt", NOW - 1000);
    expect(await sessions()).toMatchObject([{ state: "running" }]);
  });

  it("gives ended when the latest event of any kind is over 4 hours old", async () => {
    const { msg, hook, clock, sessions } = await sessionsSetup();
    hook("session.prompt", NOW - 1000);
    hook("session.prompt", NOW - 1000, { id: "s2" });
    // A newer message keeps s2 alive.
    msg(NOW, { id: "s2" });
    const states = async () =>
      Object.fromEntries(
        (await sessions(`?from=${NOW - HOUR}&to=${NOW + 1}`)).map((s) => [
          s.id,
          s.state,
        ]),
      );
    clock.now = NOW - 1000 + 4 * HOUR;
    expect(await states()).toEqual({ s1: "running", s2: "running" });
    clock.now += 1;
    expect(await states()).toEqual({ s1: "ended", s2: "running" });
  });

  it("counts an event after the range for the 4-hour rule", async () => {
    const { msg, hook, sessions } = await sessionsSetup();
    hook("session.prompt", NOW - 6 * HOUR);
    msg(NOW - 1000);
    const query = `?from=${NOW - 24 * HOUR}&to=${NOW - 5 * HOUR}`;
    expect(await sessions(query)).toMatchObject([{ state: "running" }]);
  });

  it("uses the clock for the default to", async () => {
    const { msg, clock, sessions } = await sessionsSetup();
    msg(5000);
    clock.now = 6000;
    expect((await sessions()).map((s) => s.id)).toEqual(["s1"]);
    clock.now = 5000;
    expect(await sessions()).toEqual([]);
  });
});

describe("GET /api/config", () => {
  const full: Config = {
    port: 1,
    logLevel: "info",
    activeGapMinutes: 5,
    mascot: false,
    prices: { m: { input: 1, output: 0, cacheWrite: 0, cacheRead: 0 } },
    clients: [
      {
        id: "c1",
        name: "C1",
        color: "#111111",
        ticketRegex: "AB-\\d+",
        connections: [
          { id: "n1", provider: "azure-devops", organization: "org" },
        ],
      },
    ],
    projects: [
      {
        id: "p1",
        clientId: "c1",
        name: "P1",
        color: "#222222",
        ticketRegex: "CD-\\d+",
        pollSeconds: 60,
        paths: [{ path: "/work/a", connectionId: "n1", repo: "pr/repo" }],
      },
    ],
    ignoredPaths: [],
  };
  const expected = {
    mascot: false,
    ignoredPaths: [],
    clients: [
      {
        ...full.clients[0],
        connections: [
          {
            id: "n1",
            provider: "azure-devops",
            organization: "org",
            tokenState: "unchecked",
          },
        ],
      },
    ],
    projects: full.projects,
  };

  async function configSetup(
    config = full,
    tokenStates = new Map<string, TokenState>(),
  ) {
    const srv = await startServer({
      ...noHook,
      tokenStates,
      port: 0,
      version: "1",
      onShutdown: () => {},
      log: quiet,
      getConfig: () => config,
    });
    open.push(srv);
    const get = async () => {
      const res = await fetch(`http://127.0.0.1:${srv.port}/api/config`);
      return { status: res.status, body: await res.json() };
    };
    return { port: srv.port, get };
  }

  it("returns mascot, clients and projects with a tokenState per connection", async () => {
    const { get } = await configSetup();
    expect(await get()).toStrictEqual({ status: 200, body: expected });
  });

  it("returns ignoredPaths", async () => {
    const { get } = await configSetup({ ...full, ignoredPaths: ["/home/x"] });
    expect((await get()).body.ignoredPaths).toEqual(["/home/x"]);
  });

  it("does not return an ignoredPaths entry that is not absolute", async () => {
    const { get } = await configSetup({
      ...full,
      ignoredPaths: ["~/x", "rel", "", "/home/x"],
    });
    expect((await get()).body.ignoredPaths).toEqual(["/home/x"]);
  });

  it("reads the token state of each connection from daemon memory", async () => {
    const tokenStates = new Map<string, TokenState>();
    const { get } = await configSetup(full, tokenStates);
    const state = async () =>
      (await get()).body.clients[0].connections[0].tokenState;
    expect(await state()).toBe("unchecked");
    tokenStates.set("n1", "refused");
    expect(await state()).toBe("refused");
  });

  it("gives empty lists for an empty config", async () => {
    const { get } = await configSetup({
      ...full,
      mascot: true,
      clients: [],
      projects: [],
    });
    expect(await get()).toStrictEqual({
      status: 200,
      body: { mascot: true, clients: [], projects: [], ignoredPaths: [] },
    });
  });

  it("drops keys that a hand edit added inside an entry", async () => {
    const dirty = structuredClone(full) as Config;
    const [client] = dirty.clients;
    const [project] = dirty.projects;
    for (const entry of [
      client,
      client?.connections?.[0],
      project,
      project?.paths?.[0],
    ]) {
      Object.assign(entry as object, { token: "secret", extra: 1 });
    }
    const { get } = await configSetup(dirty);
    expect(await get()).toStrictEqual({ status: 200, body: expected });
  });

  it("gives 405 for other methods and keeps the Host and Origin checks", async () => {
    const { port } = await configSetup();
    const Host = `127.0.0.1:${port}`;
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      const res = await raw(port, { Host }, method, "/api/config");
      expect(res.status).toBe(405);
      expect(JSON.parse(res.body)).toEqual({ error: expect.any(String) });
    }
    const foreign: Record<string, string>[] = [
      { Host: "evil.com" },
      { Host, Origin: "http://evil.com" },
    ];
    for (const headers of foreign) {
      expect((await raw(port, headers, "GET", "/api/config")).status).toBe(403);
    }
  });
});

describe("POST /api/assign", () => {
  it.each([
    ["/w//a", "/w/a"],
    ["/w/./a", "/w/a"],
    ["/w/b/../a", "/w/a"],
    ["//", "/"],
  ])("normalizes the path %s", async (path, normalized) => {
    const port = await freePort();
    const onAssign = vi.fn(async (p: string, _projectId: string) =>
      noHook.onAssign(p),
    );
    open.push(
      await startServer({
        port,
        version: "1",
        onShutdown: () => {},
        log: quiet,
        ...noHook,
        onAssign,
      }),
    );
    const res = await fetch(`http://127.0.0.1:${port}/api/assign`, {
      method: "POST",
      body: JSON.stringify({ path, projectId: "p1" }),
    });
    expect(await res.json()).toMatchObject({
      path: normalized,
      projectId: "p1",
    });
    expect(onAssign).toHaveBeenCalledWith(normalized, "p1");
  });
});

describe("GET /api/news and POST /api/read", () => {
  const dir = mkdtempSync(join(tmpdir(), "holk-api-news-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const stores: Store[] = [];
  afterEach(() => {
    while (stores.length) stores.pop()?.close();
  });
  let n = 0;

  const config = (projectId: string) =>
    ({
      clients: [{ id: "c1", connections: [{ id: "n1", organization: "org" }] }],
      projects: [
        {
          id: projectId,
          clientId: "c1",
          paths: [{ path: "/w", connectionId: "n1", repo: "p/r" }],
        },
      ],
    }) as unknown as Config;

  async function newsSetup() {
    const store = openStore(join(dir, `${n++}.db`));
    stores.push(store);
    const current = { config: config("p1"), failed: [] as string[] };
    const lines: string[] = [];
    const srv = await startServer({
      ...noHook,
      port: 0,
      version: "1",
      onShutdown: () => {},
      log: createLogger("warn", (l) => lines.push(l)),
      store,
      getConfig: () => current.config,
      failedRepos: () => current.failed,
    });
    open.push(srv);
    const add = () =>
      store.append({
        kind: "pr.comment",
        time: Date.now(),
        itemId: "1",
        path: null,
        repo: "org/p/r",
        branch: null,
        dedupKey: "k",
        payload: {
          title: "t",
          author: "a",
          url: "u",
          forMe: true,
          excerpt: "e",
        },
      });
    const url = `http://127.0.0.1:${srv.port}/api`;
    const get = async () => {
      const res = await fetch(`${url}/news`);
      return { status: res.status, body: await res.json() };
    };
    const read = async (body: string) => {
      const res = await fetch(`${url}/read`, { method: "POST", body });
      return { status: res.status, text: await res.text() };
    };
    return { port: srv.port, store, current, lines, add, get, read };
  }

  it("returns empty items and the failed repos of the poller", async () => {
    const { get, current } = await newsSetup();
    current.failed = ["org/p/x"];
    expect(await get()).toEqual({
      status: 200,
      body: { items: [], failedRepos: ["org/p/x"] },
    });
  });

  it("returns items and applies a config change on the next read", async () => {
    const { add, get, current } = await newsSetup();
    add();
    const first = (await get()).body.items;
    expect(first).toMatchObject([{ id: "1", projectId: "p1" }]);
    current.config = config("p2");
    expect((await get()).body.items).toMatchObject([{ projectId: "p2" }]);
  });

  it("marks an item read with 204, also again and for an unknown id", async () => {
    const { add, get, read } = await newsSetup();
    add();
    for (const id of ["1", "1", "999"]) {
      expect(await read(JSON.stringify({ id }))).toEqual({
        status: 204,
        text: "",
      });
    }
    expect((await get()).body.items).toMatchObject([{ read: true }]);
  });

  it.each(["{", "[]", "null", '"1"', "{}", '{"id":1}', '{"id":""}'])(
    "gives 400 for the body %s",
    async (body) => {
      const { read } = await newsSetup();
      const res = await read(body);
      expect(res.status).toBe(400);
      expect(JSON.parse(res.text)).toEqual({ error: expect.any(String) });
    },
  );

  it("gives 413 for a body over 64 KB", async () => {
    const { read } = await newsSetup();
    const res = await read(JSON.stringify({ id: "x".repeat(64 * 1024) }));
    expect(res.status).toBe(413);
  });

  it("gives 405 for a wrong method and 403 for a wrong Host or Origin", async () => {
    const { port } = await newsSetup();
    const Host = `127.0.0.1:${port}`;
    for (const [method, path] of [
      ["POST", "/api/news"],
      ["GET", "/api/read"],
    ] as const) {
      expect((await raw(port, { Host }, method, path)).status).toBe(405);
      for (const headers of [
        { Host: "evil.com" },
        { Host, Origin: "http://evil.com" },
      ] as Record<string, string>[]) {
        expect((await raw(port, headers, method, path)).status).toBe(403);
      }
    }
  });

  it("gives 500 and a log line for a store error", async () => {
    const { get, read, store, lines } = await newsSetup();
    const fail = () => {
      throw new Error("disk gone");
    };
    store.news = fail;
    store.markRead = fail;
    const error = { error: "Internal error" };
    expect(await get()).toEqual({ status: 500, body: error });
    const res = await read('{"id":"1"}');
    expect([res.status, JSON.parse(res.text)]).toEqual([500, error]);
    expect(lines.filter((l) => l.includes("disk gone"))).toHaveLength(2);
  });
});
