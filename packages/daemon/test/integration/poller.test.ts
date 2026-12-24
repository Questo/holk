import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HolkEvent, Provider } from "@holk/shared";
import { afterEach, expect, it, vi } from "vitest";
import { type Daemon, startDaemon } from "../../src/daemon.js";
import { openStore } from "../../src/store.js";

const daemons: Daemon[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.close();
});

const event = (dedupKey: string, kind = "pr.updated", time = 1000) =>
  ({
    time,
    kind,
    itemId: "1",
    path: null,
    repo: "org/a/r",
    branch: null,
    dedupKey,
    payload: {},
  }) as unknown as HolkEvent;

async function setup() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as { port: number };
  await new Promise((r) => s.close(r));
  const dir = mkdtempSync(join(tmpdir(), "holk-int-poll-"));
  const configPath = join(dir, "config.json");
  const dbPath = join(dir, "holk.db");
  writeFileSync(
    configPath,
    JSON.stringify({
      port,
      logLevel: "debug",
      clients: [
        {
          id: "c1",
          name: "C1",
          connections: [
            { id: "n1", provider: "azure-devops", organization: "org" },
          ],
        },
      ],
      projects: [
        {
          id: "p1",
          clientId: "c1",
          name: "p1",
          paths: [{ path: "/p1", connectionId: "n1", repo: "a/r" }],
        },
      ],
    }),
  );
  const lines: string[] = [];
  const start = async (poll: Provider["poll"], token = "s3cret") => {
    const d = await startDaemon({
      configPath,
      dbPath,
      version: "1",
      logWrite: (l) => lines.push(l),
      logsDir: mkdtempSync(join(tmpdir(), "holk-int-poll-logs-")),
      keyring: {
        get: async () => token || undefined,
        set: async () => {},
        delete: async () => {},
      },
      createProvider: () => ({ check: async () => ({ ok: true }), poll }),
    });
    daemons.push(d);
    return d;
  };
  const tokenState = async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/config`);
    const body = (await res.json()) as {
      clients: { connections: { tokenState: string }[] }[];
    };
    return body.clients[0]?.connections[0]?.tokenState;
  };
  const stored = () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare("SELECT dedup_key FROM events ORDER BY id").all();
    db.close();
    return rows.map((r) => r.dedup_key);
  };
  return { dbPath, lines, start, tokenState, stored };
}

const logged = (lines: string[], text: string) =>
  vi.waitFor(() => expect(lines.join("\n")).toContain(text));

it("stores the events in the database once, over a restart, and reports ok", async () => {
  const t = await setup();
  const poll: Provider["poll"] = async () => ({
    ok: true,
    events: [event("k1"), event("k2")],
  });
  const first = await t.start(poll);
  await logged(t.lines, "debug polled n1 a/r: 2 events");
  expect(await t.tokenState()).toBe("ok");
  await first.close();
  t.lines.length = 0;
  await t.start(poll);
  await logged(t.lines, "debug polled n1 a/r: 2 events");
  expect(t.stored()).toEqual(["k1", "k2"]);
  expect(t.lines.join("\n")).not.toContain("s3cret");
});

it("stores none of the events of a poll if one cannot be stored", async () => {
  const t = await setup();
  const bad = { ...event("k2"), payload: { n: 1n } } as unknown as HolkEvent;
  await t.start(async () => ({ ok: true, events: [event("k1"), bad] }));
  await logged(t.lines, "warn poll failed: n1 a/r:");
  expect(t.stored()).toEqual([]);
  expect(await t.tokenState()).toBe("ok");
});

it("takes since from pr events only", async () => {
  const t = await setup();
  const store = openStore(t.dbPath);
  store.appendAll([
    event("pr", "pr.comment", 5_000_000),
    event("session", "session.message", 9_000_000),
  ]);
  store.close();
  const seen: number[] = [];
  await t.start(async (_repo, since) => {
    seen.push(since);
    return { ok: true, events: [] };
  });
  await vi.waitFor(() => expect(seen).toEqual([5_000_000 - 600_000]));
});

it.each([
  ["refused", "s3cret", "warn poll failed: n1 a/r: no", "refused"],
  ["missing", "", "0 events, no token", "missing"],
])("reports %s on GET /api/config", async (_name, token, line, state) => {
  const t = await setup();
  await t.start(
    async () => ({ ok: false, reason: "refused", message: "no" }),
    token,
  );
  await logged(t.lines, line);
  expect(await t.tokenState()).toBe(state);
});

it("stores nothing from a poll that answers after a stop", async () => {
  const t = await setup();
  let started = false;
  const d = await t.start(
    (_repo, _since, signal) =>
      new Promise((resolve) => {
        started = true;
        signal.addEventListener("abort", () =>
          resolve({ ok: true, events: [event("late")] }),
        );
      }),
  );
  await vi.waitFor(() => expect(started).toBe(true));
  await d.close();
  expect(t.stored()).toEqual([]);
  expect(t.lines.filter((l) => !l.startsWith("info"))).toEqual([]);
});
