import { describe, expect, it } from "vitest";
import { baseName, COLORS, html, nestBox, plural } from "./html.js";

describe("html", () => {
  it("escapes every value", () => {
    expect(html`<p title="${`&<>"'`}">${1}</p>`.text).toBe(
      '<p title="&#38;&#60;&#62;&#34;&#39;">1</p>',
    );
  });

  it("keeps an html result as it is", () => {
    expect(html`<p>${html`<b>${"<"}</b>`}</p>`.text).toBe(
      "<p><b>&#60;</b></p>",
    );
  });

  it("escapes an object that only looks like Html", () => {
    expect(html`${{ text: "<img>" }}`.text).not.toContain("<img>");
  });

  it("applies the rule to each array item", () => {
    expect(html`${["<", html`<br>`, [null, "&"]]}`.text).toBe("&#60;<br>&#38;");
  });

  it("gives nothing for null, undefined and false, but not for 0", () => {
    expect(html`a${null}${undefined}${false}${0}b`.text).toBe("a0b");
  });
});

describe("helpers", () => {
  it("counts with a plural", () => {
    expect([0, 1, 2].map((n) => plural(n, "project"))).toEqual([
      "0 projects",
      "1 project",
      "2 projects",
    ]);
  });

  it.each([
    ["/home/a/shop", "shop"],
    ["/home/a/shop/", "shop"],
    ["C:\\work\\shop", "shop"],
    ["/", "/"],
    ["", ""],
  ])("names the folder of %j", (path, name) => {
    expect(baseName(path)).toBe(name);
  });

  it("has the colors of the prototype", () => {
    expect(COLORS).toEqual({
      Red: "#B23A2B",
      Blue: "#2A6DA6",
      Ochre: "#8F6410",
      Purple: "#84478A",
      Teal: "#1F7168",
      Indigo: "#5558B0",
      Pink: "#A8386B",
      Slate: "#59626E",
    });
  });

  it("draws a nesting box with the color in data-paint", () => {
    const { text } = nestBox("#2A6DA6", true);
    expect(text).toContain('<svg class="box lit" data-paint="#2A6DA6"');
    expect(text).not.toContain("style");
    expect(html`${nestBox("", false)}`.text).toContain('<svg class="box" view');
  });

  it("draws the hole kind of a session box", () => {
    const [eyes, dark, boarded, dashed] = (
      ["eyes", "dark", "boarded", "dashed"] as const
    ).map((hole) => nestBox("", false, hole).text);
    expect(eyes).toContain('class="box eyes"');
    expect(eyes?.match(/<circle cx=/g)).toHaveLength(2);
    expect(dark).toContain('class="box dark"');
    expect(boarded).toContain('class="box boarded"');
    expect(boarded).toContain('<path class="board"');
    expect(dashed).toContain('class="box dashed"');
    expect(nestBox("", false).text).not.toMatch(/<circle cx=|board/);
  });

  it("escapes the box color", () => {
    expect(nestBox('"><img>', false).text).not.toContain("<img>");
  });
});
