// Delete in the edit forms: the button, and the confirm step behind it.

import { ApiError } from "./api.js";
import { type Html, html } from "./html.js";
import type { Step } from "./screen.js";

type Deletable = { deleting?: boolean; deleteError?: string };

/** `type="button"`, so Enter in a field never deletes. */
export const deleteButton = (
  what: "client" | "project",
  deleting: boolean | undefined,
  busy: boolean,
): Html =>
  html`<p class="buttons"><button type="button" class="button plain" name="delete" data-act="delete"${busy ? " disabled" : ""}>${deleting ? "Deleting..." : `Delete ${what}`}</button></p>`;

/** Keeps `s` on screen until the user confirms. `clean` is `s` without old errors. */
export function askDelete<S extends Deletable>(
  s: S,
  clean: S,
  ask: string,
  remove: () => Promise<void>,
  done: NonNullable<Step<S>["done"]>,
): Step<S> {
  return {
    state: s,
    confirm: {
      ask,
      busy: { ...clean, deleting: true },
      run: async () => {
        try {
          await remove();
        } catch (err) {
          if (!(err instanceof ApiError)) throw err;
          return {
            state: { ...clean, deleteError: err.message },
            focus: "delete",
          };
        }
        return { state: clean, done };
      },
    },
  };
}
