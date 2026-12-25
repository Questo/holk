import { Script } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import type { Config } from "./config.js";
import { ticketFor } from "./ticket.js";

function cfg(clientRegex?: string, projectRegex?: string): Config {
  return {
    port: 1,
    logLevel: "info",
    activeGapMinutes: 5,
    mascot: true,
    prices: {},
    clients: [{ id: "c", name: "C", ticketRegex: clientRegex }],
    projects: [
      { id: "p", clientId: "c", name: "P", ticketRegex: projectRegex },
    ],
    ignoredPaths: [],
  };
}

describe("ticketFor", () => {
  it("uses the client regex when the project has none", () => {
    expect(ticketFor(cfg("[A-Z]+-\\d+"), "p", "feature/ABC-123-fix")).toBe(
      "ABC-123",
    );
  });

  it("prefers the project regex over the client regex", () => {
    expect(ticketFor(cfg("[A-Z]+-\\d+", "#\\d+"), "p", "ABC-1-#42")).toBe(
      "#42",
    );
  });

  it("returns null when no regex is set", () => {
    expect(ticketFor(cfg(), "p", "ABC-123")).toBeNull();
  });

  it("returns null for null branch, empty branch, unknown project, no match", () => {
    const c = cfg("[A-Z]+-\\d+");
    expect(ticketFor(c, "p", null)).toBeNull();
    expect(ticketFor(c, "p", "")).toBeNull();
    expect(ticketFor(c, null, "ABC-1")).toBeNull();
    expect(ticketFor(c, "missing", "ABC-1")).toBeNull();
    expect(ticketFor(c, "p", "main")).toBeNull();
  });

  it("returns the whole match with groups and keeps the case", () => {
    expect(ticketFor(cfg("([a-z]+)-(\\d+)"), "p", "x/abc-7-y")).toBe("abc-7");
  });

  it("falls back to the client regex for an empty project regex", () => {
    expect(ticketFor(cfg("[A-Z]+-\\d+", ""), "p", "ABC-1")).toBe("ABC-1");
  });

  it("skips empty matches and returns the first non-empty one", () => {
    expect(ticketFor(cfg("(ABC-\\d+)?"), "p", "feature/ABC-12")).toBe("ABC-12");
    expect(ticketFor(cfg("\\d*"), "p", "feature/123-fix")).toBe("123");
  });

  it("returns null for an invalid regex and does not throw", () => {
    expect(ticketFor(cfg("("), "p", "ABC-1")).toBeNull();
  });

  it("compiles each source string once", () => {
    const orig = globalThis.RegExp;
    let count = 0;
    globalThis.RegExp = new Proxy(orig, {
      construct(t, a) {
        count++;
        return Reflect.construct(t, a);
      },
    });
    try {
      const c = cfg("CACHE-\\d+");
      ticketFor(c, "p", "CACHE-1");
      ticketFor(c, "p", "CACHE-2");
    } finally {
      globalThis.RegExp = orig;
    }
    expect(count).toBe(1);
  });
});

// A timeout lasts for the process, so each test uses its own regex source.
const SLOW = "([A-Z]+-?)+\\d+$";
const SLOW_BRANCH = `${"A".repeat(27)}!`;

describe("ticketFor time limit", () => {
  it("returns null in less than 1 s for a slow match", () => {
    const start = performance.now();
    expect(ticketFor(cfg(SLOW), "p", SLOW_BRANCH)).toBeNull();
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("disables a timed-out regex, also for a branch cached before", () => {
    const c = cfg(`${SLOW}|OFF`);
    expect(ticketFor(c, "p", "x/OFF")).toBe("OFF");
    expect(ticketFor(c, "p", SLOW_BRANCH)).toBeNull();
    const run = vi.spyOn(Script.prototype, "runInContext");
    expect(ticketFor(c, "p", "x/OFF")).toBeNull();
    expect(ticketFor(c, "p", "y/OFF")).toBeNull();
    expect(run).not.toHaveBeenCalled();
    run.mockRestore();
  });

  it("keeps another regex working after a timeout", () => {
    expect(ticketFor(cfg(`${SLOW}|BAD`), "p", SLOW_BRANCH)).toBeNull();
    expect(ticketFor(cfg("OTHER-\\d+"), "p", "x/OTHER-1")).toBe("OTHER-1");
  });

  it("runs one script per regex and branch, also for no match", () => {
    const run = vi.spyOn(Script.prototype, "runInContext");
    const a = cfg("MEMO-\\d+");
    for (let i = 0; i < 3; i++) {
      expect(ticketFor(a, "p", "x/MEMO-1")).toBe("MEMO-1");
      expect(ticketFor(a, "p", "main")).toBeNull();
    }
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[0]?.[1]).toEqual({ timeout: 100 });
    expect(ticketFor(cfg("\\d+"), "p", "x/MEMO-1")).toBe("1");
    expect(run).toHaveBeenCalledTimes(3);
    run.mockRestore();
  });

  it("holds at most 10000 results across all regexes", () => {
    const run = vi.spyOn(Script.prototype, "runInContext");
    const old = cfg("BOUND-\\d+");
    ticketFor(old, "p", "x/BOUND-1");
    run.mockReturnValue(null);
    const next = cfg("NEXT-\\d+");
    for (let i = 0; i < 10_000; i++) ticketFor(next, "p", `b${i}`);
    run.mockClear();
    ticketFor(old, "p", "x/BOUND-1");
    expect(run).toHaveBeenCalledTimes(1);
    run.mockRestore();
  });

  it("logs one warning that names the client", () => {
    const warn = vi.fn();
    const log = { error: vi.fn(), warn, info: vi.fn(), debug: vi.fn() };
    const c = cfg(`${SLOW}|CLIENT`);
    for (let i = 0; i < 3; i++) ticketFor(c, "p", SLOW_BRANCH, log);
    ticketFor(c, "p", "x/CLIENT", log);
    expect(warn.mock.calls).toEqual([
      ['ticketRegex of client "C" took over 100 ms and is off until restart'],
    ]);
  });

  it("logs one warning that names the project for a project regex", () => {
    const warn = vi.fn();
    const log = { error: vi.fn(), warn, info: vi.fn(), debug: vi.fn() };
    const c = cfg("\\d+", `${SLOW}|PROJECT`);
    ticketFor(c, "p", SLOW_BRANCH, log);
    ticketFor(c, "p", SLOW_BRANCH, log);
    expect(warn.mock.calls).toEqual([
      ['ticketRegex of project "P" took over 100 ms and is off until restart'],
    ]);
  });
});
