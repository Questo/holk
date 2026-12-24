import { describe, expect, it } from "vitest";
import type { Config } from "./api.js";
import { footView, guideView } from "./guide.js";
import { html } from "./html.js";
import type { Say } from "./screen.js";

const config: Config = { mascot: true, clients: [], projects: [] };
const off: Config = { ...config, mascot: false };
const say: Say = {
  words: "Hello",
  pose: "tilt",
  color: "#2A6DA6",
  count: 2,
  actions: html`<button data-act="go">Go</button>`,
};

describe("guideView", () => {
  it("draws a painted, lit box with the pose, words and actions", () => {
    const { box, words, answers } = guideView(say, config);
    expect(box.text).toContain('class="lit"');
    expect(box.text).toContain('class="house" data-paint="#2A6DA6"');
    expect(box.text).toContain('aria-hidden="true"');
    expect(box.text).toContain('class="owl tilt"');
    expect(box.text).not.toContain('class="number"');
    expect(words.text).toBe("Hello");
    expect(answers.text).toBe(say.actions.text);
  });

  it("is bare wood and dark without a color or a count", () => {
    const { box } = guideView({ ...say, color: "", count: 0 }, config);
    expect(box.text).toContain('class="house"');
    expect(box.text).not.toContain("data-paint");
    expect(box.text).not.toContain("lit");
  });

  it("shows the count in the hole instead of the owl when mascot is off", () => {
    const { box } = guideView(say, off);
    expect(box.text).not.toContain("owl");
    expect(box.text).toContain('<b class="number">2</b>');
    expect(guideView({ ...say, count: 0 }, off).box.text).not.toContain(
      'class="number"',
    );
  });

  it("shows a dark, bare box with no words or actions while loading", () => {
    const { box, words, answers } = guideView(say, null);
    expect(box.text).toContain('class="house"');
    expect(box.text).not.toMatch(/lit|data-paint|owl|number/);
    expect(words.text).toBe("");
    expect(answers.text).toBe("");
  });

  it("escapes the words and writes no style attribute", () => {
    const { box, words } = guideView(
      { ...say, words: '<i style="x">', color: '" style="y' },
      config,
    );
    expect(words.text).toBe("&#60;i style=&#34;x&#34;&#62;");
    expect(box.text).not.toContain('style="');
  });
});

describe("footView", () => {
  it("is a labeled Show Pellet checkbox checked by config.mascot", () => {
    expect(footView(config).text).toBe(
      '<label><input type="checkbox" name="mascot" checked> Show Pellet</label>',
    );
    expect(footView(off).text).toBe(
      '<label><input type="checkbox" name="mascot"> Show Pellet</label>',
    );
  });

  it("is empty while loading", () => {
    expect(footView(null).text).toBe("");
  });
});
