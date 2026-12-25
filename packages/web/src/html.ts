/** Only `html` makes one. A look-alike object, for example from JSON, is escaped. */
export type Html = { text: string };

class Markup implements Html {
  constructor(readonly text: string) {}
}

function render(value: unknown): string {
  if (value instanceof Markup) return value.text;
  if (Array.isArray(value)) return value.map(render).join("");
  if (value === null || value === undefined || value === false) return "";
  return String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function html(
  strings: TemplateStringsArray,
  ...values: unknown[]
): Html {
  return new Markup(String.raw({ raw: strings }, ...values.map(render)));
}

export const plural = (n: number, word: string): string =>
  `${n} ${word}${n === 1 ? "" : "s"}`;

/** The last folder name. The daemon can run on Windows, so both separators count. */
export const baseName = (path: string): string =>
  path.split(/[/\\]/).filter(Boolean).pop() ?? path;

/** "Ignore" or "Stop ignoring". The path names the button for screen readers. */
export const ignoreButton = (
  path: string,
  ignored: boolean,
  disabled = false,
): Html =>
  html`<button type="button" class="button plain" data-act="${ignored ? "ignore" : "unignore"}:${path}"${disabled && html` disabled`}>${ignored ? "Ignore" : "Stop ignoring"}<span class="sr"> ${path}</span></button>`;

export const COLORS: Record<string, string> = {
  Red: "#B23A2B",
  Blue: "#2A6DA6",
  Ochre: "#8F6410",
  Purple: "#84478A",
  Teal: "#1F7168",
  Indigo: "#5558B0",
  Pink: "#A8386B",
  Slate: "#59626E",
};

export type Hole = "eyes" | "dark" | "boarded" | "dashed";

const INSIDE: Partial<Record<Hole, Html>> = {
  eyes: html`<circle cx="11" cy="21" r="2"/><circle cx="17" cy="21" r="2"/>`,
  boarded: html`<path class="board" d="M8 21H20"/>`,
};

/** The small nesting box. The entry sets `--paint` from `data-paint` (ADR 0008). */
export const nestBox = (color: string, lit: boolean, hole?: Hole): Html =>
  html`<svg class="box${lit ? " lit" : ""}${hole ? html` ${hole}` : ""}"${color ? html` data-paint="${color}"` : ""} viewBox="0 0 28 34" aria-hidden="true"><path class="front" d="M3 11 14 4 25 11V33H3Z"/><circle class="hole" cx="14" cy="21" r="7"/>${hole && INSIDE[hole]}<path class="roof" d="M14 0 28 9V13L14 4 0 13V9Z"/></svg>`;
