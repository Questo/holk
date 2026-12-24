import { html } from "./html.js";
import type { Form, Say } from "./screen.js";

export const stubSay = (): Say => ({
  words: "",
  pose: "calm",
  color: "",
  count: 0,
  actions: html``,
});

/** A form that does nothing, until its issue writes it. */
export const stubForm = (): Form<unknown> => ({
  open: async () => null,
  view: () => html``,
  say: stubSay,
  edit: (s) => s,
  live: () => ({}),
  act: (state) => ({ state }),
  submit: async (state) => ({ state }),
});
