import { describe, expect, it } from "vitest";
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
