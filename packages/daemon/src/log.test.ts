import { describe, expect, it } from "vitest";
import type { Config } from "./config.js";
import { configSummary, createLogger } from "./log.js";

describe("createLogger", () => {
  it("hides debug lines at info", () => {
    const lines: string[] = [];
    const log = createLogger("info", (l) => lines.push(l));
    log.debug("hidden");
    log.info("shown");
    log.error("bad");
    expect(lines).toEqual(["info shown", "error bad"]);
  });
  it("shows debug lines at debug", () => {
    const lines: string[] = [];
    createLogger("debug", (l) => lines.push(l)).debug("x");
    expect(lines).toEqual(["debug x"]);
  });
  it("hides info and warn at error", () => {
    const lines: string[] = [];
    const log = createLogger("error", (l) => lines.push(l));
    log.warn("w");
    log.info("i");
    expect(lines).toEqual([]);
  });
});

describe("configSummary", () => {
  it("holds only port and logLevel, never a token", () => {
    const cfg = {
      port: 1234,
      logLevel: "info",
      token: "SECRET",
    } as unknown as Config;
    const text = configSummary(cfg);
    expect(text).toContain("1234");
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("token");
  });
});
