import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  type CreateProvider,
  type HolkEvent,
  type HookKind,
  type HookPost,
  KINDS,
  type Kind,
  type Provider,
  type ProviderBase,
  type ProviderFailure,
} from "./index.js";

const base = {
  time: 1,
  itemId: "1",
  path: null,
  repo: null,
  branch: null,
  dedupKey: null,
};
const pb: ProviderBase = { url: "u", author: "a", title: "t", forMe: true };

describe("KINDS", () => {
  it("lists the 13 kinds of ADR 0002", () => {
    expect([...KINDS]).toEqual([
      "session.started",
      "session.stopped",
      "session.prompt",
      "session.idle",
      "session.waiting",
      "session.message",
      "pr.updated",
      "pr.review_requested",
      "pr.comment",
      "pr.reply",
      "pr.mention",
      "pr.vote",
      "pr.closed",
    ]);
    expectTypeOf<Kind>().toEqualTypeOf<(typeof KINDS)[number]>();
  });
});

describe("HolkEvent", () => {
  it("narrows payload on kind", () => {
    const ok: HolkEvent[] = [
      { ...base, kind: "session.idle", payload: {} },
      {
        ...base,
        kind: "session.message",
        payload: {
          model: "m",
          input: 1,
          output: 2,
          cacheWrite: 3,
          cacheRead: 4,
        },
      },
      { ...base, kind: "pr.vote", payload: { ...pb, vote: "approved" } },
    ];
    expect(ok).toHaveLength(3);
    const bad: HolkEvent = {
      ...base,
      kind: "pr.vote",
      // @ts-expect-error wrong payload for the kind
      payload: { ...pb, vote: "maybe" },
    };
    // @ts-expect-error missing excerpt
    const bad2: HolkEvent = { ...base, kind: "pr.comment", payload: pb };
    expect([bad, bad2]).toHaveLength(2);
  });

  it("uses null, never an empty string, for unused fields", () => {
    expectTypeOf<HolkEvent["path"]>().toEqualTypeOf<string | null>();
    expectTypeOf<HolkEvent["repo"]>().toEqualTypeOf<string | null>();
    expectTypeOf<HolkEvent["branch"]>().toEqualTypeOf<string | null>();
    expectTypeOf<HolkEvent["dedupKey"]>().toEqualTypeOf<string | null>();
    expectTypeOf<HolkEvent["itemId"]>().toEqualTypeOf<string>();
    expectTypeOf<HolkEvent["time"]>().toEqualTypeOf<number>();
  });
});

describe("hook types", () => {
  it("defines HookKind and HookPost", () => {
    expectTypeOf<HookKind>().toEqualTypeOf<
      | "session.started"
      | "session.stopped"
      | "session.prompt"
      | "session.idle"
      | "session.waiting"
    >();
    expectTypeOf<HookPost>().toEqualTypeOf<{
      kind: HookKind;
      sessionId: string;
      cwd: string;
    }>();
  });
});

describe("provider types", () => {
  it("matches the signatures of ADR 0007", () => {
    expectTypeOf<ProviderFailure>().toEqualTypeOf<{
      ok: false;
      reason: "refused" | "failed";
      message: string;
    }>();
    expectTypeOf<Provider>().toEqualTypeOf<{
      check(signal: AbortSignal): Promise<{ ok: true } | ProviderFailure>;
      poll(
        repo: string,
        since: number,
        signal: AbortSignal,
      ): Promise<{ ok: true; events: HolkEvent[] } | ProviderFailure>;
    }>();
    expectTypeOf<CreateProvider>().toEqualTypeOf<
      (organization: string, token: string) => Provider
    >();
  });

  it("rejects an unknown failure reason", () => {
    const bad: ProviderFailure = {
      ok: false,
      // @ts-expect-error only "refused" or "failed"
      reason: "timeout",
      message: "m",
    };
    expect(bad.ok).toBe(false);
  });
});

describe("runtime imports", () => {
  it("has no runtime import in the source", () => {
    const src = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/^\s*import\s+(?!type\b)/m);
    expect(src).not.toMatch(/^\s*export\s+(?!type\b).*\bfrom\s+["']/m);
  });
});
