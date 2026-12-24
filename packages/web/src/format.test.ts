import { describe, expect, it } from "vitest";
import {
  formatCost,
  formatDuration,
  formatSince,
  formatTokens,
} from "./format.js";

describe("formats", () => {
  it.each([
    [0, "0"],
    [999, "999"],
    [1500, "1.5k"],
    [999_999, "1.0M"],
    [52_000_000, "52.0M"],
  ])("formats %d tokens", (n, text) => {
    expect(formatTokens(n)).toBe(text);
  });

  it.each([
    [58.2, [], "$58.20"],
    [0, [], "$0.00"],
    [58.2, ["x"], "$58.20+"],
    [null, ["x"], "no price"],
  ])("formats the cost %j with unpriced %j", (cost, unpricedModels, text) => {
    expect(formatCost({ cost, unpricedModels })).toBe(text);
  });

  it.each([
    [0, "0 min"],
    [19 * 60_000 + 59_000, "19 min"],
    [190 * 60_000, "3 h 10 min"],
  ])("formats a duration of %d ms", (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });

  it.each([
    [59_000, "now"],
    [-5000, "now"],
    [19 * 60_000, "19 min"],
    [190 * 60_000, "3 h 10 min"],
  ])("formats the time since, %d ms back", (ago, text) => {
    expect(formatSince(1_000_000_000 - ago, 1_000_000_000)).toBe(text);
  });
});
