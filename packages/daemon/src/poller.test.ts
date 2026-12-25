import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HolkEvent, Provider } from "@holk/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config, Project } from "./config.js";
import { type Daemon, startDaemon } from "./daemon.js";
import { createLogger } from "./log.js";
import { createPoller } from "./poller.js";
import type { TokenState } from "./server.js";
import { openStore, type Store } from "./store.js";
import type { Keyring } from "./tokens.js";

const NOW = 1_000_000_000;
const stores: Store[] = [];
const pollers: { close: () => void }[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  for (const p of pollers.splice(0)) p.close();
  for (const s of stores.splice(0)) s.close();
  vi.useRealTimers();
});

const project = (
  id: string,
  repos: string[],
  extra: Partial<Project> = {},
): Project => ({
  id,
  clientId: "c1",
  name: id,
  paths: repos.map((repo) => ({
    path: `/${id}/${repo}`,
    connectionId: "n1",
    repo,
  })),
  ...extra,
});
const config = (projects: Project[], organization = "org"): Config => ({
  port: 1,
  logLevel: "debug",
  activeGapMinutes: 5,
  mascot: true,
  prices: {},
  clients: [
    {
      id: "c1",
      name: "C1",
      connections: [{ id: "n1", provider: "azure-devops", organization }],
    },
  ],
  projects,
  ignoredPaths: [],
});
const one = config([project("p1", ["a/r"])]);

const event = (time: number, dedupKey: string): HolkEvent => ({
  time,
  kind: "pr.updated",
  itemId: "1",
  path: null,
  repo: "org/a/r",
  branch: null,
  dedupKey,
  payload: {
    url: "u",
    author: "a",
    title: "t",
    forMe: false,
    change: "opened",
  },
});

type Result = Awaited<ReturnType<Provider["poll"]>>;

function setup() {
  const store = openStore(":memory:");
  stores.push(store);
  const items = new Map([["n1", "s3cret"]]);
  const lines: string[] = [];
  const states = new Map<string, TokenState>();
  const keyring: Keyring = {
    get: vi.fn(async (id: string) => items.get(id)),
    set: async () => {},
    delete: async () => {},
  };
  const polls: {
    repo: string;
    since: number;
    at: number;
    signal: AbortSignal;
  }[] = [];
  const created: [string, string][] = [];
  /** What the next polls do. */
  const provider = {
    poll: async (_signal: AbortSignal): Promise<Result> => ({
      ok: true,
      events: [],
    }),
  };
  const poller = createPoller(
    createLogger("debug", (l) => lines.push(l)),
    store,
    states,
    keyring,
    (organization, token) => {
      created.push([organization, token]);
      return {
        check: async () => ({ ok: true }),
        poll: (repo, since, signal) => {
          polls.push({ repo, since, at: Date.now() - NOW, signal });
          return provider.poll(signal);
        },
      };
    },
  );
  pollers.push(poller);
  return {
    poller,
    store,
    items,
    lines,
    states,
    keyring,
    polls,
    created,
    provider,
  };
}

/** Runs the timers and promises of the next `seconds`. */
const run = (seconds = 0) => vi.advanceTimersByTimeAsync(seconds * 1000);
const never = () => new Promise<Result>(() => {});

const fail = (reason: "refused" | "failed", message = "down"): Result => ({
  ok: false,
  reason,
  message,
});

describe("daemon", () => {
  const daemons: Daemon[] = [];
  beforeEach(() => {
    vi.useRealTimers();
  });
  afterEach(async () => {
    for (const d of daemons.splice(0)) await d.close();
  });

  async function start(projects: Project[], endsOnAbort = true) {
    const s = createServer();
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const { port } = s.address() as AddressInfo;
    await new Promise((r) => s.close(r));
    const dir = mkdtempSync(join(tmpdir(), "holk-poller-"));
    const configPath = join(dir, "config.json");
    const { clients } = one;
    writeFileSync(configPath, JSON.stringify({ port, clients, projects }));
    const items = new Map([["n1", "s3cret"]]);
    const polls: { repo: string; token: string; signal: AbortSignal }[] = [];
    const d = await startDaemon({
      configPath,
      dbPath: join(dir, "holk.db"),
      version: "1",
      logWrite: () => {},
      logsDir: mkdtempSync(join(tmpdir(), "holk-emptylogs-")),
      keyring: {
        get: async (id) => items.get(id),
        set: async (id, token) => void items.set(id, token),
        delete: async (id) => void items.delete(id),
      },
      // Never answers. `endsOnAbort` false: also not to an abort.
      createProvider: (_organization, token) => ({
        check: async () => ({ ok: true }),
        poll: (repo, _since, signal) => {
          polls.push({ repo, token, signal });
          if (!endsOnAbort) return never();
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("abort")));
          });
        },
      }),
    });
    daemons.push(d);
    const post = async (body: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/config`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(204);
    };
    return { d, polls, post, port, configPath };
  }
  const settle = () => new Promise((r) => setTimeout(r, 50));

  it("polls at start, and a stop aborts the poll and does not wait for it", async () => {
    const t = await start(one.projects, false);
    await settle();
    expect(t.polls.map((p) => p.repo)).toEqual(["a/r"]);
    await t.d.close();
    expect(t.polls[0]?.signal.aborted).toBe(true);
  });

  it("polls a pair that a config save adds", async () => {
    const t = await start([]);
    await t.post({ project: project("p1", ["a/r"]) });
    await settle();
    expect(t.polls.map((p) => p.repo)).toEqual(["a/r"]);
  });

  it("polls a pair added by hand once an assign re-reads the config", async () => {
    const t = await start([project("p1", [])]);
    const saved = JSON.parse(readFileSync(t.configPath, "utf8"));
    saved.projects = [project("p1", ["a/r"])];
    writeFileSync(t.configPath, JSON.stringify(saved));
    const res = await fetch(`http://127.0.0.1:${t.port}/api/assign`, {
      method: "POST",
      body: JSON.stringify({ path: "/w/a", projectId: "p1" }),
    });
    expect(res.status).toBe(200);
    await settle();
    expect(t.polls.map((p) => p.repo)).toEqual(["a/r"]);
  });

  it("starts again with a saved token", async () => {
    const t = await start(one.projects);
    await settle();
    const connection = one.clients[0]?.connections?.[0];
    await t.post({
      client: {
        id: "c1",
        name: "C1",
        connections: [{ ...connection, token: "n3w" }],
      },
    });
    await settle();
    expect(t.polls.map((p) => [p.token, p.signal.aborted])).toEqual([
      ["s3cret", true],
      ["n3w", false],
    ]);
  });
});

describe("events", () => {
  it("asks from now minus 10 minutes without events", async () => {
    const t = setup();
    t.poller.sync(one);
    await run();
    expect(t.polls[0]?.since).toBe(NOW - 600_000);
  });

  it("asks from the newest pr event of the repository minus 10 minutes", async () => {
    const t = setup();
    t.store.appendAll([
      event(5_000_000, "old"),
      event(7_000_000, "new"),
      { ...event(9_000_000, "other"), repo: "org2/a/r" },
    ]);
    t.poller.sync(one);
    await run();
    expect(t.polls[0]?.since).toBe(7_000_000 - 600_000);
  });

  it("stores the events in one call, and repeats add nothing", async () => {
    const t = setup();
    const appendAll = vi.spyOn(t.store, "appendAll");
    t.provider.poll = async () => ({
      ok: true,
      events: [event(1, "k1"), event(2, "k2")],
    });
    t.poller.sync(one);
    await run(120);
    expect(appendAll.mock.calls.map(([e]) => e.length)).toEqual([2, 2]);
    expect(t.store.count()).toBe(2);
  });
});

describe("token state", () => {
  it.each([
    ["success", { ok: true, events: [] } as Result, "ok"],
    ["refused", fail("refused"), "refused"],
    ["failed", fail("failed"), undefined],
  ])("after %s", async (_name, result, state) => {
    const t = setup();
    t.provider.poll = async () => result;
    t.poller.sync(one);
    await run();
    expect(t.polls).toHaveLength(1);
    expect(t.states.get("n1")).toBe(state);
  });

  it("is kept after a failure", async () => {
    const t = setup();
    t.states.set("n1", "ok");
    t.provider.poll = async () => fail("failed");
    t.poller.sync(one);
    await run();
    expect(t.states.get("n1")).toBe("ok");
  });

  it("is missing without a token, and the next poll tries again", async () => {
    const t = setup();
    t.items.clear();
    t.poller.sync(one);
    await run();
    expect(t.states.get("n1")).toBe("missing");
    expect(t.created).toEqual([]);
    t.items.set("n1", "s3cret");
    t.provider.poll = async () => fail("failed");
    await run(120);
    expect(t.polls).toHaveLength(1);
    // No longer true, and the failed call says nothing about the token.
    expect(t.states.get("n1")).toBeUndefined();
  });

  it("is unchecked if the keyring fails, and the next poll tries again", async () => {
    const t = setup();
    t.states.set("n1", "ok");
    vi.mocked(t.keyring.get).mockRejectedValueOnce(new Error("s3cret"));
    t.poller.sync(one);
    await run();
    expect(t.states.get("n1")).toBe("unchecked");
    expect(t.created).toEqual([]);
    // Backs off like any other failure.
    await run(239);
    expect(t.polls).toEqual([]);
    await run(1);
    expect(t.states.get("n1")).toBe("ok");
  });
});

describe("back-off", () => {
  it("doubles the wait up to 30 minutes, and a success resets it", async () => {
    const t = setup();
    t.provider.poll = async () => fail("failed");
    t.poller.sync(one);
    await run(240 + 480 + 960 + 1800 + 1800);
    const waits = () => t.polls.slice(1).map((p, i) => p.at - t.polls[i].at);
    expect(waits()).toEqual([240_000, 480_000, 960_000, 1_800_000, 1_800_000]);
    t.provider.poll = async () => ({ ok: true, events: [] });
    await run(1800 + 120);
    expect(waits().slice(-2)).toEqual([1_800_000, 120_000]);
  });

  it("never waits less than pollSeconds", async () => {
    const t = setup();
    t.provider.poll = async () => fail("failed");
    t.poller.sync(config([project("p1", ["a/r"], { pollSeconds: 3600 })]));
    await run(3600);
    expect(t.polls.map((p) => p.at)).toEqual([0, 3_600_000]);
  });
});

describe("stop", () => {
  it("aborts the running poll, stores nothing and starts no more", async () => {
    const t = setup();
    let answer = (_r: Result) => {};
    t.provider.poll = () =>
      new Promise((r) => {
        answer = r;
      });
    t.poller.sync(config([project("p1", ["a/r", "a/s"])]));
    await run();
    t.poller.close();
    expect(t.polls[0]?.signal.aborted).toBe(true);
    answer({ ok: true, events: [event(1, "k1")] });
    t.poller.sync(one);
    await run(600);
    expect(t.store.count()).toBe(0);
    expect(t.states.size).toBe(0);
    expect(t.polls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stores nothing from a removed pair", async () => {
    const t = setup();
    let answer = (_r: Result) => {};
    t.provider.poll = () =>
      new Promise((r) => {
        answer = r;
      });
    t.poller.sync(one);
    await run();
    t.poller.sync(config([]));
    answer({ ok: true, events: [event(1, "k1")] });
    await run();
    expect(t.store.count()).toBe(0);
  });

  it("does not log an aborted poll as a failure", async () => {
    const t = setup();
    t.provider.poll = (signal) =>
      new Promise((_r, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    t.poller.sync(one);
    await run();
    t.poller.close();
    await run();
    expect(t.polls).toHaveLength(1);
    expect(t.lines).toEqual([]);
  });
});

describe("errors and logs", () => {
  it.each([
    [
      "a throwing provider",
      (t: ReturnType<typeof setup>) => {
        t.provider.poll = async () => {
          throw new Error("Basic s3cret");
        };
      },
      "warn poll failed: n1 a/r: the provider threw an error",
    ],
    [
      "a failed result",
      (t: ReturnType<typeof setup>) => {
        t.provider.poll = async () => fail("failed", "HTTP 500 for s3cret");
      },
      "warn poll failed: n1 a/r: HTTP 500 for ***",
    ],
    [
      "a throwing store read",
      (t: ReturnType<typeof setup>) => {
        vi.spyOn(t.store, "newestPrTime").mockImplementation(() => {
          throw new Error("disk I/O error");
        });
      },
      "warn poll failed: n1 a/r: disk I/O error",
    ],
    [
      "a throwing store write",
      (t: ReturnType<typeof setup>) => {
        vi.spyOn(t.store, "appendAll").mockImplementation(() => {
          throw new Error("disk full");
        });
      },
      "warn poll failed: n1 a/r: disk full",
    ],
    [
      "a throwing keyring",
      (t: ReturnType<typeof setup>) => {
        vi.mocked(t.keyring.get).mockRejectedValue(new Error("s3cret"));
      },
      "warn poll failed: n1 a/r: the keyring is not available",
    ],
  ])("warns once for %s and goes on", async (_name, breakIt, line) => {
    const t = setup();
    breakIt(t);
    t.poller.sync(one);
    await run();
    expect(t.lines).toEqual([line]);
    await run(240);
    expect(t.lines.length).toBeGreaterThan(1);
    expect(t.lines.join("\n")).not.toContain("s3cret");
  });

  it("writes one debug line per poll", async () => {
    const t = setup();
    t.provider.poll = async () => ({ ok: true, events: [event(1, "k1")] });
    t.poller.sync(one);
    await run();
    t.items.clear();
    await run(120);
    expect(t.lines).toEqual([
      "debug polled n1 a/r: 1 events",
      "debug polled n1 a/r: 0 events, no token",
    ]);
  });
});

describe("failed repos", () => {
  const failing: [string, (t: ReturnType<typeof setup>) => void][] = [
    [
      "a failed result",
      (t) => {
        t.provider.poll = async () => fail("failed");
      },
    ],
    [
      "a throwing provider",
      (t) => {
        t.provider.poll = async () => {
          throw new Error("down");
        };
      },
    ],
    [
      "a throwing keyring",
      (t) => {
        vi.mocked(t.keyring.get).mockRejectedValue(new Error("locked"));
      },
    ],
    [
      "a throwing store",
      (t) => {
        vi.spyOn(t.store, "appendAll").mockImplementation(() => {
          throw new Error("disk full");
        });
      },
    ],
  ];

  it.each(failing)(
    "lists a repo after 2 polls with %s",
    async (_n, breakIt) => {
      const t = setup();
      breakIt(t);
      t.poller.sync(one);
      await run();
      expect(t.poller.failedRepos()).toEqual([]);
      await run(240);
      expect(t.poller.failedRepos()).toEqual(["org/a/r"]);
    },
  );

  it("lists a repo without a token after the first poll", async () => {
    const t = setup();
    t.items.clear();
    t.poller.sync(one);
    await run();
    expect(t.poller.failedRepos()).toEqual(["org/a/r"]);
    // A failure right after is the second in a row.
    t.items.set("n1", "s3cret");
    t.provider.poll = async () => fail("failed");
    await run(120);
    expect(t.poller.failedRepos()).toEqual(["org/a/r"]);
  });

  it("drops a repo after one successful poll", async () => {
    const t = setup();
    t.provider.poll = async () => fail("failed");
    t.poller.sync(one);
    await run(240);
    t.provider.poll = async () => ({ ok: true, events: [] });
    await run(480);
    expect(t.poller.failedRepos()).toEqual([]);
    t.provider.poll = async () => fail("failed");
    await run(120);
    expect(t.poller.failedRepos()).toEqual([]);
  });

  it.each([
    ["left the config", config([]), []],
    ["got a new token", one, ["n1"]],
  ])("drops a repo that %s", async (_name, next, newTokens) => {
    const t = setup();
    t.items.clear();
    t.poller.sync(one);
    await run();
    t.items.set("n1", "n3w");
    t.provider.poll = never;
    t.poller.sync(next, newTokens);
    await run();
    expect(t.poller.failedRepos()).toEqual([]);
  });

  it("is empty before the first poll and without a keyring or provider", () => {
    const t = setup();
    t.poller.sync(one);
    expect(t.poller.failedRepos()).toEqual([]);
    const bare = createPoller(
      createLogger("debug", () => {}),
      t.store,
      t.states,
    );
    bare.sync(one);
    expect(bare.failedRepos()).toEqual([]);
  });

  it("lists a repo once for two connections that read it", async () => {
    const t = setup();
    t.items.set("n2", "s3cret");
    t.provider.poll = async () => fail("failed");
    const twice = config([project("p1", ["a/r"])]);
    twice.clients[0]?.connections?.push({
      id: "n2",
      provider: "azure-devops",
      organization: "org",
    });
    twice.projects[0]?.paths?.push({
      path: "/two",
      connectionId: "n2",
      repo: "a/r",
    });
    t.poller.sync(twice);
    await run(240);
    expect(t.polls).toHaveLength(4);
    expect(t.poller.failedRepos()).toEqual(["org/a/r"]);
  });
});

describe("pairs", () => {
  it("polls each pair once, at once", async () => {
    const t = setup();
    t.poller.sync(
      config([project("p1", ["a/r", "a/s"]), project("p2", ["a/r"])]),
    );
    await run();
    expect(t.polls.map((p) => p.repo)).toEqual(["a/r", "a/s"]);
  });

  it.each([
    ["the default", [undefined], 120],
    ["the shortest of its projects", [600, 200], 200],
    ["120 for a project without a value", [600, undefined], 120],
    ["never under 30", [5], 30],
    ["capped to what a timer takes", [1e12], 2147483.647],
  ])("waits %s", async (_name, values, seconds) => {
    const t = setup();
    t.poller.sync(
      config(
        values.map((pollSeconds, i) =>
          project(`p${i}`, ["a/r"], { pollSeconds }),
        ),
      ),
    );
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
    expect(t.polls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(t.polls).toHaveLength(2);
  });

  it("polls an added pair at once and stops a removed one", async () => {
    const t = setup();
    t.poller.sync(one);
    await run(10);
    t.poller.sync(config([project("p1", ["a/new"])]));
    await run(120);
    expect(t.polls.map((p) => [p.repo, p.at])).toEqual([
      ["a/r", 0],
      ["a/new", 10_000],
      ["a/new", 130_000],
    ]);
  });

  it("uses a new pollSeconds without an extra poll", async () => {
    const t = setup();
    t.poller.sync(one);
    await run(10);
    t.poller.sync(config([project("p1", ["a/r"], { pollSeconds: 30 })]));
    await run(30);
    expect(t.polls.map((p) => p.at)).toEqual([0, 40_000]);
  });

  it("skips a path without a known connection or a repo", async () => {
    const t = setup();
    t.poller.sync(
      config([
        {
          ...project("p1", []),
          paths: [
            { path: "/a", repo: "a/r" },
            { path: "/b", connectionId: "n1" },
            { path: "/c", connectionId: "other", repo: "a/r" },
          ],
        },
      ]),
    );
    await run(600);
    expect(t.polls).toEqual([]);
    expect(t.keyring.get).not.toHaveBeenCalled();
  });

  it("never overlaps the polls of one connection", async () => {
    const t = setup();
    const answers: (() => void)[] = [];
    t.provider.poll = () =>
      new Promise((r) => answers.push(() => r({ ok: true, events: [] })));
    t.poller.sync(config([project("p1", ["a/r", "a/s"])]));
    await run(600);
    expect(t.polls.map((p) => p.repo)).toEqual(["a/r"]);
    answers[0]?.();
    await run();
    expect(t.polls.map((p) => p.repo)).toEqual(["a/r", "a/s"]);
  });

  it("keeps one provider until the token or organization changes", async () => {
    const t = setup();
    t.poller.sync(config([project("p1", ["a/r", "a/s"])]));
    await run(120);
    expect(t.created).toEqual([["org", "s3cret"]]);
    t.items.set("n1", "n3w");
    await run(120);
    t.poller.sync(config([project("p1", ["a/r"])], "org2"));
    await run();
    expect(t.created).toEqual([
      ["org", "s3cret"],
      ["org", "n3w"],
      ["org2", "n3w"],
    ]);
  });

  it("restarts the pairs of a connection with a new token", async () => {
    const t = setup();
    t.provider.poll = never;
    t.poller.sync(one);
    await run();
    t.provider.poll = async () => ({ ok: true, events: [] });
    t.poller.sync(one, ["n1"]);
    expect(t.polls[0]?.signal.aborted).toBe(true);
  });
});
