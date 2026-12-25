import { describe, expect, it } from "vitest";
import type { Trends } from "./trends-data.js";
import { figuresView } from "./trends-figures.js";
import { trends } from "./trends-fixture.js";

const view = (more: Partial<Trends> = {}) =>
  figuresView({
    trends: { ...trends, ...more },
    measure: "cost",
    picked: 29,
  }).text;
const priced = (sum: typeof trends.now, cost: number | null) => ({
  ...sum,
  cost,
  unpricedModels: [],
});
const before = trends.before as typeof trends.now;

describe("figuresView", () => {
  it("shows this period and the signed changes", () => {
    const text = view({
      now: priced(trends.now, 412),
      before: priced(before, 316),
    });
    expect(text).toContain("$412.00 estimated");
    expect(text).toContain("870.0k tokens");
    expect(text).toContain(
      "+$96.00 compared with the 30 days before ($316.00)",
    );
    expect(text).toContain("+270.0k tokens");
  });

  it("says 12 weeks and signs a fall", () => {
    const text = view({
      range: "weeks",
      now: priced(trends.now, 1),
      before: priced(before, 3),
    });
    expect(text).toContain("-$2.00 compared with the 12 weeks before");
  });

  it("marks unpriced models with + and a note", () => {
    const text = view();
    expect(text).toContain("$377.00+ estimated");
    expect(text).toContain(
      "+ No price for mystery-model. Their tokens are not in the cost.",
    );
  });

  it("has no change without an earlier period", () => {
    const text = view({ before: null });
    expect(text).toContain("No earlier data to compare with.");
    expect(text).not.toContain("compared with the");
  });

  it("says no price, with no cost change", () => {
    expect(view({ now: priced(trends.now, null) })).toContain("no price");
    const text = view({ before: priced(before, null) });
    expect(text).not.toContain("compared with the");
    expect(text).toContain("+270.0k tokens");
  });
});
