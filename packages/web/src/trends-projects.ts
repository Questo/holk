import { formatCost, formatDuration } from "./format.js";
import { type Html, html } from "./html.js";
import {
  type ProjectRow,
  signed,
  type Totals,
  tokensOf,
  type View,
} from "./trends-data.js";

const dollars = (n: number) => `$${n.toFixed(2)}`;
/** No usage in a period costs 0. Null is no price. */
const costOf = (t: Totals | null) => (t ? t.cost : 0);
const tokens = (t: Totals | null) => (t ? tokensOf(t) : 0);

function costChange({ now, before }: ProjectRow): number | null {
  const a = costOf(now);
  const b = costOf(before);
  return a === null || b === null ? null : a - b;
}

export function projectsView({ trends }: View): Html {
  const { before } = trends;
  const noPrice = trends.now.cost === null || before?.cost === null;
  const size = (p: ProjectRow) => {
    if (before)
      return Math.abs(
        noPrice ? tokens(p.now) - tokens(p.before) : (costChange(p) ?? 0),
      );
    return noPrice ? tokens(p.now) : (costOf(p.now) ?? 0);
  };
  const rows = trends.projects
    .toSorted((a, b) => size(b) - size(a))
    .map((p) => {
      const cost = costChange(p);
      const active = (p.now?.activeMs ?? 0) - (p.before?.activeMs ?? 0);
      return html`<tr><td class="project">${p.name}</td><td class="client">${p.client}</td><td data-label="Cost">${p.now ? formatCost(p.now) : "$0.00"}</td>${before && html`<td data-label="Change">${cost === null ? "no price" : signed(cost, dollars)}</td>`}<td data-label="Active">${formatDuration(p.now?.activeMs ?? 0)}</td>${before && html`<td data-label="Change">${signed(active, formatDuration)}</td>`}</tr>`;
    });
  const change = before && html`<th scope="col">Change</th>`;
  return html`<div class="projects"><h2>Projects, biggest change first</h2>${!trends.hasProjects && html`<p class="soft">All usage is Unassigned. Add projects in <a href="clients.html">Clients &amp; projects</a>.</p>`}<table><thead><tr><th scope="col">Project</th><th scope="col">Client</th><th scope="col">Cost</th>${change}<th scope="col">Active</th>${change}</tr></thead><tbody>${rows}</tbody></table></div>`;
}
