import { type Html, html } from "./html.js";
import { activeView } from "./trends-active.js";
import { chartView, readoutView } from "./trends-chart.js";
import type { Measure, Range, Trends } from "./trends-data.js";
import { figuresView } from "./trends-figures.js";
import { numbersView } from "./trends-numbers.js";
import { projectsView } from "./trends-projects.js";

export type PageState = {
  range: Range;
  measure: Measure;
  picked: number;
  trends: Trends | null;
  progress: { n: number; of: number } | null;
  error: string;
};

const SLOTS = [
  "head",
  "status",
  "figures",
  "chart",
  "readout",
  "active",
  "projects",
  "numbers",
] as const;

type Slots = Record<(typeof SLOTS)[number], Html>;

const RANGES: [Range, string][] = [
  ["days", "30 days"],
  ["weeks", "12 weeks"],
];

const head = (range: Range) =>
  html`<div class="title"><h1>Trends</h1><div class="range" role="group" aria-label="Range">${RANGES.map(
    ([id, label]) =>
      html`<button type="button" data-act="range:${id}" aria-pressed="${String(id === range)}">${label}</button>`,
  )}</div></div>`;

/** What stands in place of the panels, or null when they can be drawn. */
function status({ trends, progress, error, range }: PageState): Html | null {
  if (error)
    return html`<p>Could not load trends: ${error}</p><button type="button" class="button plain" data-act="retry">Try again</button>`;
  if (!trends)
    return progress
      ? html`<p>Reading ${progress.n} of ${progress.of} ${range}...</p>`
      : html``;
  if (!trends.before && trends.clients.every((c) => !c.now))
    return html`<p>No usage in this period.</p>`;
  return null;
}

export function trendsView(state: PageState): Slots {
  const slots = Object.fromEntries(SLOTS.map((id) => [id, html``])) as Slots;
  slots.head = head(state.range);
  const message = status(state);
  if (message || !state.trends) {
    slots.status = message ?? slots.status;
    return slots;
  }
  const { trends, measure, picked } = state;
  const view = { trends, measure, picked };
  return {
    ...slots,
    figures: figuresView(view),
    chart: chartView(view),
    readout: readoutView(view),
    active: activeView(view),
    projects: projectsView(view),
    numbers: numbersView(view),
  };
}
