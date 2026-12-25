import { describe, expect, it } from "vitest";
import type { ProjectRow, Trends } from "./trends-data.js";
import { trends } from "./trends-fixture.js";
import { projectsView } from "./trends-projects.js";

const view = (more: Partial<Trends> = {}) =>
  projectsView({ trends: { ...trends, ...more }, measure: "cost", picked: 29 })
    .text;
const t = (cost: number | null, input = 0) => ({
  input,
  output: 0,
  cacheWrite: 0,
  cacheRead: 0,
  cost,
  unpricedModels: [],
  activeMs: 3_600_000,
});
const row = (
  name: string,
  now: ProjectRow["now"],
  before: ProjectRow["before"],
): ProjectRow => ({ id: name, name, client: "-", now, before });
const order = (text: string) => [...text.matchAll(/P\d/g)].map((m) => m[0]);

describe("projectsView", () => {
  const projects = [
    row("P1", t(10, 9), t(9, 1)),
    row("P2", null, t(50, 2)),
    row("P3", t(30, 1), t(10, 5)),
  ];

  it("is a table sorted by the size of the cost change, signed", () => {
    const text = view({ projects });
    expect(text).toContain("Projects, biggest change first");
    expect(text).toContain("<table");
    expect(order(text)).toEqual(["P2", "P3", "P1"]);
    expect(text).toContain("-$50.00");
    expect(text).toContain("+$20.00");
    expect(text).toContain("-1 h 0 min");
  });

  it("sorts by token change with no price", () => {
    const text = view({
      now: { ...trends.now, cost: null },
      projects: [
        row("P1", t(null, 2), t(null, 1)),
        row("P2", t(null, 1), t(null, 9)),
      ],
    });
    expect(order(text)).toEqual(["P2", "P1"]);
    expect(text).toContain("no price");
  });

  it("marks unpriced cost and shows client -", () => {
    const text = view();
    expect(text).toContain("$29.00+");
    expect(text).toContain(">-</td>");
  });

  it("hides the changes without an earlier period, sorted by cost", () => {
    const text = view({ before: null, projects });
    expect(text).not.toContain("Change</th>");
    expect(text).not.toContain("-$50.00");
    expect(order(text)).toEqual(["P3", "P1", "P2"]);
  });

  it("links to Clients & projects with no projects", () => {
    expect(view()).not.toContain("clients.html");
    expect(view({ hasProjects: false })).toContain(
      '<a href="clients.html">Clients &amp; projects</a>',
    );
  });
});
