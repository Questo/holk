/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(new URL(`../static/${name}`, import.meta.url), "utf8");

describe("trends.html", () => {
  it("has the header, banner and slots in DOM order", () => {
    const page = read("trends.html");
    const at = [
      '<a href="index.html">Dashboard</a>',
      '<a href="trends.html" aria-current="page">Trends</a>',
      '<a href="clients.html">Clients &amp; projects</a>',
      'id="banner"',
      "<main",
      'id="head"',
      'id="status"',
      'id="figures"',
      'id="chart"',
      '<div id="readout" aria-live="polite">',
      'id="active"',
      'id="projects"',
      'id="numbers"',
      "</main>",
    ].map((part) => page.indexOf(part));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("links the sheets and the script, with nothing inline and no owl", () => {
    const page = read("trends.html");
    const sheets = [...page.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)];
    expect(sheets.map((m) => m[1])).toEqual([
      "base.css",
      "rows.css",
      "trends.css",
      "trends-figures.css",
      "trends-chart.css",
      "trends-active.css",
      "trends-projects.css",
      "trends-numbers.css",
    ]);
    expect(page).toContain('<script type="module" src="trends.js"></script>');
    expect(page.match(/<script\b/g)).toHaveLength(1);
    expect(page).not.toMatch(/<style\b|\sstyle=|\son[a-z]+=|guide|owl/i);
  });
});

describe("the other pages", () => {
  it.each(["index.html", "clients.html"])("%s links Trends", (name) => {
    expect(read(name)).toMatch(
      /Dashboard<\/a>\s*<a href="trends.html">Trends<\/a>\s*<a href="clients.html"/,
    );
  });
});

describe("trends.css", () => {
  it("replaces the guide grid with one column of about 920 px", () => {
    expect(read("trends.css")).toMatch(
      /body\s*{\s*display: block;\s*max-width: 984px;/,
    );
  });
});
