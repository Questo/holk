import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAzureDevOps } from "../../src/index.js";

// The real built-in fetch against a local server: only the origin is rewritten.
const TOKEN = "integration-token";
const user = JSON.stringify({
  authenticatedUser: { id: "1", providerDisplayName: "Ada" },
});
const signal = () => new AbortController().signal;
let server: Server | undefined;

async function local(handler: RequestListener) {
  const s = createServer(handler);
  server = s;
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const toLocal: typeof fetch = (url, init) =>
    fetch(String(url).replace("https://dev.azure.com", origin), init);
  return createAzureDevOps("org", TOKEN, toLocal);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  server?.closeAllConnections();
  server?.close();
});

describe("Azure DevOps check over real HTTP", () => {
  it("sends the Basic header and accepts a real user", async () => {
    const seen: string[] = [];
    const provider = await local((req, res) => {
      seen.push(`${req.url} ${req.headers.authorization}`);
      res.end(user);
    });
    expect(await provider.check(signal())).toEqual({ ok: true });
    const basic = Buffer.from(`:${TOKEN}`).toString("base64");
    expect(seen).toEqual([`/org/_apis/connectionData Basic ${basic}`]);
  });

  it.each([301, 302, 303, 307, 308])(
    "refuses a %i redirect without following it",
    async (status) => {
      let requests = 0;
      const provider = await local((_req, res) => {
        requests++;
        res.writeHead(status, { location: "/signin" }).end();
      });
      expect(await provider.check(signal())).toMatchObject({
        reason: "refused",
      });
      expect(requests).toBe(1);
    },
  );

  it("fails on an abort while the body is read", async () => {
    const controller = new AbortController();
    const provider = await local((_req, res) => {
      res.writeHead(200).write("{");
      setTimeout(() => controller.abort(), 50);
    });
    expect(await provider.check(controller.signal)).toMatchObject({
      reason: "failed",
    });
  });

  it("fails after 60 s when the body never ends", async () => {
    let started: () => void = () => {};
    const headersSent = new Promise<void>((resolve) => {
      started = resolve;
    });
    const provider = await local((_req, res) => {
      res.writeHead(200).write("{", () => started());
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const result = provider.check(signal());
    await headersSent;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await result).toMatchObject({ reason: "failed" });
  });

  it("fails when the connection is dropped", async () => {
    const provider = await local((req) => req.socket.destroy());
    expect(await provider.check(signal())).toMatchObject({ reason: "failed" });
  });

  it("waits for Retry-After sent on a 429", async () => {
    const times: number[] = [];
    const provider = await local((_req, res) => {
      times.push(performance.now());
      if (times.length === 1) res.writeHead(429, { "retry-after": "1" }).end();
      else res.end(user);
    });
    expect(await provider.check(signal())).toMatchObject({ reason: "failed" });
    expect(await provider.check(signal())).toEqual({ ok: true });
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(990);
  });

  it("makes no request when the signal is already aborted", async () => {
    let requests = 0;
    const provider = await local((_req, res) => {
      requests++;
      res.end(user);
    });
    expect(await provider.check(AbortSignal.abort())).toMatchObject({
      reason: "failed",
    });
    expect(requests).toBe(0);
  });

  it("uses the built-in fetch when none is given", async () => {
    const stub = vi.fn<typeof fetch>(async () => new Response(user));
    vi.stubGlobal("fetch", stub);
    expect(await createAzureDevOps("org", TOKEN).check(signal())).toEqual({
      ok: true,
    });
    expect(stub).toHaveBeenCalledTimes(1);
  });
});
