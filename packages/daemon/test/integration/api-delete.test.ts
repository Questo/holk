import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { type Daemon, startDaemon } from "../../src/daemon.js";

const running: Daemon[] = [];
afterEach(async () => {
  while (running.length) await running.pop()?.close();
});

const conn = (id: string) => ({
  id,
  provider: "azure-devops",
  organization: "org",
});
const CONFIG = {
  clients: [
    { id: "full", name: "F" },
    { id: "c1", name: "C1", connections: [conn("n1"), conn("n2")] },
    { id: "bare", name: "B", connections: [] },
  ],
  projects: [
    { id: "p1", clientId: "full", name: "P1", paths: [{ path: "/w/a" }] },
    { id: "empty", clientId: "full", name: "E" },
  ],
};

type Opts = {
  /** Keyring calls that reject, such as "delete n1". */
  fail?: string[];
  noKeyring?: boolean;
  /** Runs inside each keyring delete. */
  onDelete?: (configPath: string) => void;
};

async function start({ fail = [], noKeyring, onDelete }: Opts = {}) {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  const dir = mkdtempSync(join(tmpdir(), "holk-del-"));
  const configPath = join(dir, "config.json");
  const dbPath = join(dir, "holk.db");
  writeFileSync(configPath, JSON.stringify({ port, ...CONFIG }));
  const tokens = new Map([["other", "keep"]]);
  const calls: string[] = [];
  const logs: string[] = [];
  const signals: AbortSignal[] = [];
  const hang = { check: false };
  const run = async <T>(op: string, value: () => T) => {
    calls.push(op);
    // A failing delete still takes effect, like a timeout.
    const result = value();
    if (fail.includes(op)) throw new Error("tok-n1");
    return result;
  };
  const daemon = await startDaemon({
    configPath,
    dbPath,
    version: "1",
    logsDir: mkdtempSync(join(tmpdir(), "holk-del-logs-")),
    logWrite: (l) => logs.push(l),
    keyring: noKeyring
      ? undefined
      : {
          get: (id) => run(`get ${id}`, () => tokens.get(id)),
          set: (id, t) => run(`set ${id}`, () => void tokens.set(id, t)),
          delete: (id) =>
            run(`delete ${id}`, () => {
              onDelete?.(configPath);
              tokens.delete(id);
            }),
        },
    createProvider: () => ({
      check: (signal) => {
        signals.push(signal);
        return hang.check
          ? new Promise(() => {})
          : Promise.resolve({ ok: true as const });
      },
      poll: async () => ({ ok: true, events: [] }),
    }),
  });
  running.push(daemon);
  const url = `http://127.0.0.1:${port}/api`;
  const send = (path: string, body: unknown) =>
    fetch(`${url}/${path}`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const file = () => readFileSync(configPath, "utf8");
  const view = async () =>
    (await (await fetch(`${url}/config`)).json()) as {
      clients: { id: string; connections?: { tokenState: string }[] }[];
      projects: { id: string }[];
    };
  /** Saves a token for both connections of c1. */
  const saveTokens = async () => {
    const connections = ["n1", "n2"].map((id) => ({
      ...conn(id),
      token: `tok-${id}`,
    }));
    const res = await send("config", {
      client: { id: "c1", name: "C1", connections },
    });
    expect(res.status).toBe(204);
    calls.length = 0;
  };
  return {
    port,
    url,
    dbPath,
    configPath,
    tokens,
    calls,
    logs,
    signals,
    hang,
    file,
    view,
    saveTokens,
    del: (body: unknown) => send("delete", body),
    send,
  };
}

const ids = (list: { id: string }[]) => list.map((e) => e.id);
const SAVED = [
  ["other", "keep"],
  ["n1", "tok-n1"],
  ["n2", "tok-n2"],
];

function events(dbPath: string): unknown[] {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const rows = db.prepare("SELECT * FROM events").all();
  db.close();
  return rows;
}

describe("removes an empty entry", () => {
  it("204 with no body, in file and view, and keeps every event", async () => {
    const t = await start();
    const hook = { kind: "session.started", sessionId: "s", cwd: "/w/a" };
    expect((await t.send("hook", hook)).status).toBe(204);
    const before = events(t.dbPath);

    const res = await t.del({ projectId: "empty" });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect((await t.del({ clientId: "bare" })).status).toBe(204);
    expect(ids(JSON.parse(t.file()).projects)).toEqual(["p1"]);
    expect(ids(JSON.parse(t.file()).clients)).toEqual(["full", "c1"]);
    expect(ids((await t.view()).projects)).toEqual(["p1"]);
    expect(ids((await t.view()).clients)).toEqual(["full", "c1"]);
    expect(events(t.dbPath)).toEqual(before);
    expect(before).toHaveLength(1);
    // The same id is now unknown.
    expect((await t.del({ projectId: "empty" })).status).toBe(400);
  });

  it("handles parallel deletes without losing one", async () => {
    const t = await start();
    const res = await Promise.all([
      t.del({ clientId: "c1" }),
      t.del({ projectId: "empty" }),
      t.del({ clientId: "bare" }),
    ]);
    expect(res.map((r) => r.status)).toEqual([204, 204, 204]);
    expect(ids(JSON.parse(t.file()).clients)).toEqual(["full"]);
    expect(ids(JSON.parse(t.file()).projects)).toEqual(["p1"]);
  });
});

describe("client tokens", () => {
  it("deletes them before the file write, and keeps other tokens", async () => {
    const atDelete: string[][] = [];
    const t = await start({
      onDelete: (p) =>
        atDelete.push(ids(JSON.parse(readFileSync(p, "utf8")).clients)),
    });
    await t.saveTokens();
    expect((await t.del({ clientId: "c1" })).status).toBe(204);
    expect(atDelete).toHaveLength(2);
    for (const clients of atDelete) expect(clients).toContain("c1");
    expect([...t.tokens]).toEqual([["other", "keep"]]);
  });

  it("drops the token states", async () => {
    const t = await start();
    await t.saveTokens();
    const states = async () =>
      (await t.view()).clients
        .find((c) => c.id === "c1")
        ?.connections?.map((n) => n.tokenState);
    await expect.poll(states).toEqual(["ok", "ok"]);
    expect((await t.del({ clientId: "c1" })).status).toBe(204);
    // The same ids again, without a token.
    const client = { id: "c1", name: "C1", connections: [conn("n1")] };
    expect((await t.send("config", { client })).status).toBe(204);
    expect(await states()).toEqual(["unchecked"]);
  });

  it("aborts a running token check", async () => {
    const t = await start();
    t.hang.check = true;
    await t.saveTokens();
    await expect.poll(() => t.signals.length).toBe(2);
    expect((await t.del({ clientId: "c1" })).status).toBe(204);
    expect(t.signals.map((s) => s.aborted)).toEqual([true, true]);
  });
});

describe("400 and 409 change nothing", () => {
  it.each<[unknown, number]>([
    ["", 400],
    ["{bad", 400],
    ["[]", 400],
    ['"c1"', 400],
    [{}, 400],
    [{ projectId: "empty", clientId: "c1" }, 400],
    [{ projectId: null, clientId: "c1" }, 400],
    [{ clientId: null }, 400],
    [{ clientId: ["c1"] }, 400],
    [{ clientId: "" }, 400],
    [{ clientId: "empty" }, 400],
    [{ projectId: "c1" }, 400],
    [{ projectId: "p1" }, 409],
    [{ clientId: "full" }, 409],
  ])("%j gives %i", async (body, status) => {
    const t = await start();
    await t.saveTokens();
    const before = t.file();
    const res = await t.del(body);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(t.file()).toBe(before);
    expect([...t.tokens]).toEqual(SAVED);
    expect(t.calls).toEqual([]);
  });

  it.each(["{bad", '{"clients":1}'])(
    "409 for the invalid config file %s",
    async (text) => {
      const t = await start();
      await t.saveTokens();
      writeFileSync(t.configPath, text);
      for (const body of [{ clientId: "c1" }, { projectId: "empty" }]) {
        expect((await t.del(body)).status).toBe(409);
      }
      expect(t.file()).toBe(text);
      expect(t.calls).toEqual([]);
    },
  );

  it("409 and tokens back if the client gets a project by hand during the delete", async () => {
    let edited = "";
    const t = await start({
      onDelete: (p) => {
        const config = JSON.parse(readFileSync(p, "utf8"));
        if (config.projects.length > 2) return;
        config.projects.push({ id: "new", clientId: "c1", name: "N" });
        edited = JSON.stringify(config);
        writeFileSync(p, edited);
      },
    });
    await t.saveTokens();
    expect((await t.del({ clientId: "c1" })).status).toBe(409);
    expect(t.file()).toBe(edited);
    expect(new Map(t.tokens)).toEqual(new Map(SAVED as [string, string][]));
  });
});

describe("keyring and write failures", () => {
  it.each<[string, Opts, boolean]>([
    ["no keyring", { noKeyring: true }, false],
    ["first read fails", { fail: ["get n1"] }, true],
    ["second read fails", { fail: ["get n2"] }, true],
    ["first delete fails", { fail: ["delete n1"] }, true],
    ["second delete fails", { fail: ["delete n2"] }, true],
  ])("503 for %s", async (_n, opts, save) => {
    const fail: string[] = [];
    const t = await start({ ...opts, fail });
    if (save) await t.saveTokens();
    fail.push(...(opts.fail ?? []));
    const before = t.file();
    const tokens = new Map(t.tokens);
    const res = await t.del({ clientId: "c1" });
    expect(res.status).toBe(503);
    expect((await res.text()) + t.logs.join()).not.toContain("tok-n");
    expect(t.file()).toBe(before);
    expect(new Map(t.tokens)).toEqual(tokens);
    expect(ids((await t.view()).clients)).toContain("c1");
  });

  it("500 and tokens back when the file write fails", async () => {
    const t = await start();
    await t.saveTokens();
    const before = t.file();
    mkdirSync(`${realpathSync(t.configPath)}.${process.pid}.tmp`);
    expect((await t.del({ clientId: "c1" })).status).toBe(500);
    expect(t.file()).toBe(before);
    expect(new Map(t.tokens)).toEqual(new Map(SAVED as [string, string][]));
    expect(ids((await t.view()).clients)).toContain("c1");
  });

  it.each([{ noKeyring: true }, { fail: ["get n1", "delete n1"] }])(
    "deletes a client with no connections and a project with %j",
    async (opts) => {
      const t = await start(opts);
      for (const body of [
        { clientId: "bare" },
        { projectId: "empty" },
      ] as const) {
        expect((await t.del(body)).status).toBe(204);
      }
      expect(t.calls).toEqual([]);
    },
  );
});

describe("405, 413 and origin", () => {
  it.each(["GET", "PUT", "DELETE", "PATCH", "HEAD"])(
    "405 for %s",
    async (method) => {
      const t = await start();
      expect((await fetch(`${t.url}/delete`, { method })).status).toBe(405);
    },
  );

  it("accepts exactly 64 KB and gives 413 for one byte more", async () => {
    const t = await start();
    const body = '{"clientId":"bare"}';
    const before = t.file();
    expect((await t.del(body.padEnd(64 * 1024 + 1))).status).toBe(413);
    expect(t.file()).toBe(before);
    expect((await t.del(body.padEnd(64 * 1024))).status).toBe(204);
  });

  it("403 for a foreign Origin or Host", async () => {
    const t = await start();
    const before = t.file();
    const status = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          `${t.url}/delete`,
          { method: "POST", headers },
          (res) => resolve(res.resume().statusCode ?? 0),
        );
        req.on("error", reject);
        req.end('{"clientId":"bare"}');
      });
    expect(await status({ origin: "http://evil.example" })).toBe(403);
    expect(await status({ host: "evil.example" })).toBe(403);
    expect(t.file()).toBe(before);
  });
});
