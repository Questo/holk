import { describe, expect, it } from "vitest";

describe("trends panel seams", () => {
  it("has an empty entry", async () => {
    expect(Object.keys(await import("../../src/trends.js"))).toEqual([]);
  });
});
