import type { Price } from "./config.js";

export interface Usage {
  model: string;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export function estimateCost(
  prices: Record<string, Price>,
  usages: Usage[],
): { cost: number | null; unpricedModels: string[] } {
  let cost = 0;
  let pricedTokens = 0;
  const unpriced = new Set<string>();
  for (const u of usages) {
    const tokens = u.input + u.output + u.cacheWrite + u.cacheRead;
    if (tokens === 0) continue;
    const p = Object.hasOwn(prices, u.model) ? prices[u.model] : undefined;
    if (!p) {
      unpriced.add(u.model);
      continue;
    }
    pricedTokens += tokens;
    cost +=
      (u.input * p.input +
        u.output * p.output +
        u.cacheWrite * p.cacheWrite +
        u.cacheRead * p.cacheRead) /
      1_000_000;
  }
  return {
    cost: pricedTokens > 0 ? cost : null,
    unpricedModels: [...unpriced].sort(),
  };
}
