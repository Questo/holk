import type { Config } from "./api.js";
import {
  assignList,
  type Dash,
  type Days,
  type Directory,
  type UsageNode,
  type UsageTree,
} from "./dashboard-model.js";
import { formatCost, formatDuration, formatTokens } from "./format.js";
import { type Html, html, nestBox } from "./html.js";

const RANGES: [Days, string][] = [
  [1, "Today"],
  [7, "7 days"],
  [30, "30 days"],
];

const total = (usage: UsageTree): Html =>
  html`<p class="sum">${formatCost(usage)}</p><p class="soft">estimated, ${formatTokens(usage.tokens)} tokens</p>`;

const figures = (name: string, middle: string, cost: string): Html =>
  html`<span class="label">${name}</span><span class="num soft">${middle}</span><span class="num">${cost}</span>`;

const counts = (n: UsageNode): Html =>
  html`<p class="counts">${formatTokens(n.input)} in, ${formatTokens(n.output)} out, ${formatTokens(n.cacheWrite)} cache write, ${formatTokens(n.cacheRead)} cache read</p>`;

// Node keys repeat across parents, so `data-key` is the whole path.
const row = (
  node: UsageNode,
  box: Html | false,
  parents: string[] = [],
  body?: Html[],
): Html => {
  const path = [...parents, node.key];
  return html`<details data-key="${JSON.stringify(path)}"><summary>${box}${figures(node.label, formatDuration(node.activeMs), formatCost(node))}</summary>${counts(node)}${body ?? node.children.map((child) => row(child, false, path))}</details>`;
};

const directory = (dir: Directory, config: Config | null): Html =>
  html`<p class="leaf">${figures(dir.path, `${formatTokens(dir.tokens)} tokens`, formatCost(dir))}</p>${config && assignList(config, dir.path)}`;

function table({ clients, directories }: UsageTree, config: Config | null) {
  // The key "" is Unassigned: it opens its directories, not its projects.
  return clients.map((c) =>
    row(
      c,
      nestBox(c.color, false),
      [],
      c.key === "" ? directories.map((d) => directory(d, config)) : undefined,
    ),
  );
}

const note = (models: string[]): Html | false =>
  models.length > 0 &&
  html`<p class="soft note">+ No price for ${models.join(", ")}. Their tokens are not in the cost.</p>`;

const body = ({ usage, usageError, config }: Dash): Html => {
  if (usageError)
    return html`<p class="soft">Could not load usage: ${usageError}</p>`;
  if (!usage)
    return html`<ul class="blank" aria-hidden="true"><li></li><li></li><li></li></ul>`;
  if (!usage.clients.length)
    return html`<p class="soft">No usage in this period.</p>`;
  return html`${total(usage)}${table(usage, config)}${note(usage.unpricedModels)}`;
};

/** The "Usage" panel. */
export function usageView(dash: Dash): Html {
  const buttons = RANGES.map(
    ([d, label]) =>
      html`<button type="button" data-act="days:${d}" aria-pressed="${String(d === dash.days)}">${label}</button>`,
  );
  return html`<h2>Usage</h2><div class="range" role="group" aria-label="Period">${buttons}</div>${body(dash)}`;
}
