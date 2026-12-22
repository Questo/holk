import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { startDaemon } from "../../src/daemon.js";
import { openStore } from "../../src/store.js";

const dir = mkdtempSync(join(tmpdir(), "holk-ticket-timeout-int-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SLOW = "([A-Z]+-?)+\\d+$";
const SLOW_BRANCH = `${"A".repeat(27)}!`;

async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return p;
}

it("real daemon: both endpoints answer 200 and warn once for a shared slow regex", async () => {
  const port = await freePort();
  const configPath = join(dir, "config.json");
  const dbPath = join(dir, "holk.db");
  writeFileSync(
    configPath,
    JSON.stringify({
      port,
      clients: [{ id: "c1", name: "C1", ticketRegex: SLOW }],
      projects: [
        { id: "p1", clientId: "c1", name: "P1", paths: [{ path: "/w/a" }] },
        {
          id: "p2",
          clientId: "c1",
          name: "P2",
          ticketRegex: SLOW,
          paths: [{ path: "/w/b" }],
        },
      ],
    }),
  );
  const seed = openStore(dbPath);
  const now = Date.now();
  for (const [itemId, path, ago] of [
    ["s1", "/w/a", 120_000],
    ["s2", "/w/b", 60_000],
  ] as const) {
    seed.append({
      kind: "session.message",
      time: now - ago,
      itemId,
      path,
      repo: null,
      branch: SLOW_BRANCH,
      dedupKey: itemId,
      payload: {
        model: "m",
        input: 2,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
      },
    });
  }
  seed.close();

  const lines: string[] = [];
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((l) => {
    lines.push(String(l));
    return true;
  });
  const daemon = await startDaemon({
    configPath,
    dbPath,
    version: "1",
    logsDir: join(dir, "logs"),
  });
  try {
    const get = async (path: string) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      return { status: res.status, body: await res.json() };
    };
    const sessions = await get("/api/sessions");
    expect(sessions.status).toBe(200);
    expect(
      sessions.body.sessions.map((s: { ticket: unknown }) => s.ticket),
    ).toEqual([null, null]);
    const usage = await get("/api/usage?groupBy=ticket");
    expect(usage.status).toBe(200);
    expect(
      usage.body.rows.every((r: { ticket: unknown }) => r.ticket === null),
    ).toBe(true);
  } finally {
    await daemon?.close();
    spy.mockRestore();
  }
  expect(lines.filter((l) => l.startsWith("warn "))).toHaveLength(1);
});
