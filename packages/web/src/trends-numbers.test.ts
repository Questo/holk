import { describe, expect, it } from "vitest";
import type { Trends } from "./trends-data.js";
import { trends } from "./trends-fixture.js";
import { numbersView } from "./trends-numbers.js";

const view = (more: Partial<Trends> = {}) =>
  numbersView({ trends: { ...trends, ...more }, measure: "cost", picked: 29 })
    .text;

describe("numbersView", () => {
  it("is a disclosure with a row per bucket and named headers", () => {
    const text = view();
    expect(text).toContain('<details class="numbers" data-key="numbers">');
    expect(text).toContain("<summary>Show the numbers per day</summary>");
    expect(view({ range: "weeks" })).toContain("Show the numbers per week");
    expect(text.match(/<tr>/g)).toHaveLength(31);
    expect(text).toContain("Vintervolt Nett cost</th>");
    expect(text).toContain("Havneby Port tokens</th>");
    expect(text).toContain("Unassigned active time</th>");
    expect(text).toContain("<td>10.0k</td>");
  });

  it("keeps an empty bucket as - cells", () => {
    const rows = view().split("<tr>");
    expect(rows[12]?.match(/<td>-<\/td>/g)).toHaveLength(9);
  });

  it("says no price", () => {
    const c = trends.clients[0];
    if (!c) throw new Error("fixture");
    const buckets = c.buckets.map((b) => b && { ...b, cost: null });
    expect(view({ clients: [{ ...c, buckets }] })).toContain("no price");
  });
});
