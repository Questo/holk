import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HolkEvent, Provider } from "@holk/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Daemon, type DaemonOptions, startDaemon } from "./daemon.js";
import type { Notify } from "./notify.js";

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

let next = 0;
function event(
  kind: string,
  extra: Partial<Record<string, unknown>> = {},
  payload: object = {},
): HolkEvent {
  const n = ++next;
  return {
    time: Date.now() - 1000,
    kind,
    itemId: String(n),
    path: null,
    repo: "org/p/r",
    branch: null,
    dedupKey: `k${n}`,
    payload: {
      url: `https://example.test/${n}`,
      author: "Ann",
      title: `T${n}`,
      forMe: true,
      excerpt: "x",
      ...payload,
    },
    ...extra,
  } as HolkEvent;
}

type Result = Awaited<ReturnType<Provider["poll"]>>;
const ok = (...events: HolkEvent[]): Result => ({ ok: true, events });

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "holk-notify-"));
  const port = await freePort();
  const configPath = join(dir, "config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      port,
      logLevel: "debug",
      clients: [
        {
          id: "c1",
          name: "C",
          color: "#000000",
          connections: [
            { id: "n1", provider: "azure-devops", organization: "org" },
          ],
        },
      ],
      projects: [
        {
          id: "p1",
          clientId: "c1",
          name: "Proj",
          paths: [{ path: "/w", connectionId: "n1", repo: "p/r" }],
        },
      ],
    }),
  );
  const lines: string[] = [];
  const notify = vi.fn<Notify>();
  const opts: DaemonOptions = {
    configPath,
    dbPath: join(dir, "holk.db"),
    version: "1",
    logWrite: (l) => lines.push(l),
    logsDir: mkdtempSync(join(tmpdir(), "holk-emptylogs-")),
    notify,
  };
  /** Starts a daemon, waits for its first poll and returns it. */
  const run = async (result: Result, extra: Partial<DaemonOptions> = {}) => {
    const d = await startDaemon({
      ...opts,
      keyring: {
        get: async () => "s3cret",
        set: async () => {},
        delete: async () => {},
      },
      createProvider: () => ({
        check: async () => ({ ok: true }),
        poll: async () => result,
      }),
      ...extra,
    });
    running.push(d);
    const done = result.ok ? "debug polled" : "warn poll failed";
    const before = lines.filter((l) => l.startsWith(done)).length;
    await vi.waitFor(() =>
      expect(lines.filter((l) => l.startsWith(done)).length).toBeGreaterThan(
        before,
      ),
    );
    return d;
  };
  const news = async () =>
    (await fetch(`http://127.0.0.1:${port}/api/news`)).json();
  return { run, notify, lines, port, news, opts };
}

const sent = (notify: ReturnType<typeof vi.fn<Notify>>) =>
  notify.mock.calls.map(([m]) => m);

describe("notifications", () => {
  it.each([
    [
      "pr.review_requested",
      "Proj: Review requested",
      (t: string) => `Ann wants your review of “${t}”.`,
    ],
    [
      "pr.comment",
      "Proj: Comment on your PR",
      (t: string) => `Ann commented on “${t}”.`,
    ],
    [
      "pr.reply",
      "Proj: Reply to you",
      (t: string) => `Ann replied to you on “${t}”.`,
    ],
    [
      "pr.mention",
      "Proj: Mention",
      (t: string) => `Ann mentioned you in “${t}”.`,
    ],
  ])(
    "notifies %s with the SPEC text, URL and id",
    async (kind, title, body) => {
      const s = await setup();
      const e = event(kind);
      await s.run(ok(e));
      const [item] = (await s.news()).items;
      expect(sent(s.notify)).toEqual([
        {
          title,
          body: body((e.payload as { title: string }).title),
          url: (e.payload as { url: string }).url,
          id: item.id,
        },
      ]);
    },
  );

  it("notifies each of 3 items", async () => {
    const s = await setup();
    await s.run(
      ok(event("pr.comment"), event("pr.reply"), event("pr.mention")),
    );
    expect(sent(s.notify)).toHaveLength(3);
  });

  it("gives one summary for more than 3 items", async () => {
    const s = await setup();
    await s.run(
      ok(...[1, 2, 3, 4].map(() => event("pr.comment")), event("pr.vote")),
    );
    expect(sent(s.notify)).toStrictEqual([
      {
        title: "Proj: 4 pull request items",
        body: "Open the dashboard to see them.",
        url: `http://127.0.0.1:${s.port}/`,
      },
    ]);
  });

  it("notifies only new events, also after a restart", async () => {
    const s = await setup();
    const old = event("pr.comment");
    await (await s.run(ok(old))).close();
    s.notify.mockClear();
    const fresh = event("pr.comment");
    await s.run(ok(old, fresh));
    expect(sent(s.notify).map((m) => m.url)).toEqual([
      (fresh.payload as { url: string }).url,
    ]);
  });

  it("skips events that are not unread items for the user", async () => {
    const s = await setup();
    const closed = event("pr.review_requested");
    await s.run(
      ok(
        event("pr.vote", {}, { vote: "approved" }),
        event("pr.updated", {}, { change: "opened" }),
        event("pr.closed", { itemId: closed.itemId }, { outcome: "completed" }),
        closed,
        event("pr.comment", {}, { forMe: false }),
        event("pr.comment", { time: Date.now() - 15 * 24 * 60 * 60 * 1000 }),
        event("pr.comment", { repo: "org/p/other" }),
        event("session.waiting", { repo: null }, {}),
      ),
    );
    expect(s.notify).not.toHaveBeenCalled();
  });

  it("does not notify for a failed poll", async () => {
    const s = await setup();
    await s.run({ ok: false, reason: "failed", message: "boom" });
    expect(s.notify).not.toHaveBeenCalled();
  });

  it("warns once per failed call, without title or author, and the poll succeeds", async () => {
    const s = await setup();
    s.notify.mockImplementationOnce(() => {
      throw new Error("Ann T");
    });
    await s.run(ok(event("pr.comment"), event("pr.comment")));
    expect(s.notify).toHaveBeenCalledTimes(2);
    expect(s.lines.filter((l) => l.startsWith("warn "))).toEqual([
      "warn notification failed",
    ]);
    expect((await s.news()).failedRepos).toEqual([]);
  });

  it("polls as before without notify", async () => {
    const s = await setup();
    await s.run(ok(event("pr.comment")), { notify: undefined });
    expect((await s.news()).items).toHaveLength(1);
    expect(s.lines.filter((l) => l.startsWith("warn "))).toEqual([]);
  });
});

describe("markRead", () => {
  it("marks an item read and ignores an unknown id", async () => {
    const s = await setup();
    const d = await s.run(ok(event("pr.comment")));
    const [item] = (await s.news()).items;
    d.markRead("nope");
    d.markRead(item.id);
    expect((await s.news()).items).toMatchObject([{ read: true }]);
    expect(s.lines.filter((l) => l.startsWith("warn "))).toEqual([]);
  });

  it("logs one warning and does not throw when the write fails", async () => {
    const s = await setup();
    const d = await s.run(ok());
    await d.close();
    expect(() => d.markRead("1")).not.toThrow();
    expect(s.lines.filter((l) => l.startsWith("warn "))).toEqual([
      expect.stringMatching(/^warn mark read failed: /),
    ]);
  });
});
