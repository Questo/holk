import { formatCost, formatDuration, formatTokens } from "./format.js";
import { type Html, html } from "./html.js";
import { bucketLabel, tokensOf, type View } from "./trends-data.js";

export function numbersView({ trends }: View): Html {
  const { buckets, clients, range } = trends;
  const unit = range === "days" ? "day" : "week";
  const heads = clients.map(
    (c) =>
      html`<th scope="col">${c.name} cost</th><th scope="col">${c.name} tokens</th><th scope="col">${c.name} active time</th>`,
  );
  const rows = buckets.map((bucket, i) => {
    const cells = clients.map((c) => {
      const t = c.buckets[i];
      return t
        ? html`<td>${formatCost(t)}</td><td>${formatTokens(tokensOf(t))}</td><td>${formatDuration(t.activeMs)}</td>`
        : html`<td>-</td><td>-</td><td>-</td>`;
    });
    return html`<tr><th scope="row">${bucketLabel(bucket, range, i === buckets.length - 1)}</th>${cells}</tr>`;
  });
  return html`<details class="numbers" data-key="numbers"><summary>Show the numbers per ${unit}</summary><div class="scroll" tabindex="0"><table><thead><tr><th scope="col">${range === "days" ? "Day" : "Week"}</th>${heads}</tr></thead><tbody>${rows}</tbody></table></div></details>`;
}
