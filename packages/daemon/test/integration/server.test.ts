import { request } from "node:http";
import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import type { Config } from "../../src/config.js";
import { createLogger } from "../../src/log.js";
import { startServer } from "../../src/server.js";
import type { Store } from "../../src/store.js";

const lines: string[] = [];
const log = createLogger("error", (l) => lines.push(l));
// Options that these tests never reach.
const unused = {
  store: {} as Store,
  getConfig: () => ({}) as Config,
  onHook: () => {},
  onHookSent: () => {},
  onAssign: async () => "",
};

type R = { status: number; body: string };
const call = (
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
): Promise<R> =>
  new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, method, path, headers, agent: false },
      (res) => {
        let body = "";
        res.on("data", (c) => {
          body += c;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });

async function withServer(
  onShutdown: () => void,
  fn: (port: number) => Promise<void>,
) {
  const s = await startServer({
    ...unused,
    port: 0,
    version: "9.9.9",
    onShutdown,
    log,
  });
  try {
    await fn(s.port);
  } finally {
    await s.close();
  }
}

it("end to end: all criteria on a bound port 0", async () => {
  const onShutdown = vi.fn();
  await withServer(onShutdown, async (p) => {
    const h = { host: `127.0.0.1:${p}` };
    expect(p).toBeGreaterThan(0);
    const bad = await call(p, "GET", "/api/status", { host: "evil.com" });
    expect(bad.status).toBe(403);
    expect(JSON.parse(bad.body)).toEqual({ error: expect.any(String) });
    // Host with the wrong port is refused.
    expect((await call(p, "GET", "/", { host: "127.0.0.1:1" })).status).toBe(
      403,
    );
    expect((await call(p, "GET", "/", { host: `localhost:${p}` })).status).toBe(
      200,
    );
    const badO = await call(p, "GET", "/", { ...h, origin: "http://evil.com" });
    expect(badO.status).toBe(403);
    expect(JSON.parse(badO.body)).toEqual({ error: expect.any(String) });
    expect(
      (await call(p, "GET", "/", { ...h, origin: `http://localhost:${p}` }))
        .status,
    ).toBe(200);
    const st = await call(p, "GET", "/api/status", h);
    expect(st.status).toBe(200);
    expect(JSON.parse(st.body)).toEqual({ name: "holk", version: "9.9.9" });
    expect((await call(p, "POST", "/api/status", h)).status).toBe(405);
    const nf = await call(p, "GET", "/api/nope", h);
    expect(nf.status).toBe(404);
    expect(JSON.parse(nf.body)).toEqual({ error: expect.any(String) });
    const page = await call(p, "GET", "/", h);
    expect(page.body).toContain("Holk");
    expect(page.body).toContain("9.9.9");
    expect((await call(p, "GET", "/api/shutdown", h)).status).toBe(405);
    expect(onShutdown).not.toHaveBeenCalled();
    expect((await call(p, "POST", "/api/shutdown", h)).status).toBe(200);
    await vi.waitFor(() => expect(onShutdown).toHaveBeenCalledTimes(1));
  });
});

it("a throwing onShutdown still answers 200 and the server keeps serving", async () => {
  await withServer(
    () => {
      throw new Error("boom");
    },
    async (p) => {
      const h = { host: `127.0.0.1:${p}` };
      expect((await call(p, "POST", "/api/shutdown", h)).status).toBe(200);
      await vi.waitFor(() =>
        expect(lines).toContain("error onShutdown failed: boom"),
      );
      expect((await call(p, "GET", "/api/status", h)).status).toBe(200);
    },
  );
});

it("a busy port rejects with the port in the message", async () => {
  const blocker = createServer();
  await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
  const port = (blocker.address() as { port: number }).port;
  try {
    await expect(
      startServer({ ...unused, port, version: "1", onShutdown: () => {}, log }),
    ).rejects.toThrow(String(port));
  } finally {
    blocker.close();
  }
});
