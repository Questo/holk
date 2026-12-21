import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";

const closes = vi.hoisted(() => ({ opened: 0, closed: 0 }));
vi.mock("../../src/store.js", async (orig) => {
  const m = await orig<typeof import("../../src/store.js")>();
  return {
    ...m,
    openStore: (...a: Parameters<typeof m.openStore>) => {
      const s = m.openStore(...a);
      closes.opened++;
      const close = s.close.bind(s);
      s.close = () => {
        closes.closed++;
        close();
      };
      return s;
    },
  };
});
const { startDaemon } = await import("../../src/daemon.js");

afterEach(() => {
  closes.opened = 0;
  closes.closed = 0;
  vi.restoreAllMocks();
});

function setup(config: object | string, port = 0) {
  const dir = mkdtempSync(join(tmpdir(), "holk-int-"));
  const configPath = join(dir, "config.json");
  writeFileSync(
    configPath,
    typeof config === "string" ? config : JSON.stringify({ port, ...config }),
  );
  const logsDir = mkdtempSync(join(tmpdir(), "holk-int-logs-"));
  return {
    configPath,
    dbPath: join(dir, "holk.db"),
    version: "1.0.0",
    logsDir,
  };
}

async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return p;
}

it("invalid config: loader error, store never opened, port never bound", async () => {
  const port = await freePort();
  const o = setup({ port, logLevel: "loud" });
  await expect(startDaemon(o)).rejects.toThrow(/Invalid config/);
  expect(closes.opened).toBe(0);
  // Port is still free.
  const s = createServer();
  await new Promise<void>((r) => s.listen(port, "127.0.0.1", r));
  await new Promise((r) => s.close(r));
});

it("busy port: clear error and the store is closed", async () => {
  const blocker = createServer();
  await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
  const port = (blocker.address() as { port: number }).port;
  try {
    await expect(startDaemon(setup({}, port))).rejects.toThrow(/in use/);
    expect(closes.opened).toBe(1);
    expect(closes.closed).toBe(1);
  } finally {
    await new Promise((r) => blocker.close(r));
  }
});

it("database too new: clear error, no port bound", async () => {
  const port = await freePort();
  const o = setup({}, port);
  const db = new DatabaseSync(o.dbPath);
  db.exec("PRAGMA user_version=999");
  db.close();
  await expect(startDaemon(o)).rejects.toThrow(/newer/);
  const s = createServer();
  await new Promise<void>((r) => s.listen(port, "127.0.0.1", r));
  await new Promise((r) => s.close(r));
  // openStore threw itself, so it closed its own handle; the file stays unchanged.
  const check = new DatabaseSync(o.dbPath);
  const v = check.prepare("PRAGMA user_version").get() as {
    user_version: number;
  };
  check.close();
  expect(v.user_version).toBe(999);
});

it("default logger writes to stderr, hides debug at info, leaks no token", async () => {
  const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const out = vi.spyOn(process.stdout, "write");
  const port = await freePort();
  // The config loader refuses unknown keys, so a token never reaches the logger.
  await expect(
    startDaemon(setup({ logLevel: "info", token: "SECRET-TOKEN-123" }, port)),
  ).rejects.toThrow(/token is not a known key/);
  const d = await startDaemon(setup({ logLevel: "info" }, port));
  await d.close();
  const text = err.mock.calls.map((c) => String(c[0])).join("");
  expect(text).toMatch(/started/);
  expect(text).not.toMatch(/^debug/m);
  expect(text).not.toContain("SECRET-TOKEN-123");
  expect(text).not.toContain("token");
  expect(out.mock.calls.map((c) => String(c[0])).join("")).not.toMatch(
    /started/,
  );
});

it("POST /api/shutdown closes server and store; stopped resolves", async () => {
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const port = await freePort();
  const d = await startDaemon(setup({}, port));
  expect(d.port).toBe(port);
  const res = await fetch(`http://127.0.0.1:${port}/api/shutdown`, {
    method: "POST",
  });
  expect(res.status).toBe(200);
  await d.stopped;
  expect(closes.closed).toBe(1);
  await expect(fetch(`http://127.0.0.1:${port}/api/status`)).rejects.toThrow();
  await d.close(); // idempotent
  expect(closes.closed).toBe(1);
});
