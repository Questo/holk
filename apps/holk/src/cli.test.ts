import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Ctx, run } from "./cli.js";

let dir: string;
let out: string[];
let err: string[];
let port: number;
let trayStarts: Parameters<Ctx["startTray"]>[0][];
let trayStops: number;
let statusAtTrayStart: Promise<number> | undefined;
let opened: Parameters<Ctx["openUrl"]>[];

// A fake, so no test opens a real browser.
const fakeOpenUrl: Ctx["openUrl"] = (...args) => {
  opened.push(args);
};

// A fake, so no test reaches the session bus or shows an icon.
const fakeTray: Ctx["startTray"] = (o) => {
  trayStarts.push(o);
  statusAtTrayStart = fetch(`http://127.0.0.1:${port}/api/status`).then(
    (r) => r.status,
    () => 0,
  );
  return () => {
    trayStops++;
  };
};

let notifierStarts: Parameters<Ctx["startNotifier"]>[0][];
let notified: Parameters<ReturnType<Ctx["startNotifier"]>["notify"]>[0][];
/** For each notifier stop, the status of the server at that time. */
let notifierStops: Promise<number>[];

// A fake, so no test shows a real notification.
const fakeNotifier: Ctx["startNotifier"] = (o) => {
  notifierStarts.push(o);
  return {
    notify: (m) => void notified.push(m),
    stop: () => {
      notifierStops.push(
        fetch(`http://127.0.0.1:${port}/api/status`).then(
          (r) => r.status,
          () => 0,
        ),
      );
    },
  };
};

// Fakes, so no test reaches the real keyring or Azure DevOps.
const fakeKeyring: Ctx["keyring"] = {
  get: async () => undefined,
  set: async () => {},
  delete: async () => {},
};
const fakeCreateProvider: Ctx["createProvider"] = () => ({
  check: async () => ({ ok: true }),
  poll: async () => ({ ok: true, events: [] }),
});

const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

const ctx = (signal?: AbortSignal): Ctx => ({
  configDir: join(dir, "config"),
  dataDir: join(dir, "data"),
  version: "1.2.3",
  webDir: join(dir, "web"),
  out: (s) => out.push(s),
  err: (s) => err.push(s),
  signal,
  startTray: fakeTray,
  openUrl: fakeOpenUrl,
  startNotifier: fakeNotifier,
  keyring: fakeKeyring,
  createProvider: fakeCreateProvider,
  ...fakeInstall,
});

const never = () => {
  throw new Error("only for install");
};
// Fakes, so no test reaches the real settings file or systemd.
const fakeInstall = {
  settingsPath: "/nonexistent/settings.json",
  nodePath: "/nonexistent/node",
  distDir: "/nonexistent/holk/dist",
  env: {},
  ask: never,
  autostart: {
    planUnit: never,
    installUnit: never,
    startUnit: never,
    findUnit: never,
    removeUnit: never,
  },
};

const writeConfig = (text: string) => {
  rmSync(join(dir, "config"), { recursive: true, force: true });
  mkdirSync(join(dir, "config"), { recursive: true });
  writeFileSync(join(dir, "config", "config.json"), text);
};

async function waitUp() {
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/status`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  throw new Error("daemon did not start");
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "holk-cli-"));
  vi.stubEnv("HOME", dir);
  vi.stubEnv("USERPROFILE", dir);
  out = [];
  err = [];
  trayStarts = [];
  trayStops = 0;
  opened = [];
  notifierStarts = [];
  notified = [];
  notifierStops = [];
  statusAtTrayStart = undefined;
  port = await freePort();
  writeConfig(JSON.stringify({ port }));
  mkdirSync(join(dir, "web"));
  writeFileSync(join(dir, "web", "clients.html"), "the web app");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("start", () => {
  it("uses the temp folder as the home folder", () => {
    expect(homedir()).toBe(dir);
  });

  it("scans logs under the temp home folder", async () => {
    const logs = join(dir, ".claude", "projects", "p");
    mkdirSync(logs, { recursive: true });
    writeFileSync(
      join(logs, "s.jsonl"),
      `${JSON.stringify({
        type: "assistant",
        timestamp: "2026-01-02T03:04:05.000Z",
        sessionId: "s1",
        cwd: dir,
        message: { id: "m1", model: "m", usage: { input_tokens: 1 } },
      })}\n`,
    );
    const ac = new AbortController();
    const p = run(["start"], ctx(ac.signal));
    await waitUp();
    const count = () => {
      const db = new DatabaseSync(join(dir, "data", "holk.db"));
      try {
        return (
          db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }
        ).n;
      } finally {
        db.close();
      }
    };
    for (let i = 0; i < 200 && count() === 0; i++)
      await new Promise((r) => setTimeout(r, 20));
    expect(count()).toBe(1);
    ac.abort();
    expect(await p).toBe(0);
  });

  it("runs until signalled, then exits 0", async () => {
    const ac = new AbortController();
    const p = run(["start"], ctx(ac.signal));
    await waitUp();
    const res = await fetch(`http://127.0.0.1:${port}/api/status`);
    expect(await res.json()).toEqual({ name: "holk", version: "1.2.3" });
    ac.abort();
    expect(await p).toBe(0);
    await expect(
      fetch(`http://127.0.0.1:${port}/api/status`),
    ).rejects.toThrow();
  });

  it("serves the files of webDir", async () => {
    const ac = new AbortController();
    const p = run(["start"], ctx(ac.signal));
    await waitUp();
    const res = await fetch(`http://127.0.0.1:${port}/clients.html`);
    expect(await res.text()).toBe("the web app");
    ac.abort();
    expect(await p).toBe(0);
  });

  it("exits 0 when stopped through the API", async () => {
    const p = run(["start"], ctx(new AbortController().signal));
    await waitUp();
    await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST" });
    expect(await p).toBe(0);
  });

  it("exits non-zero with a message on invalid config", async () => {
    writeConfig("{ nope");
    expect(await run(["start"], ctx())).not.toBe(0);
    expect(err.join("")).toMatch(/Invalid config/);
  });

  it("exits non-zero with a message when the port is busy", async () => {
    const ac = new AbortController();
    const first = run(["start"], ctx(ac.signal));
    await waitUp();
    expect(await run(["start"], ctx())).not.toBe(0);
    expect(err.join("")).not.toBe("");
    ac.abort();
    await first;
  });
});

describe("keyring and provider", () => {
  const postToken = () =>
    fetch(`http://127.0.0.1:${port}/api/config`, {
      method: "POST",
      body: JSON.stringify({
        client: {
          id: "c1",
          name: "C1",
          connections: [
            {
              id: "n1",
              provider: "azure-devops",
              organization: "org",
              token: "s3cret",
            },
          ],
        },
      }),
    });

  it("gives the daemon the keyring and the provider factory", async () => {
    const set = vi.fn(async () => {});
    const createProvider = vi.fn(fakeCreateProvider);
    const ac = new AbortController();
    const p = run(["start"], {
      ...ctx(ac.signal),
      keyring: { ...fakeKeyring, set },
      createProvider,
    });
    await waitUp();
    expect((await postToken()).status).toBe(204);
    expect(set).toHaveBeenCalledWith("n1", "s3cret");
    await vi.waitFor(() =>
      expect(createProvider).toHaveBeenCalledWith("org", "s3cret"),
    );
    ac.abort();
    await p;
  });

  it("starts with a keyring that rejects, and a token save gives 503", async () => {
    const reject = vi.fn(async () => {
      throw new Error("keyring not available");
    });
    const ac = new AbortController();
    const p = run(["start"], {
      ...ctx(ac.signal),
      keyring: { get: reject, set: reject, delete: reject },
    });
    await waitUp();
    expect((await postToken()).status).toBe(503);
    expect(reject).toHaveBeenCalled();
    ac.abort();
    expect(await p).toBe(0);
  });

  it("does not compile a Ctx without them", () => {
    // tsc fails on an unused expect-error, so `pnpm build` checks this.
    const { keyring, createProvider, ...rest } = ctx();
    // @ts-expect-error keyring is required
    const noKeyring: Ctx = { ...rest, createProvider };
    // @ts-expect-error createProvider is required
    const noProvider: Ctx = { ...rest, keyring };
    expect([noKeyring, noProvider]).toHaveLength(2);
  });

  it("does not compile a Ctx without the install fields", () => {
    const { settingsPath, nodePath, distDir, env, ask, autostart, ...rest } =
      ctx();
    const all = { settingsPath, nodePath, distDir, env, ask, autostart };
    // @ts-expect-error settingsPath is required
    const a: Ctx = { ...rest, ...all, settingsPath: undefined };
    // @ts-expect-error nodePath is required
    const b: Ctx = { ...rest, ...all, nodePath: undefined };
    // @ts-expect-error distDir is required
    const c: Ctx = { ...rest, ...all, distDir: undefined };
    // @ts-expect-error env is required
    const d: Ctx = { ...rest, ...all, env: undefined };
    // @ts-expect-error ask is required
    const e: Ctx = { ...rest, ...all, ask: undefined };
    // @ts-expect-error autostart is required
    const f: Ctx = { ...rest, ...all, autostart: undefined };
    expect([a, b, c, d, e, f]).toHaveLength(6);
  });
});

describe("tray", () => {
  it("starts once, after the server listens", async () => {
    const ac = new AbortController();
    const p = run(["start"], ctx(ac.signal));
    await waitUp();
    expect(trayStarts).toHaveLength(1);
    expect(await statusAtTrayStart).toBe(200);
    ac.abort();
    await p;
  });

  it("stops when signalled", async () => {
    const ac = new AbortController();
    const p = run(["start"], ctx(ac.signal));
    await waitUp();
    expect(trayStops).toBe(0);
    ac.abort();
    expect(await p).toBe(0);
    expect(trayStops).toBe(1);
  });

  it("stops on holk stop", async () => {
    const p = run(["start"], ctx(new AbortController().signal));
    await waitUp();
    expect(await run(["stop"], ctx())).toBe(0);
    expect(await p).toBe(0);
    expect(trayStops).toBe(1);
  });

  it("writes a warning to stderr and keeps the daemon running", async () => {
    const ac = new AbortController();
    const p = run(["start"], ctx(ac.signal));
    await waitUp();
    trayStarts[0]?.warn("tray: no watcher");
    expect(err.join("")).toBe("tray: no watcher\n");
    const res = await fetch(`http://127.0.0.1:${port}/api/status`);
    expect(res.status).toBe(200);
    ac.abort();
    await p;
  });

  it("has Open dashboard first, then Quit", async () => {
    const ac = new AbortController();
    const p = run(["start"], ctx(ac.signal));
    await waitUp();
    expect(trayStarts[0]?.items?.map((i) => i.label)).toEqual([
      "Open dashboard",
      "Quit",
    ]);
    ac.abort();
    await p;
  });

  const click = (label: string) =>
    trayStarts[0]?.items?.find((i) => i.label === label)?.onClick();
  const quit = () => click("Quit");
  const exitCode = (p: Promise<number>) =>
    Promise.race([p, new Promise((r) => setTimeout(r, 1000, "still running"))]);

  it("Open dashboard opens the port the daemon listens on", async () => {
    const ac = new AbortController();
    const p = run(["start"], ctx(ac.signal));
    await waitUp();
    click("Open dashboard");
    // freePort() gives a port that is not the default
    expect(opened.map((o) => o[0])).toEqual([`http://127.0.0.1:${port}/`]);
    ac.abort();
    await p;
  });

  it("warns on stderr and keeps running when the browser fails", async () => {
    const ac = new AbortController();
    const p = run(["start"], {
      ...ctx(ac.signal),
      // Like the real openUrl: it warns and never throws.
      openUrl: (_url, warn) => warn("open url: xdg-open: ENOENT"),
    });
    await waitUp();
    click("Open dashboard");
    expect(err.join("")).toBe("open url: xdg-open: ENOENT\n");
    const res = await fetch(`http://127.0.0.1:${port}/api/status`);
    expect(res.status).toBe(200);
    ac.abort();
    await p;
  });

  it("Quit stops the server and the icon, then exits 0", async () => {
    const ac = new AbortController();
    const p = run(["start"], ctx(ac.signal));
    await waitUp();
    quit();
    expect(await exitCode(p)).toBe(0);
    expect(trayStops).toBe(1);
    await expect(
      fetch(`http://127.0.0.1:${port}/api/status`),
    ).rejects.toThrow();
  });

  it("ignores a second Quit and a Quit during shutdown", async () => {
    const ac = new AbortController();
    const p = run(["start"], ctx(ac.signal));
    await waitUp();
    ac.abort();
    quit();
    quit();
    expect(await exitCode(p)).toBe(0);
    quit();
    expect(trayStops).toBe(1);
    expect(err).toEqual([]);
  });

  it.each(["holk stop", "Ctrl+C"])(
    "%s still works when the tray fails to start",
    async (how) => {
      const ac = new AbortController();
      // Like the real tray: it warns, never throws, and returns a stop function.
      const p = run(["start"], {
        ...ctx(ac.signal),
        startTray: (o) => {
          o.warn("tray: failed");
          return () => {};
        },
      });
      await waitUp();
      if (how === "Ctrl+C") ac.abort();
      else expect(await run(["stop"], ctx())).toBe(0);
      expect(await exitCode(p)).toBe(0);
    },
  );

  it("does not start for status or stop", async () => {
    await run(["status"], ctx());
    await run(["stop"], ctx());
    expect(trayStarts).toHaveLength(0);
  });

  it("does not start when the config is invalid", async () => {
    writeConfig("{ nope");
    expect(await run(["start"], ctx())).toBe(1);
    expect(trayStarts).toHaveLength(0);
  });

  it("does not start when the port is busy", async () => {
    const busy = createServer();
    await new Promise<void>((r) => busy.listen(port, "127.0.0.1", r));
    expect(await run(["start"], ctx())).toBe(1);
    expect(trayStarts).toHaveLength(0);
    busy.close();
  });
});

describe("notifications", () => {
  const prUrl = "https://dev.azure.com/org/p/_git/r/pullrequest/1";

  // A real daemon that polls one new review request.
  const startWithNews = async (over: Partial<Ctx> = {}) => {
    writeConfig(
      JSON.stringify({
        port,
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
            name: "P1",
            paths: [{ path: dir, connectionId: "n1", repo: "p/r" }],
          },
        ],
      }),
    );
    const ac = new AbortController();
    const done = run(["start"], {
      ...ctx(ac.signal),
      keyring: { ...fakeKeyring, get: async () => "t" },
      createProvider: () => ({
        check: async () => ({ ok: true }),
        poll: async () => ({
          ok: true,
          events: [
            {
              kind: "pr.review_requested",
              time: Date.now(),
              itemId: "1",
              path: null,
              repo: "org/p/r",
              branch: null,
              dedupKey: "k1",
              payload: {
                url: prUrl,
                author: "Ann",
                title: "Fix",
                forMe: true,
              },
            },
          ],
        }),
      }),
      ...over,
    });
    await waitUp();
    await vi.waitFor(() => expect(notified).toHaveLength(1));
    return { ac, done };
  };

  const news = async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/news`);
    return ((await res.json()) as { items: { read: boolean }[] }).items;
  };

  it("forwards the message of the daemon unchanged", async () => {
    const { ac, done } = await startWithNews();
    expect(notified).toEqual([
      {
        title: "P1: Review requested",
        body: "Ann wants your review of “Fix”.",
        url: prUrl,
        id: expect.any(String),
      },
    ]);
    ac.abort();
    await done;
  });

  it("a click opens the URL and marks the item read", async () => {
    const { ac, done } = await startWithNews();
    notifierStarts[0]?.onClick({ url: prUrl, id: notified[0]?.id });
    expect(opened.map((o) => o[0])).toEqual([prUrl]);
    expect(await news()).toMatchObject([{ read: true }]);
    ac.abort();
    await done;
  });

  it("a click on a summary opens the URL and marks nothing", async () => {
    const { ac, done } = await startWithNews();
    notifierStarts[0]?.onClick({ url: `http://127.0.0.1:${port}/` });
    expect(opened.map((o) => o[0])).toEqual([`http://127.0.0.1:${port}/`]);
    expect(await news()).toMatchObject([{ read: false }]);
    ac.abort();
    await done;
  });

  it("writes warnings to stderr and keeps the daemon running", async () => {
    const { ac, done } = await startWithNews({
      // Like the real openUrl: it warns and never throws.
      openUrl: (_url, warn) => warn("open url: xdg-open: ENOENT"),
    });
    notifierStarts[0]?.warn("notify: no server");
    notifierStarts[0]?.onClick({ url: prUrl });
    expect(err.join("")).toBe(
      "notify: no server\nopen url: xdg-open: ENOENT\n",
    );
    expect((await fetch(`http://127.0.0.1:${port}/api/status`)).status).toBe(
      200,
    );
    ac.abort();
    await done;
  });

  it.each(["SIGINT or SIGTERM", "holk stop", "Quit"])(
    "stops once, after the daemon, on %s",
    async (how) => {
      const ac = new AbortController();
      const done = run(["start"], ctx(ac.signal));
      await waitUp();
      expect(notifierStops).toHaveLength(0);
      // index.ts turns both signals into an abort.
      if (how === "SIGINT or SIGTERM") ac.abort();
      else if (how === "holk stop") await run(["stop"], ctx());
      else trayStarts[0]?.items?.find((i) => i.label === "Quit")?.onClick();
      expect(await done).toBe(0);
      expect(await Promise.all(notifierStops)).toEqual([0]);
    },
  );

  it("does not start for status or stop", async () => {
    await run(["status"], ctx());
    await run(["stop"], ctx());
    expect(notifierStarts).toHaveLength(0);
  });
});

describe("status and stop", () => {
  it("status prints name and version", async () => {
    const ac = new AbortController();
    const p = run(["start"], ctx(ac.signal));
    await waitUp();
    expect(await run(["status"], ctx())).toBe(0);
    expect(out.join("")).toContain("holk 1.2.3");
    ac.abort();
    await p;
  });

  it("status fails clearly when not running", async () => {
    expect(await run(["status"], ctx())).not.toBe(0);
    expect(err.join("")).toMatch(/not running/);
  });

  it("stop shuts the daemon down", async () => {
    const p = run(["start"], ctx(new AbortController().signal));
    await waitUp();
    expect(await run(["stop"], ctx())).toBe(0);
    expect(await p).toBe(0);
  });

  it("stop fails clearly when not running", async () => {
    expect(await run(["stop"], ctx())).not.toBe(0);
    expect(err.join("")).toMatch(/not running/);
  });

  it("uses default port 24655 when config is missing", async () => {
    rmSync(join(dir, "config"), { recursive: true, force: true });
    // No real request: a daemon on this machine may hold the port.
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("refused"));
    await run(["status"], ctx());
    expect(fetch.mock.calls[0]?.[0]).toContain("127.0.0.1:24655/");
    expect(err.join("")).toContain("24655");
    fetch.mockRestore();
  });
});

describe("usage", () => {
  it.each([[[]], [["bogus"]]])(
    "prints usage and fails for %j",
    async (argv) => {
      expect(await run(argv, ctx())).not.toBe(0);
      expect(err.join("")).toMatch(/Usage: holk/);
    },
  );
});

describe("other services on the port", () => {
  const servers: ReturnType<typeof createHttp>[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) {
      s.closeAllConnections();
      s.close();
    }
  });
  const listen = (h: Parameters<typeof createHttp>[1]) =>
    new Promise<void>((res) => {
      const s = createHttp(h).listen(port, "127.0.0.1", () => res());
      servers.push(s);
    });

  it("status rejects a body without name holk", async () => {
    await listen((_q, r) => r.end("{}"));
    expect(await run(["status"], ctx())).not.toBe(0);
    expect(err.join("")).toMatch(/not holk/);
    expect(out.join("")).toBe("");
  });

  it("stop does not post shutdown to another service", async () => {
    const methods: string[] = [];
    await listen((q, r) => {
      methods.push(`${q.method} ${q.url}`);
      r.end("{}");
    });
    expect(await run(["stop"], ctx())).not.toBe(0);
    expect(err.join("")).toMatch(/not holk/);
    expect(methods).toEqual(["GET /api/status"]);
  });

  it("status ends on abort when the service never replies", async () => {
    await listen(() => {});
    const ac = new AbortController();
    const p = run(["status"], ctx(ac.signal));
    setTimeout(() => ac.abort(), 100);
    expect(await p).not.toBe(0);
  });

  it("status times out when the service never replies", async () => {
    await listen(() => {});
    expect(await run(["status"], ctx())).not.toBe(0);
    expect(err.join("")).toMatch(/not running|no reply/);
  }, 10000);
});
