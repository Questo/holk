// How the dashboard writes numbers and times.

export function formatTokens(n: number): string {
  // From 999,950 one decimal of "k" would read "1000.0k".
  if (n >= 999_950) return `${(n / 1_000_000).toFixed(1)}M`;
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;
}

/** "+" means some models have no price, so the real cost is higher. */
export function formatCost(total: {
  cost: number | null;
  unpricedModels: string[];
}): string {
  if (total.cost === null) return "no price";
  return `$${total.cost.toFixed(2)}${total.unpricedModels.length ? "+" : ""}`;
}

export function formatDuration(ms: number): string {
  const min = Math.floor(ms / 60_000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

export function formatSince(time: number, now: number): string {
  return now - time < 60_000 ? "now" : formatDuration(now - time);
}
