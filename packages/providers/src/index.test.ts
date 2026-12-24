import type { CreateProvider } from "@holk/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAzureDevOps } from "./index.js";

const TOKEN = "secret-token";
const basic = `Basic ${Buffer.from(`:${TOKEN}`).toString("base64")}`;
const user = { authenticatedUser: { id: "1", providerDisplayName: "Ada" } };
const reply = (body: unknown = user, init?: ResponseInit) =>
  new Response(JSON.stringify(body), init);
const signal = () => new AbortController().signal;
const fake = (response = () => reply()) =>
  vi.fn<typeof fetch>(async () => response());

describe("createAzureDevOps check", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is a CreateProvider and accepts a real user", async () => {
    const create: CreateProvider = createAzureDevOps;
    expect(create).toBeTypeOf("function");
    const fetch = fake();
    const result = await createAzureDevOps("my-org1", TOKEN, fetch).check(
      signal(),
    );
    expect(result).toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://dev.azure.com/my-org1/_apis/connectionData");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Basic ${Buffer.from(`:${TOKEN}`).toString("base64")}`,
    );
  });

  it.each([401, 203, 301, 302, 307])("refuses status %i", async (status) => {
    const fetch = fake(() => reply(user, { status }));
    const result = await createAzureDevOps("org", TOKEN, fetch).check(signal());
    expect(result).toMatchObject({ ok: false, reason: "refused" });
    expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });

  it("refuses the Anonymous user", async () => {
    const fetch = fake(() =>
      reply({
        authenticatedUser: { id: "a", providerDisplayName: "Anonymous" },
      }),
    );
    const result = await createAzureDevOps("org", TOKEN, fetch).check(signal());
    expect(result).toMatchObject({ ok: false, reason: "refused" });
  });

  it.each([
    ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
    ["status 500", async () => reply(user, { status: 500 })],
    ["status 429", async () => reply(user, { status: 429 })],
    ["status 201", async () => reply(user, { status: 201 })],
    ["a body that is not JSON", async () => new Response("<html>")],
    ["a body without the user", async () => reply({})],
    ["a null body", async () => reply(null)],
  ])("fails on %s", async (_name, answer) => {
    const fetch = vi.fn<typeof globalThis.fetch>(answer);
    const result = await createAzureDevOps("org", TOKEN, fetch).check(signal());
    expect(result).toMatchObject({ ok: false, reason: "failed" });
  });

  // Behaves like the real fetch: it only ends when its signal aborts.
  const hanging = () =>
    vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          if (init?.signal?.aborted) reject(init.signal.reason);
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );

  it("fails on an abort", async () => {
    const controller = new AbortController();
    const provider = createAzureDevOps("org", TOKEN, hanging());
    const result = provider.check(controller.signal);
    controller.abort();
    expect(await result).toMatchObject({ ok: false, reason: "failed" });
  });

  it("fails a request after 60 s", async () => {
    vi.useFakeTimers();
    const provider = createAzureDevOps("org", TOKEN, hanging());
    let result: unknown;
    void provider.check(signal()).then((r) => {
      result = r;
    });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toMatchObject({ ok: false, reason: "failed" });
  });

  it.each([
    ["seconds", () => "30"],
    ["a date", () => new Date(Date.now() + 30_000).toUTCString()],
  ])("waits after Retry-After in %s, also on a 200", async (_name, header) => {
    vi.useFakeTimers({ now: 0 });
    let first = true;
    const fetch = fake(() => {
      const headers = first ? { "retry-after": header() } : undefined;
      first = false;
      return reply(user, { headers });
    });
    const provider = createAzureDevOps("org", TOKEN, fetch);
    await provider.check(signal());
    const second = provider.check(signal());
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await second).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("ends the Retry-After wait on an abort", async () => {
    vi.useFakeTimers();
    const fetch = fake(() => reply(user, { headers: { "retry-after": "30" } }));
    const provider = createAzureDevOps("org", TOKEN, fetch);
    await provider.check(signal());
    const controller = new AbortController();
    let result: unknown;
    void provider.check(controller.signal).then((r) => {
      result = r;
    });
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toMatchObject({ ok: false, reason: "failed" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the longer wait when a shorter Retry-After comes later", async () => {
    vi.useFakeTimers({ now: 0 });
    const waits = ["30", "1"];
    const fetch = fake(() => {
      const wait = waits.shift();
      return reply(user, {
        headers: wait ? { "retry-after": wait } : undefined,
      });
    });
    const provider = createAzureDevOps("org", TOKEN, fetch);
    await Promise.all([provider.check(signal()), provider.check(signal())]);
    const next = provider.check(signal());
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await next).toEqual({ ok: true });
  });

  it.each([
    [8_300_000, { ok: true }],
    [8_400_000, { ok: false, reason: "failed" }],
  ])("reads a body of about %i bytes as %o", async (size, expected) => {
    const fetch = fake(() => reply({ ...user, padding: "x".repeat(size) }));
    const result = await createAzureDevOps("org", TOKEN, fetch).check(signal());
    expect(result).toMatchObject(expected);
  });

  it.each([401, 203, 302, 500])("cancels the body on %i", async (status) => {
    const cancel = vi.fn();
    const fetch = fake(
      () => new Response(new ReadableStream({ cancel }), { status }),
    );
    await createAzureDevOps("org", TOKEN, fetch).check(signal());
    expect(cancel).toHaveBeenCalled();
  });

  it.each(["", "a/b", "a.b", "org?x=1", "a b", "org\n"])(
    "fails on the organization %j with no request",
    async (organization) => {
      const fetch = fake();
      const provider = createAzureDevOps(organization, TOKEN, fetch);
      const result = await provider.check(signal());
      expect(result).toMatchObject({ ok: false, reason: "failed" });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["a fetch error", () => Promise.reject(new Error(`bad header ${basic}`))],
    ["a parse error", async () => new Response(`${TOKEN} ${basic}`)],
    ["status 401", async () => reply(TOKEN, { status: 401 })],
    ["status 500", async () => reply(TOKEN, { status: 500 })],
  ])("keeps the token out of the message on %s", async (_name, answer) => {
    const fetch = vi.fn<typeof globalThis.fetch>(answer);
    const result = await createAzureDevOps("org", TOKEN, fetch).check(signal());
    const message = result.ok ? "" : result.message;
    expect(message).not.toBe("");
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain(basic.slice("Basic ".length));
  });
});

describe("createAzureDevOps poll", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const ME = "me-id";
  const CLOSED = "2026-12-20T10:00:00Z";
  const me = { authenticatedUser: { id: ME, providerDisplayName: "Ada" } };
  const pr = (id: number, extra: object = {}) => ({
    pullRequestId: id,
    title: `PR ${id}`,
    creationDate: "2026-12-01T08:00:00Z",
    createdBy: { id: "bob-id", displayName: "Bob" },
    reviewers: [],
    ...extra,
  });
  const reviewer = (id: string, vote: number, extra: object = {}) => ({
    id,
    displayName: id,
    vote,
    ...extra,
  });
  type Lists = Partial<Record<"active" | "completed" | "abandoned", unknown[]>>;
  type Threads = Record<number, unknown[]>;
  // Serves connectionData, the threads by PR ID, and pages of the PR lists,
  // as $top and $skip ask.
  const azure = (lists: Lists = {}, threads: Threads = {}) =>
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/connectionData")) return reply(me);
      const id = /\/pullrequests\/(\d+)\/threads$/.exec(url.pathname)?.[1];
      if (id) return reply({ value: threads[Number(id)] ?? [] });
      const status = url.searchParams.get(
        "searchCriteria.status",
      ) as keyof Lists;
      const skip = Number(url.searchParams.get("$skip"));
      const top = Number(url.searchParams.get("$top"));
      return reply({ value: (lists[status] ?? []).slice(skip, skip + top) });
    });
  const poll = (
    lists: Lists = {},
    repo = "proj/repo",
    fetch = azure(lists),
    abort = signal(),
  ) => createAzureDevOps("org", TOKEN, fetch).poll(repo, 0, abort);
  const events = async (lists: Lists, repo?: string) => {
    const result = await poll(lists, repo);
    expect(result).toMatchObject({ ok: true });
    return result.ok ? result.events : [];
  };

  it("requests the user and the three lists one at a time, all pages", async () => {
    let open = 0;
    let most = 0;
    const serve = azure({
      active: Array.from({ length: 101 }, (_, i) => pr(i)),
    });
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setImmediate(resolve));
      open--;
      return serve(input, init);
    });
    const since = Date.UTC(2026, 11, 1);
    const result = await createAzureDevOps("org", TOKEN, fetch).poll(
      "proj/repo",
      since,
      signal(),
    );
    expect(result.ok && result.events).toHaveLength(101);
    expect(most).toBe(1);
    const urls = fetch.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter((u) => !u.pathname.endsWith("/threads"));
    expect(
      urls.map((u) => [
        u.searchParams.get("searchCriteria.status"),
        u.searchParams.get("$skip"),
        u.searchParams.get("searchCriteria.minTime"),
        u.searchParams.get("searchCriteria.queryTimeRangeType"),
      ]),
    ).toEqual([
      [null, null, null, null],
      ["active", "0", null, null],
      ["active", "100", null, null],
      ["completed", "0", "2026-12-01T00:00:00.000Z", "closed"],
      ["abandoned", "0", "2026-12-01T00:00:00.000Z", "closed"],
    ]);
    expect(urls[1]?.pathname).toBe(
      "/org/proj/_apis/git/repositories/repo/pullrequests",
    );
  });

  it("reads the threads of every PR, one request at a time", async () => {
    let open = 0;
    let most = 0;
    const serve = azure({
      active: [pr(1)],
      completed: [pr(2, { closedDate: CLOSED })],
      abandoned: [pr(3, { closedDate: CLOSED })],
    });
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setImmediate(resolve));
      open--;
      return serve(input, init);
    });
    await poll({}, "proj/repo", fetch);
    expect(most).toBe(1);
    const base =
      "https://dev.azure.com/org/proj/_apis/git/repositories/repo/pullrequests";
    expect(fetch.mock.calls.slice(4).map(([url]) => url)).toEqual(
      [1, 2, 3].map((id) => `${base}/${id}/threads?api-version=7.1`),
    );
  });

  const mineBy = { id: ME, displayName: "Ada" };
  const comment = (id: number, extra: object = {}) => ({
    id,
    author: { id: "bob-id", displayName: "Bob" },
    content: `comment ${id}`,
    publishedDate: "2026-12-02T09:00:00Z",
    commentType: "text",
    ...extra,
  });
  const thread = (id: number, comments: unknown[], extra: object = {}) => ({
    id,
    publishedDate: "2026-12-03T09:00:00Z",
    comments,
    ...extra,
  });
  // The events of the comments of one PR, as [marker, kind, forMe].
  const comments = async (threads: unknown[], createdBy?: object) => {
    const lists = { active: [pr(1, createdBy && { createdBy })] };
    const result = await poll(lists, "proj/repo", azure(lists, { 1: threads }));
    expect(result).toMatchObject({ ok: true });
    return (result.ok ? result.events : [])
      .slice(1)
      .map((e) => [
        JSON.parse(e.dedupKey ?? "[]")[5],
        e.kind,
        "forMe" in e.payload && e.payload.forMe,
      ]);
  };

  it.each([
    ["their PR", undefined, false],
    ["my PR", mineBy, true],
  ])("gives one kind per comment on %s", async (_name, createdBy, forMe) => {
    const mention = `hi @<${ME.toUpperCase()}>`;
    expect(
      await comments(
        [
          thread(5, [
            comment(1),
            comment(2, { author: mineBy }),
            comment(3),
            comment(4, { content: mention }),
          ]),
          thread(6, [comment(1, { content: `@<${ME}>` })]),
        ],
        createdBy,
      ),
    ).toEqual([
      ["5:1", "pr.comment", forMe],
      ["5:2", "pr.comment", false],
      ["5:3", "pr.reply", true],
      ["5:4", "pr.mention", true],
      ["6:1", "pr.mention", true],
    ]);
  });

  it("counts only text comments that are not deleted", async () => {
    expect(
      await comments([
        thread(5, [
          // My system comment does not make a later comment a reply.
          comment(1, { isDeleted: true, content: undefined }),
          comment(2, { author: mineBy, commentType: "system" }),
          comment(3),
          comment(4, { commentType: "codeChange" }),
        ]),
      ]),
    ).toEqual([["5:3", "pr.comment", false]]);
  });

  it("never sets forMe on my own comment", async () => {
    expect(
      await comments(
        [
          thread(5, [
            comment(1, { author: mineBy }),
            comment(2, { author: mineBy }),
            comment(3, { author: mineBy, content: `@<${ME}>` }),
          ]),
        ],
        mineBy,
      ),
    ).toEqual([
      ["5:1", "pr.comment", false],
      ["5:2", "pr.reply", false],
      ["5:3", "pr.mention", false],
    ]);
  });

  it("gives pr.updated (updated) for a RefUpdate thread", async () => {
    const push = thread(9, [comment(1, { commentType: "system" })], {
      properties: { CodeReviewThreadType: { $value: "RefUpdate" } },
    });
    const vote = thread(10, [comment(1, { commentType: "system" })], {
      properties: { CodeReviewThreadType: { $value: "VoteUpdate" } },
    });
    const lists = { active: [pr(1, { createdBy: mineBy })] };
    const result = await poll(
      lists,
      "proj/repo",
      azure(lists, { 1: [push, vote] }),
    );
    const found = result.ok ? result.events.slice(1) : [];
    expect(found).toEqual([
      expect.objectContaining({
        time: Date.parse("2026-12-03T09:00:00Z"),
        kind: "pr.updated",
        dedupKey: JSON.stringify([
          "azure-devops",
          "org",
          "org/proj/repo",
          "1",
          "pr.updated",
          "9",
        ]),
        payload: expect.objectContaining({
          author: "Bob",
          forMe: false,
          change: "updated",
        }),
      }),
    ]);
  });

  it("names the pusher, not the service account that wrote the thread", async () => {
    const push = thread(9, [comment(1, { commentType: "system" })], {
      properties: {
        CodeReviewThreadType: { $value: "RefUpdate" },
        CodeReviewRefUpdatedByDisplayName: { $value: "Eve" },
      },
    });
    const lists = { active: [pr(1)] };
    const result = await poll(lists, "proj/repo", azure(lists, { 1: [push] }));
    expect(result.ok && result.events.at(-1)?.payload).toEqual(
      expect.objectContaining({ author: "Eve" }),
    );
  });

  it("cuts the excerpt at 200 characters, with a key per thread", async () => {
    const long = `${"x".repeat(199)}\u{1f600}tail`;
    const threads = [
      thread(5, [comment(1, { content: long })]),
      thread(6, [comment(1, { content: long })]),
    ];
    const lists = { active: [pr(1)] };
    const result = await poll(lists, "proj/repo", azure(lists, { 1: threads }));
    const found = result.ok ? result.events.slice(1) : [];
    expect(
      found.map((e) => "excerpt" in e.payload && e.payload.excerpt),
    ).toEqual(Array(2).fill(`${"x".repeat(199)}\u{1f600}`));
    expect(found[0]?.time).toBe(Date.parse("2026-12-02T09:00:00Z"));
    expect(new Set(found.map((e) => e.dedupKey)).size).toBe(2);
  });

  it.each([
    ["refused", "status 401", async () => reply({}, { status: 401 })],
    ["failed", "status 500", async () => reply({}, { status: 500 })],
    ["failed", "no JSON", async () => new Response("<html>")],
    ["failed", "no list", async () => reply({})],
    ...[
      null,
      { id: "5" },
      { comments: undefined },
      { comments: [null] },
      { comments: [comment(1, { id: "1" })] },
      { comments: [comment(1, { author: null })] },
      { comments: [comment(1, { content: undefined })] },
      { comments: [comment(1, { publishedDate: "soon" })] },
      {
        properties: { CodeReviewThreadType: { $value: "RefUpdate" } },
        publishedDate: undefined,
      },
      {
        properties: { CodeReviewThreadType: { $value: "RefUpdate" } },
        comments: [{}],
      },
    ].map(
      (bad) =>
        [
          "failed",
          `the thread ${JSON.stringify(bad)}`,
          async () => reply({ value: [bad && thread(5, [comment(1)], bad)] }),
        ] as const,
    ),
  ] as const)(
    "is %s on a thread request with %s, with no events",
    async (reason, _name, answer) => {
      const serve = azure({ active: [pr(1), pr(2)] });
      // The first PR is fine, so its events must be lost.
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) =>
        String(input).includes("/2/threads") ? answer() : serve(input, init),
      );
      // ADR 0007: poll resolves with a failure and never rejects.
      await expect(poll({}, "proj/repo", fetch)).resolves.toEqual({
        ok: false,
        reason,
        message: expect.any(String),
      });
    },
  );

  it("gives no event for a thread with no comments", async () => {
    const refUpdate = {
      properties: { CodeReviewThreadType: { $value: "RefUpdate" } },
    };
    expect(await comments([thread(5, []), thread(6, [], refUpdate)])).toEqual(
      [],
    );
  });

  it("leaves thread events dated after the poll time to a later poll", async () => {
    const now = Date.parse("2026-12-02T09:00:00Z");
    vi.useFakeTimers({ now });
    const later = "2026-12-02T09:00:00.001Z";
    const threads = [
      thread(5, [comment(1), comment(2, { publishedDate: later })]),
      thread(6, [comment(1, { commentType: "system" })], {
        publishedDate: later,
        properties: { CodeReviewThreadType: { $value: "RefUpdate" } },
      }),
    ];
    const markers = async () =>
      (await comments(threads)).map(([marker]) => marker);
    expect(await markers()).toEqual(["5:1"]);
    vi.setSystemTime(now + 1);
    expect(await markers()).toEqual(["5:1", "5:2", "6"]);
  });

  it("leaves a new PR and a whole closed PR after the poll time", async () => {
    const now = Date.parse("2026-12-02T09:00:00Z");
    vi.useFakeTimers({ now });
    const later = "2026-12-02T09:00:00.001Z";
    const lists = {
      active: [pr(1, { creationDate: later, reviewers: [reviewer("eve", 0)] })],
      completed: [
        pr(2, { closedDate: later, reviewers: [reviewer("eve", 10)] }),
      ],
    };
    const found = async () => {
      const result = await poll(
        lists,
        "proj/repo",
        azure(lists, { 2: [thread(5, [comment(1)])] }),
      );
      return result.ok
        ? result.events.map((e) => `${e.itemId} ${e.kind}`)
        : result;
    };
    expect(await found()).toEqual(["1 pr.review_requested"]);
    vi.setSystemTime(now + 1);
    expect(await found()).toEqual([
      "1 pr.updated",
      "1 pr.review_requested",
      "2 pr.updated",
      "2 pr.vote",
      "2 pr.closed",
      "2 pr.comment",
    ]);
  });

  it("keeps a reply a reply after my comment is deleted", async () => {
    const gone = { isDeleted: true, content: undefined };
    expect(
      await comments([
        thread(5, [comment(1, { ...gone, author: mineBy }), comment(2)]),
        thread(6, [comment(1, { ...gone, author: undefined }), comment(2)]),
      ]),
    ).toEqual([
      ["5:2", "pr.reply", true],
      ["6:2", "pr.comment", false],
    ]);
  });

  it("maps PRs to events with the marker and forMe of ADR 0007", async () => {
    const result = await events({
      active: [pr(1, { reviewers: [reviewer(ME, 0), reviewer("eve", 0)] })],
      completed: [pr(2, { closedDate: CLOSED })],
      abandoned: [
        pr(3, {
          closedDate: CLOSED,
          createdBy: { id: ME, displayName: "Ada" },
          reviewers: [reviewer("eve", 0), reviewer(ME, 10)],
        }),
      ],
    });
    expect(
      result.map((e) => [
        e.itemId,
        e.kind,
        JSON.parse(e.dedupKey ?? "[]")[5],
        "forMe" in e.payload && e.payload.forMe,
      ]),
    ).toEqual([
      ["1", "pr.updated", "opened", false],
      ["1", "pr.review_requested", ME, true],
      ["1", "pr.review_requested", "eve", false],
      ["2", "pr.updated", "opened", false],
      ["2", "pr.closed", `completed:${CLOSED}`, false],
      ["3", "pr.updated", "opened", false],
      ["3", "pr.vote", `${ME}:10`, false],
      ["3", "pr.closed", `abandoned:${CLOSED}`, false],
    ]);
    expect(result[0]?.time).toBe(Date.parse("2026-12-01T08:00:00Z"));
    expect(result[4]).toMatchObject({
      time: Date.parse(CLOSED),
      payload: { outcome: "completed" },
    });
  });

  it.each([
    [10, "approved"],
    [5, "approved"],
    [-5, "rejected"],
    [-10, "rejected"],
    [0, undefined],
  ])("maps the vote %i to %s", async (vote, expected) => {
    const result = await events({
      completed: [
        pr(1, {
          closedDate: CLOSED,
          createdBy: { id: ME, displayName: "Ada" },
          reviewers: [reviewer("eve", vote)],
        }),
      ],
    });
    const found = result.find((e) => e.kind === "pr.vote");
    expect(found?.payload).toEqual(
      expected && expect.objectContaining({ vote: expected, forMe: true }),
    );
  });

  it("gives a vote event for every reviewer with a vote, teams too", async () => {
    const result = await events({
      active: [
        pr(1, {
          reviewers: [
            reviewer("team", 10, { isContainer: true }),
            reviewer("eve", 10),
          ],
        }),
      ],
    });
    expect(
      result.filter((e) => e.kind === "pr.vote").map((e) => e.payload.author),
    ).toEqual(["team", "eve"]);
  });

  it("fills the row and builds the url from the config, encoded", async () => {
    const [event] = await events({ active: [pr(7)] }, "my project/re?po#1");
    expect(event).toEqual({
      time: Date.parse("2026-12-01T08:00:00Z"),
      kind: "pr.updated",
      itemId: "7",
      repo: "org/my project/re?po#1",
      path: null,
      branch: null,
      dedupKey: JSON.stringify([
        "azure-devops",
        "org",
        "org/my project/re?po#1",
        "7",
        "pr.updated",
        "opened",
      ]),
      payload: {
        url: "https://dev.azure.com/org/my%20project/_git/re%3Fpo%231/pullrequest/7",
        author: "Bob",
        title: "PR 7",
        forMe: false,
        change: "opened",
      },
    });
  });

  it("gives votes the poll time, or closedDate, and stable keys", async () => {
    const start = Date.parse(CLOSED);
    vi.useFakeTimers({ now: start + 1000 });
    const lists = {
      active: [pr(1, { reviewers: [reviewer("eve", 10)] })],
      completed: [
        pr(2, { closedDate: CLOSED, reviewers: [reviewer("eve", 10)] }),
      ],
    };
    const first = await events(lists);
    vi.setSystemTime(start + 2000);
    const second = await events(lists);
    const votes = (list: typeof first) =>
      list.filter((e) => e.kind === "pr.vote").map((e) => e.time);
    expect(votes(first)).toEqual([start + 1000, start]);
    expect(votes(second)).toEqual([start + 2000, start]);
    expect(second.map((e) => e.dedupKey)).toEqual(first.map((e) => e.dedupKey));
  });

  it.each(["", "repo", "a/b/c", "/repo", "proj/", "../repo", "proj/."])(
    "fails on the repo %j with no request",
    async (repo) => {
      const fetch = azure();
      const result = await poll({}, repo, fetch);
      expect(result).toMatchObject({
        ok: false,
        reason: "failed",
        message: expect.stringContaining("<project>/<repository>"),
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  // The abandoned list is the last request, so the events before it must be lost.
  const lastAnswers = (answer: () => Promise<Response>) => {
    const serve = azure({ active: [pr(1)] });
    return vi.fn<typeof globalThis.fetch>(async (input, init) =>
      String(input).includes("=abandoned") ? answer() : serve(input, init),
    );
  };

  it.each([
    ["refused", "status 401", async () => reply({}, { status: 401 })],
    ["refused", "a redirect", async () => reply({}, { status: 302 })],
    ["failed", "status 500", async () => reply({}, { status: 500 })],
    ["failed", "a network error", () => Promise.reject(new Error(basic))],
    ["failed", "no JSON", async () => new Response("<html>")],
    ["failed", "a null body", async () => reply(null)],
    ["failed", "no list", async () => reply({})],
    [
      "failed",
      "a page over the size cap",
      async () => reply({ value: [], padding: "x".repeat(8_400_000) }),
    ],
    ["failed", "a null PR", async () => reply({ value: [null] })],
    ...[
      { pullRequestId: "1" },
      { title: 1 },
      { creationDate: "soon" },
      { createdBy: null },
      { createdBy: { id: "x" } },
      { reviewers: {} },
      { reviewers: [null] },
      { reviewers: [{ id: "x", displayName: "x", vote: 3 }] },
      { closedDate: undefined },
    ].map(
      (bad) =>
        [
          "failed",
          `a PR with ${JSON.stringify(bad)}`,
          async () => reply({ value: [pr(2, { closedDate: CLOSED, ...bad })] }),
        ] as const,
    ),
  ] as const)("is %s on %s, with no events", async (reason, _name, answer) => {
    const fetch = lastAnswers(answer);
    const result = await poll({}, "proj/repo", fetch);
    expect(result).toEqual({ ok: false, reason, message: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain(basic.slice("Basic ".length));
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("is refused for the Anonymous user, with no list request", async () => {
    const fetch = fake(() =>
      reply({
        authenticatedUser: { id: "a", providerDisplayName: "Anonymous" },
      }),
    );
    const result = await poll({}, "proj/repo", fetch);
    expect(result).toMatchObject({ ok: false, reason: "refused" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("fails on an abort between requests", async () => {
    const controller = new AbortController();
    const fetch = lastAnswers(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    const result = await poll({}, "proj/repo", fetch, controller.signal);
    expect(result).toMatchObject({ ok: false, reason: "failed" });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("gives no events with no PRs", async () => {
    expect(await poll()).toEqual({ ok: true, events: [] });
  });

  // Answers every list request with the same page, however far $skip is.
  const endless = (size: number, stopAfter = Number.POSITIVE_INFINITY) => {
    const page = Array.from({ length: size }, (_, i) => pr(i));
    let lists = 0;
    return vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes("connectionData")) return reply(me);
      return reply({ value: ++lists > stopAfter ? [] : page });
    });
  };

  it("fails a list that does not end within 100 pages", async () => {
    const fetch = endless(100, 150);
    const result = await poll({}, "proj/repo", fetch);
    expect(result).toMatchObject({ ok: false, reason: "failed" });
    expect(fetch).toHaveBeenCalledTimes(101);
  });

  it("fails a page with more items than asked for", async () => {
    const fetch = endless(101, 1);
    const result = await poll({}, "proj/repo", fetch);
    expect(result).toMatchObject({ ok: false, reason: "failed" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("takes the poll time before the first request", async () => {
    vi.useFakeTimers({ now: 1000 });
    const serve = azure({
      active: [pr(1, { reviewers: [reviewer("eve", 10), reviewer(ME, 0)] })],
    });
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      vi.setSystemTime(Date.now() + 5000);
      return serve(input, init);
    });
    const result = await poll({}, "proj/repo", fetch);
    expect(
      result.ok &&
        result.events
          .filter((e) => e.kind !== "pr.updated")
          .map((e) => [e.kind, e.time]),
    ).toEqual([
      ["pr.vote", 1000],
      ["pr.review_requested", 1000],
    ]);
  });

  it("is not forMe when I review my own PR", async () => {
    const result = await events({
      active: [
        pr(1, {
          createdBy: { id: ME, displayName: "Ada" },
          reviewers: [reviewer(ME, 0)],
        }),
      ],
    });
    expect(
      result.find((e) => e.kind === "pr.review_requested")?.payload.forMe,
    ).toBe(false);
  });
});
