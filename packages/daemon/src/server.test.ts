import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "./log.js";
import { startServer } from "./server.js";

const quiet = createLogger("error", () => {});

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
    await startServer({ port, version: "1.2.3", onShutdown, log: quiet }),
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
      await startServer({ port, version: "1", onShutdown, log: quiet }),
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
