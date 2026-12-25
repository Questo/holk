import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { activeView } from "../../src/trends-active.js";
import { chartView, readoutView } from "../../src/trends-chart.js";
import { figuresView } from "../../src/trends-figures.js";
import { trends } from "../../src/trends-fixture.js";
import { numbersView } from "../../src/trends-numbers.js";
import { projectsView } from "../../src/trends-projects.js";

describe("trends panel seams", () => {
  it("has stubs that return empty HTML", () => {
    const view = { trends, measure: "cost" as const, picked: 29 };
    for (const stub of [
      figuresView,
      chartView,
      readoutView,
      activeView,
      projectsView,
      numbersView,
    ]) {
      expect(stub(view).text).toBe("");
    }
  });

  it("has comment-only style sheets and an empty entry", async () => {
    for (const name of ["figures", "chart", "active", "projects", "numbers"]) {
      const css = readFileSync(
        new URL(`../../static/trends-${name}.css`, import.meta.url),
        "utf8",
      );
      expect(css).toContain("/*");
      expect(css.replace(/\/\*[\s\S]*?\*\//g, "").trim()).toBe("");
    }
    expect(Object.keys(await import("../../src/trends.js"))).toEqual([]);
  });
});
