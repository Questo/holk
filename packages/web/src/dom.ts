// The DOM helpers of the entries. Only they and this module may touch `document`.

import type { Html } from "./html.js";

export const quoted = (attr: string, value: string) =>
  `[${attr}="${CSS.escape(value)}"]`;

const drawn = new Map<Element, string>();

export function setPaint(box: Element): void {
  for (const el of box.querySelectorAll<SVGElement>("[data-paint]"))
    el.style.setProperty("--paint", el.dataset.paint ?? "");
}

/** A "Mark read" goes with its item, so focus needs somewhere else to go. */
export const afterRead = (own: string): string[] => [
  own,
  '[data-act="read"]',
  "[data-pick]",
  "button, a[href], select",
];

/** Finds the focused element again after a redraw. */
function selectorsOf(el: HTMLElement): string[] {
  const name = el.getAttribute("name");
  const { act, pick, read } = el.dataset;
  const href = el.getAttribute("href");
  if (name && el instanceof HTMLInputElement && el.type === "radio")
    return [quoted("name", name) + quoted("value", el.value)];
  if (name) return [quoted("name", name)];
  // Many rows have a "Mark read", so the item comes before the act.
  if (read) {
    // A title link loses `data-read` once read, so its `href` is tried too.
    const own =
      quoted("data-read", read) + (act ? quoted("data-act", act) : "");
    if (act === "read") return afterRead(own);
    return href ? [own, quoted("href", href)] : [own];
  }
  if (act) return [quoted("data-act", act)];
  // "Next" picks another row each time.
  if (pick) return [quoted("data-pick", pick), "[data-pick]"];
  if (href) return [quoted("href", href)];
  if (el.tagName !== "SUMMARY") return [];
  const key = el.parentElement?.dataset.key;
  return [key ? `${quoted("data-key", key)} > summary` : "summary"];
}

/** A `data-key`, or else the position. */
const detailsId = (d: HTMLDetailsElement, i: number) => d.dataset.key ?? i;

/** Writes HTML if it changed. Keeps focus, typed passwords and open details. */
export function put(box: HTMLElement, content: Html): void {
  if (drawn.get(box) === content.text) return;
  const passwords = [
    ...box.querySelectorAll<HTMLInputElement>("input[type=password]"),
  ].map((input) => [input.name, input.value] as const);
  const open = new Set(
    [...box.querySelectorAll("details")].flatMap((d, i) =>
      d.open ? [detailsId(d, i)] : [],
    ),
  );
  const active = document.activeElement;
  const focused =
    active instanceof HTMLElement && box.contains(active)
      ? selectorsOf(active)
      : [];

  box.innerHTML = content.text;
  drawn.set(box, content.text);
  setPaint(box);

  for (const [name, value] of passwords) {
    const input = box.querySelector<HTMLInputElement>(quoted("name", name));
    if (input) input.value = value;
  }
  box.querySelectorAll("details").forEach((d, i) => {
    if (open.has(detailsId(d, i))) d.open = true;
  });
  focused
    .map((selector) => box.querySelector<HTMLElement>(selector))
    .find((el) => el !== null)
    ?.focus({ preventScroll: true }); // A poll redraw must not scroll.
}

/** Empties the element and forgets what was drawn. */
export function fresh(el: Element): void {
  el.replaceChildren();
  drawn.delete(el);
}
