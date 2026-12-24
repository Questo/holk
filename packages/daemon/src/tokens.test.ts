import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CreateProvider, Provider } from "@holk/shared";
import { afterEach, describe, expect, it } from "vitest";
import { type Daemon, type DaemonOptions, startDaemon } from "./daemon.js";

const running: Daemon[] = [];
afterEach(async () => {
  while (running.length) await running.pop()?.close();
});

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

/** `fail` runs after a write took effect, like a call that times out. */
function fakeKeyring(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  const calls: string[] = [];
  const hooks = { fail: (_call: string) => {} };
  const run = (call: string, effect: () => void) => {
    calls.push(call);
    effect();
    hooks.fail(call);
  };
  return {
    items,
    calls,
    hooks,
    get: async (id: string) => {
      run(`get ${id}`, () => {});
      return items.get(id);
    },
    set: async (id: string, token: string) =>
      run(`set ${id}`, () => items.set(id, token)),
    delete: async (id: string) => run(`delete ${id}`, () => items.delete(id)),
  };
}

const conn = (id: string, token?: string) => ({
  id,
  provider: "azure-devops",
  organization: "org",
  ...(token === undefined ? {} : { token }),
});
const clientBody = (...connections: object[]) => ({
  client: { id: "c1", name: "C1", connections },
});

async function setup(extra: Partial<DaemonOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "holk-tokens-"));
  const configPath = join(dir, "config.json");
  const port = await freePort();
  writeFileSync(configPath, JSON.stringify({ port }));
  const lines: string[] = [];
  const d = await startDaemon({
    configPath,
    dbPath: join(dir, "holk.db"),
    version: "1",
    logWrite: (l) => lines.push(l),
    logsDir: mkdtempSync(join(tmpdir(), "holk-emptylogs-")),
    ...extra,
  });
  running.push(d);
  const url = `http://127.0.0.1:${port}/api/config`;
  return {
    d,
    configPath,
    lines,
    file: () => readFileSync(configPath, "utf8"),
    post: async (body: unknown) => {
      const res = await fetch(url, {
        method: "POST",
        body: JSON.stringify(body),
      });
      return { status: res.status, text: await res.text() };
    },
    states: async () => {
      const view = (await (await fetch(url)).json()) as {
        clients: { connections: { tokenState: string }[] }[];
      };
      return view.clients[0]?.connections.map((c) => c.tokenState);
    },
  };
}

type Result = Awaited<ReturnType<Provider["check"]>>;
const results: Record<string, Result> = {
  ok: { ok: true },
  refused: { ok: false, reason: "refused", message: "no" },
  failed: { ok: false, reason: "failed", message: "down" },
};

/** Each check waits for `answer`. */
function fakeProvider() {
  const checks: {
    organization: string;
    token: string;
    signal: AbortSignal;
    answer: (r: keyof typeof results) => void;
  }[] = [];
  const createProvider: CreateProvider = (organization, token) => ({
    check: (signal) =>
      new Promise((resolve) => {
        const answer = (r: string) => resolve(results[r] as Result);
        checks.push({ organization, token, signal, answer });
      }),
    poll: async () => ({ ok: true, events: [] }),
  });
  return { checks, createProvider };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

describe("token check", () => {
  it.each([
    ["ok", "ok"],
    ["refused", "refused"],
    ["failed", "unchecked"],
  ])("runs after the response; %s gives %s", async (result, state) => {
    const provider = fakeProvider();
    const t = await setup({
      keyring: fakeKeyring(),
      createProvider: provider.createProvider,
    });
    const res = await t.post(clientBody(conn("n1", "s3cret")));
    expect(res.status).toBe(204);
    expect(await t.states()).toEqual(["unchecked"]);
    expect(provider.checks).toMatchObject([
      { organization: "org", token: "s3cret" },
    ]);
    provider.checks[0]?.answer(result);
    await tick();
    expect(await t.states()).toEqual([state]);
  });

  it("ignores a check of an older token", async () => {
    const provider = fakeProvider();
    const t = await setup({
      keyring: fakeKeyring(),
      createProvider: provider.createProvider,
    });
    await t.post(clientBody(conn("n1", "one")));
    await t.post(clientBody(conn("n1", "two")));
    expect(provider.checks[0]?.signal.aborted).toBe(true);
    provider.checks[1]?.answer("refused");
    provider.checks[0]?.answer("ok");
    await tick();
    expect(await t.states()).toEqual(["refused"]);
  });

  it("is aborted by shutdown, which does not wait for it", async () => {
    const provider = fakeProvider();
    const t = await setup({
      keyring: fakeKeyring(),
      createProvider: provider.createProvider,
    });
    await t.post(clientBody(conn("n1", "one")));
    await t.d.close();
    expect(provider.checks[0]?.signal.aborted).toBe(true);
  });

  it("does not start when shutdown began during the save", async () => {
    const provider = fakeProvider();
    const keyring = fakeKeyring();
    const t = await setup({ keyring, createProvider: provider.createProvider });
    let closed: Promise<void> | undefined;
    keyring.hooks.fail = (call) => {
      if (call === "set n1") closed = t.d.close();
    };
    // close() cuts the connection, so the client gets no response.
    await t.post(clientBody(conn("n1", "one"))).catch(() => {});
    await closed;
    await tick();
    expect(provider.checks).toEqual([]);
  });

  it("sets the state back to unchecked for a newer token", async () => {
    const provider = fakeProvider();
    const t = await setup({
      keyring: fakeKeyring(),
      createProvider: provider.createProvider,
    });
    await t.post(clientBody(conn("n1", "one")));
    provider.checks[0]?.answer("ok");
    await tick();
    await t.post(clientBody(conn("n1", "two")));
    expect(await t.states()).toEqual(["unchecked"]);
  });
});

/** An error that quotes the tokens, as a careless keyring or provider could. */
const leak = () => new Error("boom s3cret n3wer old1");

describe("keyring failures", () => {
  const two = clientBody(conn("n1", "s3cret"), conn("n2", "n3wer"));
  const failOn = (keyring: ReturnType<typeof fakeKeyring>, ...on: string[]) => {
    keyring.hooks.fail = (call) => {
      if (on.includes(call)) throw leak();
    };
  };
  const rejected = async (
    keyring: ReturnType<typeof fakeKeyring> | undefined,
    status = 503,
    prepare = (_configPath: string) => {},
  ) => {
    const t = await setup({ keyring });
    prepare(t.configPath);
    const before = t.file();
    const res = await t.post(two);
    expect(res.status).toBe(status);
    expect(t.file()).toBe(before);
    expect(res.text + t.lines.join()).not.toMatch(/s3cret|n3wer|old1/);
    return t;
  };

  it("gives 503 without a keyring", async () => {
    await rejected(undefined);
  });

  it("reads all old values before the first write", async () => {
    const keyring = fakeKeyring();
    const t = await setup({ keyring });
    await t.post(two);
    expect(keyring.calls).toEqual(["get n1", "get n2", "set n1", "set n2"]);
  });

  it("gives 503 and writes nothing if a read fails", async () => {
    const keyring = fakeKeyring();
    failOn(keyring, "get n2");
    await rejected(keyring);
    expect(keyring.calls).toEqual(["get n1", "get n2"]);
  });

  // The failed write took effect, like a timeout.
  it("restores old values and deletes new ones if a write fails", async () => {
    const keyring = fakeKeyring({ n1: "old1" });
    failOn(keyring, "set n2");
    await rejected(keyring);
    expect([...keyring.items]).toEqual([["n1", "old1"]]);
  });

  it("restores the tokens if the file write fails", async () => {
    const keyring = fakeKeyring({ n1: "old1" });
    await rejected(keyring, 500, (configPath) =>
      mkdirSync(`${realpathSync(configPath)}.${process.pid}.tmp`),
    );
    expect([...keyring.items]).toEqual([["n1", "old1"]]);
  });

  it("restores the others and logs if one restore fails", async () => {
    const keyring = fakeKeyring({ n1: "old1", n2: "old1" });
    let sets = 0;
    keyring.hooks.fail = (call) => {
      if (call === "set n2" || (call === "set n1" && ++sets > 1)) throw leak();
    };
    const t = await rejected(keyring);
    expect(keyring.calls.slice(-2)).toEqual(["set n1", "set n2"]);
    for (const id of ["n1", "n2"]) {
      expect(t.lines).toContain(
        `error keyring restore failed: ${id}, the keyring value may have changed`,
      );
    }
  });

  it("makes no keyring call for a request that fails validation", async () => {
    const keyring = fakeKeyring();
    const t = await setup({ keyring });
    const project = { id: "p1", clientId: "c1", name: "P1" };
    const paths = [{ path: "/w/a" }, { path: "/w/a" }];
    const body = clientBody(conn("n1", "s3cret"));
    expect((await t.post({ ...body, mascot: "x" })).status).toBe(400);
    expect(
      (await t.post({ ...body, project: { ...project, paths } })).status,
    ).toBe(409);
    expect(keyring.calls).toEqual([]);
  });

  it.each(["create", "check"])(
    "keeps the token out of the log if %s throws",
    async (where) => {
      const createProvider: CreateProvider = () => {
        if (where === "create") throw leak();
        return {
          check: () => Promise.reject(leak()),
          poll: async () => ({ ok: true, events: [] }),
        };
      };
      const t = await setup({ keyring: fakeKeyring(), createProvider });
      const res = await t.post(clientBody(conn("n1", "s3cret")));
      expect(res.status).toBe(204);
      await tick();
      expect(await t.states()).toEqual(["unchecked"]);
      expect(t.lines).toContain("error token check failed: n1");
      expect(t.lines.join() + t.file()).not.toContain("s3cret");
    },
  );
});

describe("a hand edit while the keyring runs", () => {
  /** Saves a token and replaces the file during the keyring write. */
  const saveDuring = async (edit: (file: string) => string) => {
    const keyring = fakeKeyring({ n1: "old1" });
    const t = await setup({ keyring });
    let edited = "";
    keyring.hooks.fail = (call) => {
      if (call !== "set n1" || edited) return;
      edited = edit(t.file());
      writeFileSync(t.configPath, edited);
    };
    const res = await t.post(clientBody(conn("n1", "s3cret")));
    return { t, keyring, res, edited: () => edited };
  };

  it("is kept", async () => {
    const { t, res } = await saveDuring((file) =>
      JSON.stringify({ ...JSON.parse(file), mascot: false }),
    );
    expect(res.status).toBe(204);
    expect(JSON.parse(t.file())).toMatchObject({
      mascot: false,
      clients: [{ id: "c1" }],
    });
  });

  it("is not overwritten if the file is then invalid", async () => {
    const { t, keyring, res, edited } = await saveDuring(() => "{bad");
    expect(res.status).toBe(409);
    expect(t.file()).toBe(edited());
    expect([...keyring.items]).toEqual([["n1", "old1"]]);
  });
});

describe("a new organization without a new token", () => {
  const moved = clientBody({ ...conn("n1"), organization: "other" });
  const saved = async () => {
    const provider = fakeProvider();
    const t = await setup({
      keyring: fakeKeyring(),
      createProvider: provider.createProvider,
    });
    await t.post(clientBody(conn("n1", "one")));
    return { t, check: provider.checks[0] };
  };

  it("forgets the token state", async () => {
    const { t, check } = await saved();
    check?.answer("ok");
    await tick();
    await t.post(moved);
    expect(await t.states()).toEqual(["unchecked"]);
  });

  it("aborts the running check", async () => {
    const { t, check } = await saved();
    await t.post(moved);
    expect(check?.signal.aborted).toBe(true);
    check?.answer("ok");
    await tick();
    expect(await t.states()).toEqual(["unchecked"]);
  });

  it("keeps the state if the organization stays", async () => {
    const { t, check } = await saved();
    check?.answer("ok");
    await tick();
    await t.post(clientBody(conn("n1")));
    expect(await t.states()).toEqual(["ok"]);
  });
});

describe("saving a token", () => {
  it("saves it under the connection id, then writes the file without it", async () => {
    const keyring = fakeKeyring();
    let atSet = "";
    const t = await setup({ keyring });
    keyring.hooks.fail = (call) => {
      if (call === "set n1") atSet = t.file();
    };
    const res = await t.post(clientBody(conn("n1", "s3cret")));
    expect(res.status).toBe(204);
    expect([...keyring.items]).toEqual([["n1", "s3cret"]]);
    expect(atSet).not.toContain("n1");
    expect(t.file()).toContain("n1");
    expect(t.file() + t.lines.join()).not.toContain("s3cret");
  });

  it("does not touch the keyring for an empty or absent token", async () => {
    const keyring = fakeKeyring();
    const t = await setup({ keyring });
    const res = await t.post(clientBody(conn("n1", ""), conn("n2")));
    expect(res.status).toBe(204);
    expect(keyring.calls).toEqual([]);
  });
});
