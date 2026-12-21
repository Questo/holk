import { describe, expect, it } from "vitest";
import { estimateCost } from "./cost.js";

const prices = {
  a: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
};
const u = (model: string, n = 1_000_000) => ({
  model,
  input: n,
  output: n,
  cacheWrite: n,
  cacheRead: n,
});

describe("estimateCost", () => {
  it("prices a model per million tokens", () => {
    const r = estimateCost(prices, [
      {
        model: "a",
        input: 1000,
        output: 2000,
        cacheWrite: 3000,
        cacheRead: 4000,
      },
    ]);
    expect(r.cost).toBeCloseTo(0.04545, 10);
    expect(r.unpricedModels).toEqual([]);
  });

  it("lists unpriced models once, sorted, and adds no cost", () => {
    const r = estimateCost(prices, [
      u("z", 5),
      u("b", 5),
      u("z", 5),
      u("a", 0),
    ]);
    expect(r.unpricedModels).toEqual(["b", "z"]);
    expect(r.cost).toBeNull();
  });

  it("returns null cost for empty list or zero priced tokens", () => {
    expect(estimateCost(prices, []).cost).toBeNull();
    expect(estimateCost(prices, [u("a", 0)]).cost).toBeNull();
  });

  it("adds usages of the same model and matches exactly", () => {
    const r = estimateCost(prices, [
      u("a", 500_000),
      u("a", 500_000),
      u("a-1"),
    ]);
    expect(r.cost).toBeCloseTo(22.05, 10);
    expect(r.unpricedModels).toEqual(["a-1"]);
  });

  it("does not list an unpriced model with zero tokens", () => {
    const r = estimateCost(prices, [u("x", 0), u("a")]);
    expect(r.unpricedModels).toEqual([]);
    expect(r.cost).toBeCloseTo(22.05, 10);
  });
});
