import { formatCost, formatTokens } from "./format.js";
import { type Html, html } from "./html.js";
import { signed, tokensOf, type View } from "./trends-data.js";

const dollars = (n: number) => `$${n.toFixed(2)}`;

export function figuresView({ trends }: View): Html {
  const { now, before, range } = trends;
  const period = range === "days" ? "30 days" : "12 weeks";
  const unpriced = [
    ...new Set([...now.unpricedModels, ...(before?.unpricedModels ?? [])]),
  ];
  const cost =
    before &&
    before.cost !== null &&
    now.cost !== null &&
    html`<p>${signed(now.cost - before.cost, dollars)} compared with the ${period} before (${formatCost(before)})</p>`;
  return html`<div class="figures"><div><p class="big">${formatCost(now)}${now.cost !== null && " estimated"}</p>${cost}</div><div><p class="big">${formatTokens(tokensOf(now))} tokens</p>${before && html`<p>${signed(tokensOf(now) - tokensOf(before), formatTokens)} tokens</p>`}</div>${!before && html`<p class="soft">No earlier data to compare with.</p>`}${unpriced.length > 0 && html`<p class="soft unpriced">+ No price for ${unpriced.join(", ")}. Their tokens are not in the cost.</p>`}</div>`;
}
