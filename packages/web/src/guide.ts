import type { Config } from "./api.js";
import { type Html, html } from "./html.js";
import type { Say } from "./screen.js";

const house = html`<svg viewBox="0 0 320 370"><path class="cord" d="M160 0V50"/><path class="front" d="M24 118 160 62 296 118V362H24Z"/><path class="seam" d="M92 100V362M160 70V362M228 100V362"/><circle class="rim" cx="160" cy="216" r="110"/><circle class="hole" cx="160" cy="216" r="101"/><path class="roof" d="M160 38 320 106V130L160 64 0 130V106Z"/><rect class="perch" x="92" y="312" width="136" height="13"/></svg>`;

/** A null config means loading: a dark, bare box and a silent Pellet. */
export function guideView(
  say: Say,
  config: Config | null,
): { box: Html; words: Html; answers: Html } {
  const color = config && say.color;
  const inHole =
    config &&
    (config.mascot
      ? html`<div class="owl ${say.pose}"></div>`
      : say.count > 0 && html`<b class="number">${say.count}</b>`);
  return {
    box: html`<div${config && say.count > 0 ? html` class="lit"` : ""}><div class="house"${color ? html` data-paint="${color}"` : ""} aria-hidden="true">${house}${inHole}</div></div>`,
    words: html`${config && say.words}`,
    answers: config ? say.actions : html``,
  };
}

export function footView(config: Config | null): Html {
  if (!config) return html``;
  return html`<label><input type="checkbox" name="mascot"${config.mascot ? html` checked` : ""}> Show Pellet</label>`;
}
