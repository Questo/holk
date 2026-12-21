import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { startDaemon } from "../../src/daemon.js";
import { openStore } from "../../src/store.js";

const HOUR = 3_600_000;
const dir = mkdtempSync(join(tmpdir(), "holk-api-sessions-int-"));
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
  path: string,
  method = "GET",
  headers: Record<string, string> = {},
  data?: string,
): Promise<{ status: number; body: string }> =>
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
    req.end(data);
  });

it("GET /api/sessions on a real daemon with hook posts and a real store", async () => {
  const port = await freePort();
  const configPath = join(dir, "config.json");
  const dbPath = join(dir, "holk.db");
  writeFileSync(
    configPath,
    JSON.stringify({
      port,
      clients: [{ id: "c1", name: "C1", ticketRegex: "[A-Z]+-\\d+" }],
      projects: [
        { id: "p1", clientId: "c1", name: "P1", paths: [{ path: "/w/a" }] },
      ],
    }),
  );
  const now = Date.now();
  const seed = openStore(dbPath);
  const msg = (itemId: string, time: number, branch: string | null) =>
    seed.append({
      kind: "session.message",
      time,
      itemId,
      path: "/w/a",
      repo: null,
      branch,
      dedupKey: `${itemId}-${time}`,
      payload: {
        model: "unpriced-x",
        input: 2,
        output: 3,
        cacheWrite: 4,
        cacheRead: 5,
      },
    });
  msg("live", now - 120_000, "feat/AB-7");
  msg("live", now - 60_000, "feat/AB-7");
  msg("stale", now - 5 * HOUR, null);
  seed.append({
    kind: "session.prompt",
    time: now - 5 * HOUR + 1,
    itemId: "stale",
    path: "/w/a",
    repo: null,
    branch: null,
    dedupKey: null,
    payload: {},
  });
  seed.close();
  const daemon = await startDaemon({
    configPath,
    dbPath,
    version: "1",
    logsDir: join(dir, "logs"),
    logWrite: () => {},
  });
  try {
    const list = async (query = "") => {
      const res = await call(port, `/api/sessions${query}`);
      expect(res.status, query).toBe(200);
      return JSON.parse(res.body).sessions;
    };
    const hook = async (kind: string, sessionId: string) => {
      const res = await call(
        port,
        "/api/hook",
        "POST",
        { "content-type": "application/json" },
        JSON.stringify({ kind, sessionId, cwd: "/w/a/sub" }),
      );
      expect(res.status).toBe(204);
    };

    expect(await list()).toMatchObject([
      { id: "live", state: "unknown" },
      { id: "stale", state: "ended", branch: null, ticket: null },
    ]);

    for (const [kind, state] of [
      ["session.started", "idle"],
      ["session.prompt", "running"],
      ["session.waiting", "waiting"],
      ["session.idle", "idle"],
      ["session.stopped", "ended"],
    ] as const) {
      await hook(kind, "live");
      // Default `to` is now and excluded, so ask past the hook's millisecond.
      const [first] = await list(`?to=${Date.now() + 1}`);
      expect(first, kind).toMatchObject({ id: "live", state });
    }

    const [live] = await list(`?to=${Date.now() + 1}`);
    expect(live).toEqual({
      id: "live",
      state: "ended",
      path: "/w/a/sub",
      branch: "feat/AB-7",
      clientId: "c1",
      projectId: "p1",
      ticket: "AB-7",
      firstTime: now - 120_000,
      lastTime: expect.any(Number),
      input: 4,
      output: 6,
      cacheWrite: 8,
      cacheRead: 10,
      cost: null,
      unpricedModels: ["unpriced-x"],
      activeMs: 60_000,
    });
    expect(live.lastTime).toBeGreaterThanOrEqual(now);

    // A hook alone revives a stale session, and state ignores the range.
    await hook("session.prompt", "stale");
    expect(
      await list(`?from=${now - 6 * HOUR}&to=${now - 4 * HOUR}`),
    ).toMatchObject([
      { id: "stale", state: "running", lastTime: now - 5 * HOUR + 1 },
    ]);

    expect(await list(`?from=${now}&to=${now}`)).toEqual([]);
    expect((await call(port, "/api/sessions?from=2&to=1")).status).toBe(400);
    for (const method of ["HEAD", "PATCH", "OPTIONS", "POST"]) {
      expect((await call(port, "/api/sessions", method)).status, method).toBe(
        405,
      );
    }
    for (const headers of [
      { host: "evil.example" },
      { origin: "http://evil.example" },
    ]) {
      const res = await call(port, "/api/sessions", "GET", headers);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.body).not.toContain("live");
    }
  } finally {
    await daemon.close();
  }
});

it("takes ticket from the branch's project, path and ids from the later hook", async () => {
  const port = await freePort();
  const configPath = join(dir, "config2.json");
  const dbPath = join(dir, "holk2.db");
  writeFileSync(
    configPath,
    JSON.stringify({
      port,
      clients: [
        { id: "c1", name: "C1", ticketRegex: "[A-Z]+-\\d+" },
        { id: "c2", name: "C2", ticketRegex: "feat" },
      ],
      projects: [
        { id: "p1", clientId: "c1", name: "P1", paths: [{ path: "/w/a" }] },
        { id: "p3", clientId: "c2", name: "P3", paths: [{ path: "/w/c" }] },
      ],
    }),
  );
  const now = Date.now();
  const seed = openStore(dbPath);
  const msg = (
    itemId: string,
    time: number,
    path: string,
    branch: string | null,
  ) =>
    seed.append({
      kind: "session.message",
      time,
      itemId,
      path,
      repo: null,
      branch,
      dedupKey: `${itemId}-${time}`,
      payload: {
        model: "m",
        input: 1,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
      },
    });
  msg("none", now - 3000, "/w/a", "feat/AB-7");
  msg("other", now - 2000, "/w/a", "feat/AB-7");
  // A later message without a branch moves the path but not the ticket's project.
  msg("bare", now - 2000, "/w/a", "feat/AB-7");
  msg("bare", now - 1000, "/w/c", null);
  seed.close();
  const daemon = await startDaemon({
    configPath,
    dbPath,
    version: "1",
    logsDir: join(dir, "logs"),
    logWrite: () => {},
  });
  try {
    for (const [sessionId, cwd] of [
      ["none", "/elsewhere"],
      ["other", "/w/c/sub"],
    ]) {
      const res = await call(
        port,
        "/api/hook",
        "POST",
        { "content-type": "application/json" },
        JSON.stringify({ kind: "session.idle", sessionId, cwd }),
      );
      expect(res.status).toBe(204);
    }
    const res = await call(port, `/api/sessions?to=${Date.now() + 1}`);
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(
      JSON.parse(res.body).sessions.map((s: { id: string }) => [s.id, s]),
    );
    const kept = { branch: "feat/AB-7", ticket: "AB-7" };
    expect(byId.none).toMatchObject({
      ...kept,
      path: "/elsewhere",
      clientId: null,
      projectId: null,
    });
    const moved = { ...kept, clientId: "c2", projectId: "p3" };
    expect(byId.other).toMatchObject({ ...moved, path: "/w/c/sub" });
    expect(byId.bare).toMatchObject({ ...moved, path: "/w/c" });
  } finally {
    await daemon.close();
  }
});
