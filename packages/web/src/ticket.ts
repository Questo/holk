import { type Html, html } from "./html.js";

const compile = (pattern: string): RegExp | null => {
  try {
    return new RegExp(pattern, "g");
  } catch {
    return null;
  }
};

/** The first non-empty match, as the daemon reads it. */
export function ticketIn(pattern: string, branch: string): string | null {
  const re = pattern ? compile(pattern) : null;
  // shortcut: a very slow pattern can freeze the tab, accepted in docs/ux/clients.md.
  for (const m of re ? branch.matchAll(re) : []) if (m[0]) return m[0];
  return null;
}

export function previewHtml(pattern: string, branches: string[]): Html {
  if (!compile(pattern)) return html`This pattern is not valid.`;
  if (branches.length === 0) return html`No branches to test it on yet.`;
  const lines = [...new Set(branches)]
    .slice(0, 3)
    .map(
      (b, i) =>
        html`${i > 0 && html`<br>`}${b} <b>${ticketIn(pattern, b) ?? "No ticket"}</b>`,
    );
  return html`${lines}`;
}
