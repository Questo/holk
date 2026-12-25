// A sample `Trends` for the panel tests: 30 days to 17 December 2026, day 10 empty.

import type { Totals, Trends } from "./trends-data.js";

const GAP = 10;

/** The same usage on each of `days` days. */
const usage = (
  days: number,
  cost: number,
  unpricedModels: string[] = [],
): Totals => ({
  input: 1000 * days,
  output: 2000 * days,
  cacheWrite: 3000 * days,
  cacheRead: 4000 * days,
  cost: cost * days,
  unpricedModels,
  activeMs: 3_600_000 * days,
});

const series = (cost: number, unpricedModels?: string[]) => ({
  buckets: Array.from({ length: 30 }, (_, i) =>
    i === GAP ? null : usage(1, cost, unpricedModels),
  ),
  now: usage(29, cost, unpricedModels),
  before: usage(20, cost, unpricedModels),
});

const vintervolt = series(8);
const havneby = series(4);
const unassigned = series(1, ["mystery-model"]);

const { activeMs: _now, ...now } = usage(29, 13, ["mystery-model"]);
const { activeMs: _before, ...before } = usage(20, 13, ["mystery-model"]);
// Three clients' tokens a day.
for (const sum of [now, before]) {
  sum.input *= 3;
  sum.output *= 3;
  sum.cacheWrite *= 3;
  sum.cacheRead *= 3;
}

const day = (i: number) => new Date(2026, 10, 18 + i).getTime();

export const trends: Trends = {
  range: "days",
  buckets: Array.from({ length: 30 }, (_, i) => ({
    from: day(i),
    to: i === 29 ? new Date(2026, 11, 17, 14, 30).getTime() : day(i + 1),
  })),
  clients: [
    { id: "vintervolt", name: "Vintervolt Nett", color: "Red", ...vintervolt },
    { id: "havneby", name: "Havneby Port", color: "Blue", ...havneby },
    { id: null, name: "Unassigned", color: "", ...unassigned },
  ],
  projects: [
    {
      id: "meter",
      name: "Meter portal",
      client: "Vintervolt Nett",
      now: vintervolt.now,
      before: vintervolt.before,
    },
    {
      id: "berth",
      name: "Berth planner",
      client: "Havneby Port",
      now: havneby.now,
      before: havneby.before,
    },
    {
      id: null,
      name: "Unassigned",
      client: "-",
      now: unassigned.now,
      before: unassigned.before,
    },
  ],
  now,
  before,
  hasProjects: true,
};
