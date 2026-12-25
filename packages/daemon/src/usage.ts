import type { HolkEvent } from "@holk/shared";
import type { Config } from "./config.js";
import { estimateCost } from "./cost.js";
import {
  activeIntervals,
  clipIntervals,
  type Interval,
  type MessageEvent,
  unionMs,
} from "./intervals.js";
import type { Logger } from "./log.js";
import type { createProjectMapper } from "./projects.js";
import type { Store } from "./store.js";
import { ticketFor } from "./ticket.js";

export type GroupBy = "client" | "project" | "ticket";
type Key = {
  clientId: string | null;
  projectId?: string | null;
  ticket?: string | null;
};
export type Totals = {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  cost: number | null;
  unpricedModels: string[];
  activeMs: number;
};
export type UsageRow = Key & Totals;
export type Mapper = ReturnType<typeof createProjectMapper>;

// Each mapper call runs a store query; memoize per path for one request.
export function memoMapper(mapper: Mapper): Mapper {
  const memo = new Map<string, ReturnType<Mapper>>();
  return (p) => {
    if (!memo.has(p)) memo.set(p, mapper(p));
    return memo.get(p) ?? null;
  };
}

/** True if an ignored path wins for the path of an event. */
export function isIgnored(mapper: Mapper, path: string | null): boolean {
  const hit = path === null ? null : mapper(path);
  return hit !== null && "ignored" in hit;
}

export function groupKey(
  config: Config,
  mapper: Mapper,
  groupBy: GroupBy,
  e: MessageEvent,
  log?: Logger,
): Key {
  const hit = e.path === null ? null : mapper(e.path);
  const key: Key = { clientId: hit?.clientId ?? null };
  if (groupBy === "client") return key;
  key.projectId = hit?.projectId ?? null;
  if (groupBy === "project") return key;
  key.ticket = ticketFor(config, key.projectId, e.branch, log);
  return key;
}

// Totals for one group: `messages` are the group's events in range, `intervals` its clipped intervals.
export function groupTotals(
  config: Config,
  messages: MessageEvent[],
  intervals: Interval<unknown>[],
): Totals {
  const sum = (f: "input" | "output" | "cacheWrite" | "cacheRead") =>
    messages.reduce((a, m) => a + m.payload[f], 0);
  return {
    input: sum("input"),
    output: sum("output"),
    cacheWrite: sum("cacheWrite"),
    cacheRead: sum("cacheRead"),
    ...estimateCost(
      config.prices,
      messages.map((m) => m.payload),
    ),
    activeMs: unionMs(intervals),
  };
}

const isMsg = (e: HolkEvent): e is MessageEvent => e.kind === "session.message";
const cmp = (a: string | null | undefined, b: string | null | undefined) =>
  a === b ? 0 : a == null ? 1 : b == null ? -1 : a < b ? -1 : 1;

/**
 * The messages in `[from, to)`, and per key those messages with the active intervals
 * clipped to the range. A key can have intervals and no message. A null key leaves out
 * the message and the intervals that start with it.
 */
export function rollup(
  store: Store,
  config: Config,
  from: number,
  to: number,
  keyOf: (e: MessageEvent) => string | null,
) {
  const gapMs = config.activeGapMinutes * 60_000;
  // Read past `to` so an interval that crosses it is found, and back from `from` for the same reason.
  const wide = store.messages(from, to + gapMs).filter(isMsg);
  const ids = [...new Set(wide.map((e) => e.itemId))];
  const all = [...store.messageBefore(from, ids).filter(isMsg), ...wide];
  const intervals = clipIntervals(activeIntervals(all, gapMs, keyOf), from, to);

  const groups = new Map<
    string,
    { msgs: MessageEvent[]; ivs: Interval<string | null>[] }
  >();
  const group = (k: string) => {
    const g = groups.get(k) ?? { msgs: [], ivs: [] };
    groups.set(k, g);
    return g;
  };
  const messages: MessageEvent[] = [];
  for (const e of wide) {
    const k = e.time < to ? keyOf(e) : null;
    if (k === null) continue;
    messages.push(e);
    group(k).msgs.push(e);
  }
  for (const i of intervals) if (i.key !== null) group(i.key).ivs.push(i);
  return { messages, groups };
}

export function usageRows(o: {
  store: Store;
  config: Config;
  mapper: Mapper;
  from: number;
  to: number;
  groupBy: GroupBy;
  log?: Logger;
}): { rows: UsageRow[] } {
  const { store, config, from, to, groupBy, log } = o;
  const mapper = memoMapper(o.mapper);
  // One key per message: a regex can time out between the interval and token passes.
  const keys = new Map<MessageEvent, string>();
  const { groups } = rollup(store, config, from, to, (e) => {
    if (isIgnored(mapper, e.path)) return null;
    const k =
      keys.get(e) ?? JSON.stringify(groupKey(config, mapper, groupBy, e, log));
    keys.set(e, k);
    return k;
  });
  const rows = [...groups].map(
    ([k, g]) =>
      ({
        ...(JSON.parse(k) as Key),
        ...groupTotals(config, g.msgs, g.ivs),
      }) as UsageRow,
  );
  return {
    rows: rows.sort(
      (a, b) =>
        cmp(a.clientId, b.clientId) ||
        cmp(a.projectId, b.projectId) ||
        cmp(a.ticket, b.ticket),
    ),
  };
}
