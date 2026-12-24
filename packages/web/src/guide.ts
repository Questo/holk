import type { Config } from "./api.js";
import { type Html, html } from "./html.js";
import type { Say } from "./screen.js";

export function guideView(
  _say: Say,
  _config: Config | null,
): { box: Html; words: Html; answers: Html } {
  return { box: html``, words: html``, answers: html`` };
}

export function footView(_config: Config | null): Html {
  return html``;
}
