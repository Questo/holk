import { formatDuration } from "./format.js";
import { COLORS, type Html, html } from "./html.js";
import type { View } from "./trends-data.js";

const HEIGHT = 28;

export function activeView({ trends, picked }: View): Html {
  const { clients, buckets, before, range } = trends;
  const period = range === "days" ? "30 days" : "12 weeks";
  const max = Math.max(
    1,
    ...clients.flatMap((c) => c.buckets.map((b) => b?.activeMs ?? 0)),
  );
  const rows = clients.map((c) => {
    const paint = COLORS[c.color];
    const data = paint && html` data-paint="${paint}"`;
    const cols = c.buckets.map((b, i) => {
      if (!b?.activeMs) return false;
      // At least 1 unit, so a few minutes still show.
      const height =
        b.activeMs &&
        Math.max(1, Math.round((b.activeMs / max) * HEIGHT * 100) / 100);
      return html`<rect class="column" x="${i * 10 + 1}" y="${HEIGHT - height}" width="8" height="${height}"${data}/>`;
    });
    return html`<li><span class="swatch"${data}></span><span class="name">${c.name}</span><svg viewBox="0 0 ${buckets.length * 10} 32" preserveAspectRatio="none" aria-hidden="true">${cols}<rect class="mark" x="${picked * 10}" y="29" width="10" height="3"/></svg><span class="now"><span class="sr">${period} </span>${formatDuration(c.now?.activeMs ?? 0)}</span>${before && html`<span class="before soft"><span class="sr">before </span>${formatDuration(c.before?.activeMs ?? 0)}</span>`}</li>`;
  });
  return html`<div class="active"><h2>Active time per client</h2><p class="heads soft" aria-hidden="true"><span>${period}</span>${before && html`<span>before</span>`}</p><ul>${rows}</ul></div>`;
}
