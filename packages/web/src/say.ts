import { html } from "./html.js";
import type { Say } from "./screen.js";

/** A bubble with no words and no actions, to spread over. */
export const emptySay = (): Say => ({
  words: "",
  pose: "calm",
  color: "",
  count: 0,
  actions: html``,
});
