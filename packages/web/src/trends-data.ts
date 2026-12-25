// The data of the Trends page and what its panels share (docs/ux/trends.md).

import {
  type GroupBy,
  getConfig,
  getUsage,
  type Totals,
  type UsageRow,
} from "./api.js";
import { groupBy } from "./usage-model.js";

export type { Totals } from "./api.js";

export type Range = "days" | "weeks";
export type Measure = "cost" | "tokens";
/** Local time, `[from, to)` in UTC milliseconds. */
export type Bucket = { from: number; to: number };
export type Sum = Omit<Totals, "activeMs">;

export type ClientSeries = {
  /** Null is "Unassigned". */
  id: string | null;
  name: string;
  color: string;
  /** One per bucket. Null is no usage. */
  buckets: (Totals | null)[];
  now: Totals | null;
  before: Totals | null;
};

export type ProjectRow = {
  id: string | null;
  name: string;
  /** The client's name. */
  client: string;
  now: Totals | null;
  before: Totals | null;
};

export type Trends = {
  range: Range;
  buckets: Bucket[];
  clients: ClientSeries[];
  projects: ProjectRow[];
  now: Sum;
  before: Sum | null;
  hasProjects: boolean;
};

/** `picked` is a bucket index. */
export type View = { trends: Trends; measure: Measure; picked: number };

const SIZES = {
  days: { count: 30, step: 1 },
  weeks: { count: 12, step: 7 },
};
/** The longest range of one read (SPEC 5). */
const MAX_READ_MS = 32 * 86_400_000;

/** `time` moved by calendar days: the local clock time stays across DST. */
function addDays(time: number, days: number): number {
  const d = new Date(time);
  d.setDate(d.getDate() + days);
  return d.getTime();
}

/** Also where DST skips midnight, and `addDays` would keep 01:00. */
const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);

const byClient = (rows: UsageRow[]) =>
  groupBy(rows, (r) => JSON.stringify(r.clientId));

function bucketsOf(range: Range, now: number): Bucket[] {
  const { count, step } = SIZES[range];
  const today = midnight(now);
  const current =
    range === "weeks"
      ? addDays(today, -((new Date(today).getDay() + 6) % 7))
      : today;
  const start = (i: number) =>
    midnight(addDays(current, (i - count + 1) * step));
  return Array.from({ length: count }, (_, i) => ({
    from: start(i),
    to: i === count - 1 ? now : start(i + 1),
  }));
}

function add(parts: Totals[]): Totals | null {
  if (!parts.length) return null;
  const total = (key: "input" | "output" | "cacheWrite" | "cacheRead") =>
    parts.reduce((n, p) => n + p[key], 0);
  return {
    input: total("input"),
    output: total("output"),
    cacheWrite: total("cacheWrite"),
    cacheRead: total("cacheRead"),
    cost: parts.every((p) => p.cost === null)
      ? null
      : parts.reduce((n, p) => n + (p.cost ?? 0), 0),
    unpricedModels: [...new Set(parts.flatMap((p) => p.unpricedModels))].sort(),
    activeMs: parts.reduce((n, p) => n + p.activeMs, 0),
  };
}

function sum(rows: Totals[]): Sum {
  const { activeMs: _, ...totals } = add(rows) ?? {
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    cost: 0,
    unpricedModels: [],
    activeMs: 0,
  };
  return totals;
}

/** Null once `alive` is false. Rejects with the `ApiError` of a failed request. */
export async function loadTrends(
  range: Range,
  now: number,
  onProgress: (n: number, of: number) => void,
  alive: () => boolean,
): Promise<Trends | null> {
  const read = <T>(request: () => Promise<T>): Promise<T> => {
    if (!alive()) throw new Error("stopped");
    return request();
  };
  const readPeriod = async (from: number, to: number, groupBy: GroupBy) => {
    const rows: UsageRow[] = [];
    for (let a = from; a < to; a += MAX_READ_MS) {
      const b = Math.min(a + MAX_READ_MS, to);
      rows.push(...(await read(() => getUsage(a, groupBy, b))));
    }
    return rows;
  };
  try {
    const config = await read(getConfig);
    const buckets = bucketsOf(range, now);
    const inBuckets: UsageRow[][] = [];
    for (const [i, { from, to }] of buckets.entries()) {
      const rows = await read(() => {
        onProgress(i + 1, buckets.length);
        return getUsage(from, "client", to);
      });
      inBuckets.push(rows);
    }
    const { count, step } = SIZES[range];
    const first = buckets[0]?.from ?? now;
    const clientsNow = await readPeriod(first, now, "client");
    const projectsNow = await readPeriod(first, now, "project");
    const from = midnight(addDays(first, -count * step));
    const to = addDays(now, -count * step);
    const clientsBefore = await readPeriod(from, to, "client");
    const projectsBefore = await readPeriod(from, to, "project");
    if (!alive()) return null;

    const inBucket = inBuckets.map(byClient);
    const clientNow = byClient(clientsNow);
    const clientBefore = byClient(clientsBefore);
    const used = new Set<string | null>(
      [...inBucket, clientNow, clientBefore].flatMap((m) =>
        [...m.keys()].map((k) => JSON.parse(k) as string | null),
      ),
    );
    // Config order, then ids the config no longer has, then Unassigned.
    const ids = new Set<string | null>([
      ...config.clients.map((c) => c.id),
      ...used,
    ]);
    ids.delete(null);
    const known = new Map(config.clients.map((c) => [c.id, c]));
    const clientName = (id: string) => known.get(id)?.name ?? id;
    const of = (groups: Map<string, UsageRow[]>, id: string | null) =>
      add(groups.get(JSON.stringify(id)) ?? []);
    const clients = [...ids, null]
      .filter((id) => used.has(id))
      .map((id) => ({
        id,
        name: id ? clientName(id) : "Unassigned",
        color: (id && known.get(id)?.color) || "",
        buckets: inBucket.map((groups) => of(groups, id)),
        now: of(clientNow, id),
        before: of(clientBefore, id),
      }));

    const key = (r: UsageRow) => JSON.stringify([r.clientId, r.projectId]);
    const projectNow = groupBy(projectsNow, key);
    const projectBefore = groupBy(projectsBefore, key);
    const names = new Map(config.projects.map((p) => [p.id, p.name]));
    const projects = [
      ...new Set([...projectNow.keys(), ...projectBefore.keys()]),
    ].map((k) => {
      const [clientId, projectId] = JSON.parse(k) as (string | null)[];
      return {
        id: projectId ?? null,
        name: projectId ? (names.get(projectId) ?? projectId) : "Unassigned",
        client: clientId ? clientName(clientId) : "-",
        now: add(projectNow.get(k) ?? []),
        before: add(projectBefore.get(k) ?? []),
      };
    });

    return {
      range,
      buckets,
      clients,
      projects,
      now: sum(clientsNow),
      before: clientsBefore.length ? sum(clientsBefore) : null,
      hasProjects: config.projects.length > 0,
    };
  } catch (err) {
    if (!alive()) return null;
    throw err;
  }
}

export function bucketLabel(
  bucket: Bucket,
  range: Range,
  isLast: boolean,
): string {
  if (isLast) return range === "days" ? "Today" : "This week";
  // "Thu Dec 17 2026", in English in every browser locale.
  const [weekday, month, day] = new Date(bucket.from).toDateString().split(" ");
  return `${weekday} ${Number(day)} ${month}`;
}

/** All four kinds of token. */
export const tokensOf = (t: Sum): number =>
  t.input + t.output + t.cacheWrite + t.cacheRead;

export function signed(diff: number, format: (n: number) => string): string {
  const sign = diff > 0 ? "+" : diff < 0 ? "-" : "";
  return `${sign}${format(Math.abs(diff))}`;
}
