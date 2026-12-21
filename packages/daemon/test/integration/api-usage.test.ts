import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { startDaemon } from "../../src/daemon.js";
import { openStore } from "../../src/store.js";

const HOUR = 3_600_000;
const dir = mkdtempSync(join(tmpdir(), "holk-api-usage-int-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return p;
}

const call = (
  port: number,
  query: string,
  method = "GET",
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const path = `/api/usage${query}`;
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

it("GET /api/usage on a real daemon with a real store", async () => {
  const port = await freePort();
  const configPath = join(dir, "config.json");
  const dbPath = join(dir, "holk.db");
  const config = {
    port,
    clients: [{ id: "c1", name: "C1", ticketRegex: "[A-Z]+-\\d+" }],
    projects: [
      { id: "p1", clientId: "c1", name: "P1", paths: [{ path: "/w/a" }] },
      { id: "p2", clientId: "c1", name: "P2", paths: [{ path: "/w/b" }] },
    ],
  };
  writeFileSync(configPath, JSON.stringify(config));
  const now = Date.now();
  const T = now - 2 * HOUR;
  const seed = openStore(dbPath);
  for (const time of [now - 25 * HOUR, T - 60_000, T + 60_000]) {
    seed.append({
      kind: "session.message",
      time,
      itemId: "s1",
      path: "/w/a",
      repo: null,
      branch: "feat/AB-1",
      dedupKey: `k${time}`,
      payload: {
        model: "m",
        input: 1,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
      },
    });
  }
  // Three days old, so only an explicit range finds it.
  seed.append({
    kind: "session.message",
    time: now - 72 * HOUR,
    itemId: "s2",
    path: "/elsewhere/wt",
    repo: null,
    branch: null,
    dedupKey: "worktree",
    payload: { model: "m", input: 9, output: 0, cacheWrite: 0, cacheRead: 0 },
  });
  // p2 matches this event only through the saved git root.
  seed.setRoot("/elsewhere/wt", "/w/b");
  seed.close();
  const daemon = await startDaemon({
    configPath,
    dbPath,
    version: "1",
    logsDir: join(dir, "logs"),
    logWrite: () => {},
  });
  try {
    const get = async (query = "") => {
      const res = await call(port, query);
      return { status: res.status, body: JSON.parse(res.body) };
    };

    const def = await get();
    expect(def.status).toBe(200);
    expect(def.body.rows).toMatchObject([
      { clientId: "c1", projectId: "p1", input: 2 },
    ]);
    expect(def.body.rows[0]).not.toHaveProperty("ticket");
    expect((await get("?groupBy=ticket")).body.rows).toMatchObject([
      { ticket: "AB-1" },
    ]);
    expect((await get(`?from=${now - 26 * HOUR}`)).body.rows).toMatchObject([
      { input: 3 },
    ]);
    expect((await get(`?from=${now - 73 * HOUR}`)).body.rows).toMatchObject([
      { projectId: "p1", input: 3 },
      { projectId: "p2", input: 9 },
    ]);

    // Exactly 32 days is allowed.
    const max = 32 * 24 * HOUR;
    expect((await get(`?from=${T - max}&to=${T}`)).status).toBe(200);

    // from == to is empty, even when an active interval crosses the instant.
    for (const g of ["client", "project", "ticket"]) {
      expect(await get(`?from=${T}&to=${T}&groupBy=${g}`)).toEqual({
        status: 200,
        body: { rows: [] },
      });
    }

    for (const q of [
      "?from=%201",
      "?from=%2B1",
      "?to=NaN",
      "?to=Infinity",
      "?to=-0",
      "?from=2&to=1",
      // Default `to` is now, so a future `from` is greater than `to`.
      `?from=${now + HOUR}`,
      "?groupBy=session",
      `?from=${T - 32 * 24 * HOUR - 1}&to=${T}`,
      // Default `to` is now, so this range is longer than 32 days.
      "?from=0",
      "?from=1&from=1&to=2",
      "?to=2&to=2",
      "?groupBy=client&groupBy=client",
      "?fr%6Fm=1&from=1&to=2",
    ]) {
      const res = await get(q);
      expect(res, q).toEqual({
        status: 400,
        body: { error: expect.any(String) },
      });
    }

    for (const method of ["HEAD", "PATCH", "OPTIONS"]) {
      expect((await call(port, "", method)).status, method).toBe(405);
    }
    const ok = { origin: `http://localhost:${port}` };
    expect((await call(port, "", "GET", ok)).status).toBe(200);
    const foreign: Record<string, string>[] = [
      { host: "evil.com" },
      { origin: "null" },
    ];
    for (const h of foreign) {
      expect((await call(port, "?from=abc", "GET", h)).status).toBe(403);
      expect((await call(port, "", "POST", h)).status).toBe(403);
    }

    // The route reads the config in memory, not the file.
    writeFileSync(configPath, JSON.stringify({ ...config, projects: [] }));
    expect((await get()).body.rows).toMatchObject([{ projectId: "p1" }]);
  } finally {
    await daemon.close();
  }
});
