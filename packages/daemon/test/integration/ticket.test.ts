import { describe, expect, it } from "vitest";
import type { Config } from "../../src/config.js";
import { ticketFor } from "../../src/ticket.js";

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

describe("ticketFor integration", () => {
  it("gives the same result on repeated calls", () => {
    const c = cfg("[A-Z]+-\\d+");
    for (let i = 0; i < 4; i++) {
      expect(ticketFor(c, "p", "x/ABC-1")).toBe("ABC-1");
    }
  });

  it("caches per source, not one entry", () => {
    const orig = globalThis.RegExp;
    let count = 0;
    globalThis.RegExp = new Proxy(orig, {
      construct(t, a) {
        count++;
        return Reflect.construct(t, a);
      },
    });
    try {
      const a = cfg("INTA-\\d+");
      const b = cfg("INTB-\\d+");
      for (let i = 0; i < 3; i++) {
        ticketFor(a, "p", "INTA-1");
        ticketFor(b, "p", "INTB-1");
      }
    } finally {
      globalThis.RegExp = orig;
    }
    expect(count).toBe(2);
  });

  it("project regex that does not match does not fall back to client", () => {
    expect(ticketFor(cfg("[A-Z]+-\\d+", "#\\d+"), "p", "ABC-1")).toBeNull();
  });

  it("skips empty matches and returns the first non-empty one", () => {
    expect(ticketFor(cfg("(ABC-\\d+)?"), "p", "feature/ABC-12")).toBe("ABC-12");
    expect(ticketFor(cfg("\\d*"), "p", "feature/123-fix")).toBe("123");
  });

  it("project regex of empty string falls back to the client regex", () => {
    expect(ticketFor(cfg("[A-Z]+-\\d+", ""), "p", "x/ABC-1")).toBe("ABC-1");
  });

  it("alternating calls with cached g regexes do not leak state", () => {
    const a = cfg("[A-Z]+-\\d+");
    const b = cfg("\\d+");
    for (let i = 0; i < 5; i++) {
      expect(ticketFor(a, "p", "x/ABC-1")).toBe("ABC-1");
      expect(ticketFor(b, "p", "x/ABC-1")).toBe("1");
      expect(ticketFor(a, "p", "y/DEF-22")).toBe("DEF-22");
    }
  });

  it("treats regex and branch as data, never as script source", () => {
    const code = ["$", "{process.exit()}"].join("");
    const branch = `x/\`);throw 1;//${code}"'\\ABC-1`;
    expect(ticketFor(cfg("\\);throw|ABC-\\d+"), "p", branch)).toBe(");throw");
    expect(ticketFor(cfg("\\$\\{process\\.exit\\(\\)\\}"), "p", branch)).toBe(
      code,
    );
  });

  it("an empty-matching regex must not give an empty ticket", () => {
    expect(ticketFor(cfg("\\d*"), "p", "main")).toBeNull();
    expect(ticketFor(cfg(undefined, ""), "p", "main")).toBeNull();
  });
});
