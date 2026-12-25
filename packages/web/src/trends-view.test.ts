import { describe, expect, it, vi } from "vitest";
import { html } from "./html.js";
import { trends } from "./trends-fixture.js";
import { type PageState, trendsView } from "./trends-view.js";

// The panels are stubs for now, so markers show which one fills which slot.
vi.mock("./trends-figures.js", () => ({
  figuresView: () => html`figures`,
}));
vi.mock("./trends-chart.js", () => ({
  chartView: () => html`chart`,
  readoutView: () => html`readout`,
}));
vi.mock("./trends-active.js", () => ({ activeView: () => html`active` }));
vi.mock("./trends-projects.js", () => ({ projectsView: () => html`projects` }));
vi.mock("./trends-numbers.js", () => ({ numbersView: () => html`numbers` }));

const PANELS = [
  "figures",
  "chart",
  "readout",
  "active",
  "projects",
  "numbers",
] as const;

const view = (over: Partial<PageState> = {}) =>
  trendsView({
    range: "days",
    measure: "cost",
    picked: 29,
    trends,
    progress: null,
    error: "",
    ...over,
  });
const empty = (slots: ReturnType<typeof view>) =>
  PANELS.map((id) => slots[id].text);
const NONE = PANELS.map(() => "");

const unused = {
  ...trends,
  before: null,
  clients: trends.clients.map((c) => ({ ...c, now: null, before: null })),
};

describe("trendsView", () => {
  it("has the title and range buttons in every state", () => {
    for (const over of [{}, { trends: null }, { error: "no" }]) {
      const head = view(over).head.text;
      expect(head).toContain("<h1>Trends</h1>");
      expect(head).toMatch(
        /data-act="range:days" aria-pressed="true">30 days</,
      );
      expect(head).toMatch(
        /data-act="range:weeks" aria-pressed="false">12 weeks</,
      );
    }
    expect(view({ range: "weeks" }).head.text).toMatch(
      /data-act="range:weeks" aria-pressed="true"/,
    );
  });

  it("puts each panel in its slot", () => {
    const slots = view();
    expect(empty(slots)).toEqual([...PANELS]);
    expect(slots.status.text).toBe("");
  });

  it("shows progress while loading with no data", () => {
    const slots = view({ trends: null, progress: { n: 3, of: 30 } });
    expect(slots.status.text).toContain("Reading 3 of 30 days...");
    expect(empty(slots)).toEqual(NONE);
    const weeks = view({
      range: "weeks",
      trends: null,
      progress: { n: 1, of: 12 },
    });
    expect(weeks.status.text).toContain("Reading 1 of 12 weeks...");
  });

  it("says when neither period has usage", () => {
    const slots = view({ trends: unused });
    expect(slots.status.text).toContain("No usage in this period.");
    expect(empty(slots)).toEqual(NONE);
  });

  it("shows the error, escaped, with a retry and no panels", () => {
    const slots = view({ error: "<down>" });
    expect(slots.status.text).toContain(
      "Could not load trends: &#60;down&#62;",
    );
    expect(slots.status.text).toMatch(/data-act="retry">Try again</);
    expect(empty(slots)).toEqual(NONE);
  });
});
