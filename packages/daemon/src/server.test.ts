import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "./log.js";
import { startServer } from "./server.js";

const quiet = createLogger("error", () => {});
const noHook = { onHook: () => {}, onHookSent: () => {} };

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
        onHook,
        onHookSent,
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
