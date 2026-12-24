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
    [1_000_000, { ok: true }],
    [1_100_000, { ok: false, reason: "failed" }],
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

  it("answers poll with not implemented", async () => {
    const provider = createAzureDevOps("org", TOKEN, fake());
    expect(await provider.poll("project/repo", 0, signal())).toEqual({
      ok: false,
      reason: "failed",
      message: "not implemented",
    });
  });
});
