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

  it("has no inline script, style or handler", () => {
    expect(page.match(/<script\b/g)).toHaveLength(1);
    expect(page).not.toMatch(/<style\b|\sstyle=|\son[a-z]+=/i);
  });
});
