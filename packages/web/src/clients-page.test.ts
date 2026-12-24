/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(
  new URL("../static/clients.html", import.meta.url),
  "utf8",
);

describe("clients.html", () => {
  it.each([
    'class="logo"',
    "h<span></span>lk",
    "Clients &amp; projects</a>",
    'id="box"',
    'id="say" role="status"',
    'id="answers"',
    'id="banner"',
    '<main id="work">',
    '<footer id="foot">',
    'href="base.css"',
    'href="rows.css"',
    'href="forms.css"',
    'href="guide.css"',
    '<script type="module" src="clients.js"></script>',
  ])("has %s", (part) => {
    expect(page).toContain(part);
  });

  it("links to the dashboard", () => {
    expect(page).toContain('<a href="index.html">Dashboard</a>');
  });

  it("shows the loading state until the script draws", () => {
    const main = page.slice(page.indexOf("<main"), page.indexOf("</main>"));
    expect(main).toContain("<h1>Clients &amp; projects</h1>");
    expect(main.match(/<li>/g)).toHaveLength(3);
    expect(main).toMatch(/<button[^>]* disabled>Add project</);
    expect(page).toContain('<div class="bubble" hidden>');
  });

  it("has no inline script, style or handler", () => {
    expect(page.match(/<script\b/g)).toHaveLength(1);
    expect(page).not.toMatch(/<style\b|\sstyle=|\son[a-z]+=/i);
  });
});
