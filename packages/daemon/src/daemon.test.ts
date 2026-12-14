import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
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
const { startDaemon } = await import("./daemon.js");
type Daemon = Awaited<ReturnType<typeof startDaemon>>;

const running: Daemon[] = [];
afterEach(async () => {
  spy.closeThrows = false;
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
