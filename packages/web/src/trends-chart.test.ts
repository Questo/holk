import { describe, expect, it } from "vitest";
import { chartView, readoutView } from "./trends-chart.js";
import type { View } from "./trends-data.js";
import { trends } from "./trends-fixture.js";

const view: View = { trends, measure: "cost", picked: 29 };
const chart = (more: Partial<View> = {}) =>
  chartView({ ...view, ...more }).text;
const readout = (more: Partial<View> = {}) =>
  readoutView({ ...view, ...more }).text;

describe("chartView", () => {
  it("has a title, measure buttons and one radio per bucket", () => {
    const text = chart();
    expect(text).toContain("Per day");
    expect(text).toContain('data-act="measure:cost" aria-pressed="true"');
    expect(text).toContain('data-act="measure:tokens" aria-pressed="false"');
    expect(text.match(/type="radio" name="bucket"/g)).toHaveLength(30);
    expect(text).toContain('value="29" checked');
    expect(text.match(/ checked/g)).toHaveLength(1);
    expect(chart({ trends: { ...trends, range: "weeks" } })).toContain(
      "Per week",
    );
  });

  it("stacks rects in client order, painted without style", () => {
    const column = chart().split("<label")[1] ?? "";
    expect(column.match(/<rect[^>]*>/g)).toHaveLength(3);
    expect(column.indexOf("#B23A2B")).toBeLessThan(column.indexOf("#2A6DA6"));
    const ys = [...column.matchAll(/ y="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(ys).toEqual([...ys].sort((a, b) => b - a));
    expect(chart()).not.toContain("style=");
  });

  it("labels the axes", () => {
    const text = chart();
    expect(text).toContain("<span>$0</span>");
    expect(text).toContain(">Today</span>");
    expect(text).toContain(">10 Dec</span>");
  });

  it("names each radio, also an empty one with no column", () => {
    const text = chart();
    expect(text).toContain('aria-label="Wed 18 November, $13.00+ estimated"');
    expect(text).toContain('aria-label="Sat 28 November, No usage"');
    expect(text.split("<label")[11]).not.toContain("<rect");
  });

  it("says when no model has a price, for cost only", () => {
    const none = { ...trends, now: { ...trends.now, cost: null } };
    expect(chart({ trends: none })).toContain(
      "No model has a price. Add prices in config.json to see cost.",
    );
    expect(chart({ trends: none, measure: "tokens" })).toContain("<rect");
  });
});

describe("readoutView", () => {
  it("names the bucket and each client, and so far", () => {
    const text = readout();
    expect(text).toContain("Today");
    expect(text).toContain("so far");
    expect(text).toContain("Vintervolt Nett");
    expect(text).toContain("$8.00");
    expect(text).toContain("1 h 0 min");
    expect(text).not.toContain("cache read");
    expect(readout({ picked: 0 })).not.toContain("so far");
  });

  it("adds the token kinds with Tokens", () => {
    expect(readout({ measure: "tokens" })).toContain(
      "1.0k in, 2.0k out, 3.0k cache write, 4.0k cache read",
    );
  });

  it("says No usage for an empty bucket", () => {
    expect(readout({ picked: 10 })).toContain("No usage");
  });
});
