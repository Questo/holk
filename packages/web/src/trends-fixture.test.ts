import { describe, expect, it } from "vitest";
import { trends } from "./trends-fixture.js";

describe("trends fixture", () => {
  it("has 30 buckets, two clients and Unassigned, a gap day and an unpriced model", () => {
    expect(trends.buckets).toHaveLength(30);
    expect(
      trends.clients.map((c) => [c.id === null, c.buckets.length]),
    ).toEqual([
      [false, 30],
      [false, 30],
      [true, 30],
    ]);
    expect(
      trends.buckets.some((_, i) => trends.clients.every((c) => !c.buckets[i])),
    ).toBe(true);
    expect(trends.now.unpricedModels).not.toEqual([]);
  });
});
