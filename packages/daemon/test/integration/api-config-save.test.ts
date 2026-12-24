import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startDaemon } from "../../src/daemon.js";
import { openStore } from "../../src/store.js";

const running: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  while (running.length) await running.pop()?.close();
});

const client = { id: "c1", name: "C1" };
const project = { id: "p1", clientId: "c1", name: "P1" };

async function start(config: object, seed?: (dbPath: string) => void) {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  const dir = mkdtempSync(join(tmpdir(), "holk-save-"));
  const configPath = join(dir, "config.json");
  writeFileSync(configPath, JSON.stringify({ port, ...config }));
  const dbPath = join(dir, "holk.db");
  seed?.(dbPath);
  const logs: string[] = [];
  running.push(
    await startDaemon({
      configPath,
      dbPath,
      version: "1",
      logsDir: mkdtempSync(join(tmpdir(), "holk-save-logs-")),
      logWrite: (l) => logs.push(l),
    }),
  );
  const url = `http://127.0.0.1:${port}/api/config`;
  return {
    logs,
    text: () => readFileSync(configPath, "utf8"),
    file: () => JSON.parse(readFileSync(configPath, "utf8")),
    view: async () => (await fetch(url)).json(),
    send: (body: unknown, method = "POST") =>
      fetch(url, { method, body: JSON.stringify(body) }),
  };
}

it("overlapping saves both apply to the file and to the next read", async () => {
  const d = await start({ clients: [client] });
  const both = await Promise.all([
    d.send({ project: { ...project, paths: [{ path: "/w/a" }] } }),
    d.send({ mascot: false }),
  ]);
  expect(both.map((r) => r.status)).toEqual([204, 204]);
  expect(d.file()).toMatchObject({ mascot: false, projects: [{ id: "p1" }] });
  expect(await d.view()).toMatchObject({
    mascot: false,
    projects: [{ id: "p1" }],
  });
});

it("stores a deleted folder as its saved root from path_roots", async () => {
  const d = await start({ clients: [client] }, (dbPath) => {
    const store = openStore(dbPath);
    store.setRoot("/gone/tree", "/w/main");
    store.close();
  });
  const res = await d.send({
    project: { ...project, paths: [{ path: "/gone/tree/" }] },
  });
  expect(res.status).toBe(204);
  expect(d.file().projects[0].paths).toEqual([{ path: "/w/main" }]);
});

it.each(["PUT", "PATCH", "DELETE"])("gives 405 for %s", async (method) => {
  const d = await start({});
  expect((await d.send({ mascot: false }, method)).status).toBe(405);
});

it.each([
  ["a NUL byte", "/w/a\u0000b"],
  ["a very long name", `/${"a".repeat(5000)}`],
])("answers a path with %s without a 500", async (_n, path) => {
  const d = await start({ clients: [client] });
  const res = await d.send({ project: { ...project, paths: [{ path }] } });
  expect([204, 400]).toContain(res.status);
});

it("never writes or logs a token outside connections", async () => {
  const d = await start({});
  const res = await d.send({
    token: "s3cret",
    client: { ...client, token: "s3cret" },
    project: { ...project, token: "s3cret" },
  });
  expect(res.status).toBe(204);
  expect(d.text() + d.logs.join()).not.toContain("s3cret");
});

it("never writes or returns a token when connections is not a list", async () => {
  const d = await start({});
  const before = d.text();
  const res = await d.send({
    client: { ...client, connections: { token: "s3cret" } },
  });
  expect(res.status).toBe(400);
  expect((await res.text()) + d.logs.join()).not.toContain("s3cret");
  expect(d.text()).toBe(before);
});

const twice = {
  clients: [client],
  projects: [{ ...project, paths: [{ path: "/w/a" }, { path: "/w/a" }] }],
};

it("gives 409 for a saved duplicate path when another project is posted", async () => {
  const d = await start(twice);
  const before = d.text();
  const res = await d.send({ project: { ...project, id: "p2" } });
  expect(res.status).toBe(409);
  expect(d.text()).toBe(before);
});

// SPEC 5: "409 if a path is in the config twice".
it("gives 409 for a saved duplicate path when only mascot is posted", async () => {
  const d = await start(twice);
  const before = d.text();
  expect((await d.send({ mascot: false })).status).toBe(409);
  expect(d.text()).toBe(before);
});
