import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CreateProvider } from "@holk/shared";
import { afterEach, expect, it } from "vitest";
import { type Daemon, startDaemon } from "../../src/daemon.js";

const running: Daemon[] = [];
afterEach(async () => {
  while (running.length) await running.pop()?.close();
});

const TOKEN = "s3cret-token";
const conn = (extra: object = {}) => ({
  id: "n1",
  provider: "azure-devops",
  organization: "org",
  token: TOKEN,
  ...extra,
});
const body = (...connections: object[]) => ({
  client: { id: "c1", name: "C1", connections },
});

async function start(createProvider?: CreateProvider) {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  const dir = mkdtempSync(join(tmpdir(), "holk-tok-"));
  const configPath = join(dir, "config.json");
  writeFileSync(configPath, JSON.stringify({ port }));
  const calls: string[] = [];
  const logs: string[] = [];
  const daemon = await startDaemon({
    configPath,
    dbPath: join(dir, "holk.db"),
    version: "1",
    logsDir: mkdtempSync(join(tmpdir(), "holk-tok-logs-")),
    logWrite: (l) => logs.push(l),
    keyring: {
      get: async (id) => void calls.push(`get ${id}`),
      set: async (id) => void calls.push(`set ${id}`),
      delete: async (id) => void calls.push(`delete ${id}`),
    },
    createProvider,
  });
  running.push(daemon);
  const url = `http://127.0.0.1:${port}/api`;
  return {
    daemon,
    dir,
    configPath,
    calls,
    logs,
    url,
    post: (b: unknown) =>
      fetch(`${url}/config`, { method: "POST", body: JSON.stringify(b) }),
  };
}

it("makes no keyring call for a bad connection or an invalid file", async () => {
  const t = await start();
  for (const bad of [
    body(conn({ id: undefined })),
    body(conn({ organization: "a/b" })),
    body(conn({ provider: "x" })),
    body(conn(), conn()),
    body(conn(), conn({ id: "n2", token: 5 })),
  ]) {
    const res = await t.post(bad);
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(TOKEN);
  }
  writeFileSync(t.configPath, "{");
  expect((await t.post(body(conn()))).status).toBe(409);
  expect(t.calls).toEqual([]);
});

it("POST /api/shutdown aborts a running check and stops", async () => {
  let signal: AbortSignal | undefined;
  const t = await start(() => ({
    check: (s) => {
      signal = s;
      return new Promise(() => {});
    },
    poll: async () => ({ ok: true, events: [] }),
  }));
  expect((await t.post(body(conn()))).status).toBe(204);
  await fetch(`${t.url}/shutdown`, { method: "POST" });
  await t.daemon.stopped;
  expect(signal?.aborted).toBe(true);
}, 2000);

it("writes the token to no file and no log line", async () => {
  const t = await start(() => ({
    check: async () => ({ ok: false, reason: "refused", message: TOKEN }),
    poll: async () => ({ ok: true, events: [] }),
  }));
  expect((await t.post(body(conn()))).status).toBe(204);
  const view = await (await fetch(`${t.url}/config`)).text();
  expect(view).toContain('"tokenState":"refused"');
  expect(view).not.toContain(TOKEN);
  await t.daemon.close();
  for (const name of readdirSync(t.dir)) {
    expect(readFileSync(join(t.dir, name)).includes(TOKEN)).toBe(false);
  }
  expect(t.logs.join()).not.toContain(TOKEN);
});
