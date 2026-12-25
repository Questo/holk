import { formatCost, formatDuration, formatTokens } from "./format.js";
import { COLORS, type Html, html } from "./html.js";
import {
  bucketLabel,
  type ClientSeries,
  type Measure,
  type Totals,
  tokensOf,
  type View,
} from "./trends-data.js";

const amount = (t: Totals, measure: Measure) =>
  measure === "cost" ? (t.cost ?? 0) : tokensOf(t);

const usedAt = (clients: ClientSeries[], i: number) =>
  clients.flatMap((client) => {
    const usage = client.buckets[i];
    return usage ? [{ client, usage }] : [];
  });

/** "Thu 18 December", or "Today" and "This week" for the last. */
function longName({ trends }: View, i: number): string {
  const { buckets, range } = trends;
  const bucket = buckets[i];
  if (!bucket) return "";
  const isLast = i === buckets.length - 1;
  if (isLast) return bucketLabel(bucket, range, true);
  const month = new Date(bucket.from).toLocaleDateString("en-GB", {
    month: "long",
  });
  return bucketLabel(bucket, range, false).replace(/\S+$/, month);
}

function total(usages: Totals[], measure: Measure): string {
  if (measure === "tokens")
    return `${formatTokens(usages.reduce((n, t) => n + tokensOf(t), 0))} tokens`;
  if (usages.every((t) => t.cost === null)) return "no price";
  const cost = formatCost({
    cost: usages.reduce((n, t) => n + (t.cost ?? 0), 0),
    unpricedModels: usages.flatMap((t) => t.unpricedModels),
  });
  return `${cost} estimated`;
}

/** The next 1, 2, 4, 5 or 10 times a power of ten. */
function axisTop(max: number): number {
  if (max <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 4, 5].find((m) => m * power >= max) ?? 10) * power;
}

function columns(view: View): Html {
  const { trends, measure, picked } = view;
  const { buckets, clients, range } = trends;
  const used = buckets.map((_, i) => usedAt(clients, i));
  const top = axisTop(
    Math.max(
      0,
      ...used.map((u) =>
        u.reduce((n, { usage }) => n + amount(usage, measure), 0),
      ),
    ),
  );
  const label = (n: number) => (measure === "cost" ? `$${n}` : formatTokens(n));

  const cols = used.map((parts, i) => {
    let y = 100;
    const rects = parts.map(({ client, usage }) => {
      const height = (amount(usage, measure) / top) * 100;
      if (!height) return false;
      // A 2 px gap (1.25 units of 160 px) under all but the lowest segment,
      // and at least 1 px so little usage still shows.
      const gap = y < 100 ? 1.25 : 0;
      y -= height;
      const paint = COLORS[client.color];
      return html`<rect x="0" y="${y.toFixed(2)}" width="10" height="${Math.max(height - gap, 0.625).toFixed(2)}"${paint && html` data-paint="${paint}"`}/>`;
    });
    const usage = parts.length
      ? total(
          parts.map((p) => p.usage),
          measure,
        )
      : "No usage";
    return html`<label><input class="sr" type="radio" name="bucket" value="${i}"${i === picked && html` checked`} aria-label="${longName(view, i)}, ${usage}"><svg viewBox="0 0 10 100" preserveAspectRatio="none" aria-hidden="true">${rects}</svg><span class="mark"></span></label>`;
  });

  // Every 7th day or 4th week, counted back from the last.
  const step = range === "days" ? 7 : 4;
  const dates = buckets.map((bucket, i) => {
    const isLast = i === buckets.length - 1;
    const text =
      (buckets.length - 1 - i) % step === 0 &&
      bucketLabel(bucket, range, isLast).replace(isLast ? "" : /^\S+ /, "");
    return html`<span>${text}</span>`;
  });

  return html`<div class="plot"><div class="axis"><span>${label(top)}</span><span>${label(top / 2)}</span><span>${label(0)}</span></div><div class="columns" role="radiogroup" aria-label="${range === "days" ? "Day" : "Week"}">${cols}</div><div class="dates">${dates}</div></div>`;
}

export function chartView(view: View): Html {
  const { trends, measure } = view;
  const buttons = (["cost", "tokens"] as const).map(
    (m) =>
      html`<button type="button" data-act="measure:${m}" aria-pressed="${String(m === measure)}">${m === "cost" ? "Cost" : "Tokens"}</button>`,
  );
  const body =
    measure === "cost" && trends.now.cost === null
      ? html`<p class="soft">No model has a price. Add prices in config.json to see cost.</p>`
      : columns(view);
  return html`<div class="chart"><div class="head"><h2>${trends.range === "days" ? "Per day" : "Per week"}</h2><div class="measure" role="group" aria-label="Measure">${buttons}</div></div>${body}</div>`;
}

export function readoutView(view: View): Html {
  const { trends, measure, picked } = view;
  const parts = usedAt(trends.clients, picked);
  const isLast = picked === trends.buckets.length - 1;
  const rows = parts.map(({ client, usage }) => {
    const kinds =
      measure === "tokens" &&
      html`<span class="soft kinds">${formatTokens(usage.input)} in, ${formatTokens(usage.output)} out, ${formatTokens(usage.cacheWrite)} cache write, ${formatTokens(usage.cacheRead)} cache read</span>`;
    const value =
      measure === "cost" ? formatCost(usage) : formatTokens(tokensOf(usage));
    return html`<li><span>${client.name}</span> <span>${value}${measure === "tokens" && " tokens"}</span> <span class="soft">${formatDuration(usage.activeMs)} active</span>${kinds}</li>`;
  });
  const sum = parts.length
    ? total(
        parts.map((p) => p.usage),
        measure,
      )
    : "No usage";
  return html`<div class="readout"><p><strong>${longName(view, picked)}</strong>${isLast && " so far"}: ${sum}</p><ul>${rows}</ul></div>`;
}
