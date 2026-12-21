import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { startDaemon } from "../../src/daemon.js";

async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return p;
}

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), "holk-hook-"));
  const configPath = join(dir, "config.json");
  writeFileSync(configPath, JSON.stringify({ port: await freePort() }));
  const dbPath = join(dir, "holk.db");
  const d = await startDaemon({
    configPath,
    dbPath,
    version: "1.0.0",
    logsDir: mkdtempSync(join(tmpdir(), "holk-hook-logs-")),
    logWrite: () => {},
  });
  const post = (body: string) =>
    fetch(`http://127.0.0.1:${d.port}/api/hook`, { method: "POST", body });
  return { d, dbPath, dir, post };
}

it("real daemon: 204, stored event, no dedup, saveRoot saves git root", async () => {
  const { d, dbPath, dir, post } = await boot();
  const repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", repo]);
  const body = JSON.stringify({
    kind: "session.prompt",
    sessionId: "s1",
    cwd: repo,
    extra: 1,
  });
  const before = Date.now();
  const r1 = await post(body);
  const r2 = await post(body);
  expect(r1.status).toBe(204);
  expect(await r1.text()).toBe("");
  expect(r2.status).toBe(204);
  await d.close();
  const db = new DatabaseSync(dbPath);
  const rows = db.prepare("SELECT * FROM events").all() as Record<
    string,
    unknown
  >[];
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    kind: "session.prompt",
    item_id: "s1",
    path: repo,
    repo: null,
    branch: null,
    dedup_key: null,
  });
  expect(JSON.parse(rows[0]?.payload as string)).toEqual({});
  expect(rows[0]?.time as number).toBeGreaterThanOrEqual(before);
  const root = db
    .prepare("SELECT root FROM path_roots WHERE path = ?")
    .get(repo) as { root: string } | undefined;
  expect(root).toBeDefined(); // shutdown waited for the lookup
  db.close();
});

it("real daemon: failing git lookup (missing dir) still gives 204", async () => {
  const { d, post } = await boot();
  const r = await post(
    JSON.stringify({
      kind: "session.idle",
      sessionId: "s",
      cwd: "/no/such/dir/xyz",
    }),
  );
  expect(r.status).toBe(204);
  await d.close();
});

it("real daemon: 400, 405, 413", async () => {
  const { d, post } = await boot();
  const bad = await post(
    JSON.stringify({ kind: "session.message", sessionId: "s", cwd: "/x" }),
  );
  expect(bad.status).toBe(400);
  expect(await bad.json()).toEqual({ error: expect.any(String) });
  expect((await post("")).status).toBe(400);
  expect((await post("null")).status).toBe(400);
  expect((await fetch(`http://127.0.0.1:${d.port}/api/hook`)).status).toBe(405);
  expect((await post("x".repeat(70 * 1024))).status).toBe(413);
  await d.close();
});
