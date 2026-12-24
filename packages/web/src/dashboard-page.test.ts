/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(new URL(`../static/${name}`, import.meta.url), "utf8");

const page = read("index.html");
const between = (from: string, to: string) =>
  page.slice(page.indexOf(from), page.indexOf(to));

describe("index.html", () => {
  it("has the header, guide, banner, panels and footer in DOM order", () => {
    const parts = [
      'class="logo"',
      '<a href="index.html" aria-current="page">Dashboard</a>',
      '<a href="clients.html">Clients &amp; projects</a>',
      'id="guide"',
      'id="box"',
      'class="bubble"',
      'id="say" role="status"',
      'id="answers"',
      'id="banner"',
      '<main id="work">',
      'id="needs"',
      'id="sessions"',
      '<aside id="usage">',
      '<footer id="foot">',
    ];
    const at = parts.map((part) => page.indexOf(part));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("links the sheets, rows.css before those that build on it", () => {
    const sheets = [...page.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)];
    expect(sheets.map((m) => m[1])).toEqual([
      "base.css",
      "rows.css",
      "forms.css",
      "guide.css",
      "dashboard.css",
      "needs.css",
      "sessions.css",
      "usage.css",
    ]);
    expect(page).toContain(
      '<script type="module" src="dashboard.js"></script>',
    );
  });

  it("shows the loading state until the script draws", () => {
    for (const [from, to] of [
      ['id="needs"', 'id="sessions"'],
      ['id="sessions"', "</main>"],
      ["<aside", "</aside>"],
    ] as const)
      expect(between(from, to).match(/<li\b/g)).toHaveLength(3);
    expect(between('id="needs"', 'id="sessions"')).toContain("Looking...</h1>");
    expect(page).toContain('<div class="bubble" hidden>');
  });

  it("has no inline script, style or handler", () => {
    expect(page.match(/<script\b/g)).toHaveLength(1);
    expect(page).not.toMatch(/<style\b|\sstyle=|\son[a-z]+=/i);
  });
});

describe("guide.css", () => {
  it("hides the tail while the bubble is hidden", () => {
    expect(read("guide.css")).toMatch(
      /\.guide:has\(\.bubble\[hidden\]\)::after\s*{\s*display: none;/,
    );
  });
});

describe("dashboard.css", () => {
  const css = read("dashboard.css");
  const [wide = "", middle = ""] = css.split("@media (max-width: 1240px)");

  it("puts Usage in a third column when wide", () => {
    expect(wide).toMatch(/main\s*{\s*grid-column: 2;/);
    expect(wide).toMatch(/#usage\s*{\s*grid-column: 3;\s*grid-row: 3;/);
  });

  it("puts Usage below Sessions from 1240 px down", () => {
    expect(middle).toMatch(/#usage\s*{\s*grid-column: 2;\s*grid-row: 4;/);
    expect(middle).toMatch(/footer\s*{\s*grid-row: 5;/);
  });

  it("leaves one column in DOM order to base.css at 860 px and down", () => {
    expect(read("base.css")).toMatch(
      /max-width: 860px\)\s*{\s*body\s*{\s*display: block;/,
    );
    expect(css).not.toMatch(/\border:/);
  });
});
