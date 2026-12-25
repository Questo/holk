import { describe, expect, it } from "vitest";
import { activeView } from "./trends-active.js";
import type { Trends } from "./trends-data.js";
import { trends } from "./trends-fixture.js";

const view = (more: Partial<Trends> = {}, picked = 29) =>
  activeView({ trends: { ...trends, ...more }, measure: "cost", picked }).text;

describe("activeView", () => {
  it("has one row per client with columns, totals and no sum across", () => {
    const text = view();
    expect(text).toContain("Active time per client");
    expect(text.match(/<li/g)).toHaveLength(3);
    expect(text).toContain("#B23A2B");
    expect(text).toContain("Unassigned");
    expect(text.match(/class="column"/g)).toHaveLength(29 * 3);
    expect(text).toContain("29 h 0 min");
    expect(text).toContain("20 h 0 min");
    expect(text).not.toContain("87 h");
    expect(text).not.toContain("style=");
  });

  it("uses one scale and marks the picked bucket in each row", () => {
    const [a, b] = trends.clients;
    if (!a || !b?.buckets[0]) throw new Error("fixture");
    const half = b.buckets.map((t) => t && { ...t, activeMs: 1_800_000 });
    const text = view({ clients: [a, { ...b, buckets: half }] }, 3);
    expect(text).toContain('height="28"');
    expect(text).toContain('height="14"');
    expect(text.match(/class="mark" x="30"/g)).toHaveLength(2);
  });

  it("hides before without an earlier period", () => {
    expect(view({ before: null })).not.toContain("before");
  });

  it("keeps an idle client's row with 0 min", () => {
    const c = trends.clients[0];
    if (!c) throw new Error("fixture");
    const idle = { ...c, buckets: c.buckets.map(() => null), now: null };
    const text = view({ clients: [idle] });
    expect(text).toContain("0 min");
    expect(text).not.toContain('class="column"');
  });
});
