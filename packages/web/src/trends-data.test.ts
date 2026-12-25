import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Config, type UsageRow } from "./api.js";
import { bucketLabel, loadTrends, type Range, signed } from "./trends-data.js";

const at = (month: number, day: number, hour = 0, min = 0) =>
  new Date(2026, month - 1, day, hour, min).getTime();

const config: Config = {
  mascot: true,
  clients: [
    { id: "a", name: "Acme", color: "Red" },
    { id: "b", name: "Bolt" },
  ],
  projects: [{ id: "shop", clientId: "a", name: "Shop" }],
};

const row = (clientId: string | null, more: Partial<UsageRow> = {}) => ({
  clientId,
  input: 1,
  output: 2,
  cacheWrite: 3,
  cacheRead: 4,
  cost: 1,
  unpricedModels: [],
  activeMs: 10,
  ...more,
});

type Call = { from: number; to: number; groupBy: string };

/** Answers like the daemon. `calls` holds the usage reads in order. */
function daemon(rows: (call: Call) => UsageRow[] = () => [], failAt = -1) {
  const calls: Call[] = [];
  const state = { requests: 0, open: 0, most: 0 };
  vi.stubGlobal("fetch", async (url: string) => {
    state.most = Math.max(state.most, ++state.open);
    await null;
    state.open--;
    if (state.requests++ === failAt) {
      return new Response('{"error":"boom"}', { status: 500 });
    }
    if (url === "/api/config") return Response.json(config);
    const q = new URL(url, "http://x").searchParams;
    const call = {
      from: Number(q.get("from")),
      to: Number(q.get("to")),
      groupBy: q.get("groupBy") ?? "",
    };
    calls.push(call);
    return Response.json({ rows: rows(call) });
  });
  return { calls, state };
}

const load = (range: Range, now: number) =>
  loadTrends(
    range,
    now,
    () => {},
    () => true,
  );

beforeEach(() => vi.stubEnv("TZ", "Europe/Stockholm"));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("loadTrends buckets", () => {
  it("has 30 local days, today last and ending now, across a DST change", async () => {
    daemon();
    const t = await load("days", at(4, 10, 14, 30));
    expect(t?.buckets).toHaveLength(30);
    expect(t?.buckets[0]).toEqual({ from: at(3, 12), to: at(3, 13) });
    // 29 March has 23 hours.
    expect(t?.buckets[17]).toEqual({ from: at(3, 29), to: at(3, 30) });
    expect(t?.buckets[29]).toEqual({ from: at(4, 10), to: at(4, 10, 14, 30) });
  });

  it("has 12 weeks from Monday, the current week last, across a DST change", async () => {
    daemon();
    // Sunday 8 November. Clocks went back on 25 October.
    const t = await load("weeks", at(11, 8, 9));
    expect(t?.buckets).toHaveLength(12);
    expect(t?.buckets[0]).toEqual({ from: at(8, 17), to: at(8, 24) });
    expect(t?.buckets[9]).toEqual({ from: at(10, 19), to: at(10, 26) });
    expect(t?.buckets[11]).toEqual({ from: at(11, 2), to: at(11, 8, 9) });
  });

  it("cuts the earlier days at the same clock time", async () => {
    const { calls } = daemon();
    // The earlier period ends before the DST change, this one after it.
    await load("days", at(4, 10, 14, 30));
    const periods = calls.slice(30);
    const now = { from: at(3, 12), to: at(4, 10, 14, 30) };
    const before = { from: at(2, 10), to: at(3, 11, 14, 30) };
    expect(periods).toEqual([
      { ...now, groupBy: "client" },
      { ...now, groupBy: "project" },
      { ...before, groupBy: "client" },
      { ...before, groupBy: "project" },
    ]);
  });

  it("reads 12 weeks in adjacent ranges of at most 32 days", async () => {
    const { calls } = daemon();
    await load("weeks", at(11, 8, 9));
    expect(Math.max(...calls.map((c) => c.to - c.from))).toBe(32 * 86_400_000);
    for (const [first, reads] of [
      [at(8, 17), calls.slice(12, 15)],
      [at(5, 25), calls.slice(18, 21)],
    ] as const) {
      expect(reads[0]?.from).toBe(first);
      expect(reads[1]?.from).toBe(reads[0]?.to);
      expect(reads[2]?.from).toBe(reads[1]?.to);
    }
    expect(calls[14]?.to).toBe(at(11, 8, 9));
    expect(calls[20]?.to).toBe(at(8, 16, 9));
    expect(calls).toHaveLength(12 + 4 * 3);
  });
});

describe("loadTrends requests", () => {
  it("runs one request at a time and reports each bucket", async () => {
    const { state } = daemon();
    const seen: string[] = [];
    await loadTrends(
      "weeks",
      at(11, 8),
      (n, of) => seen.push(`${n}/${of}`),
      () => true,
    );
    expect(state.most).toBe(1);
    expect(seen).toHaveLength(12);
    expect([seen[0], seen[11]]).toEqual(["1/12", "12/12"]);
  });

  it("returns null and stops once it is not alive", async () => {
    const { state } = daemon();
    const t = await loadTrends(
      "days",
      at(4, 10),
      () => {},
      () => state.requests < 3,
    );
    expect(t).toBeNull();
    expect(state.requests).toBe(3);
  });

  it("returns null if it is not alive after the last request", async () => {
    const { state } = daemon();
    const t = await loadTrends(
      "days",
      at(4, 10),
      () => {},
      () => state.requests < 35,
    );
    expect(t).toBeNull();
    expect(state.requests).toBe(35);
  });

  it("rejects with the ApiError of a failed request", async () => {
    const { state } = daemon(() => [], 5);
    await expect(load("days", at(4, 10))).rejects.toEqual(
      new ApiError(500, "boom"),
    );
    expect(state.requests).toBe(6);
  });
});

describe("loadTrends review fixes", () => {
  it("reports no progress once it is not alive", async () => {
    const { state } = daemon();
    const progress = vi.fn();
    await loadTrends("days", at(4, 10), progress, () => state.requests < 1);
    expect(progress).not.toHaveBeenCalled();
  });

  it("reads each row's client a fixed number of times", async () => {
    let reads = 0;
    const rows = Array.from({ length: 200 }, (_, i) => ({
      ...row(null, { projectId: `p${i}` }),
      get clientId() {
        reads++;
        return `c${i}`;
      },
    }));
    vi.stubGlobal("fetch", async (url: string) => ({
      status: 200,
      ok: true,
      json: async () => (url === "/api/config" ? config : { rows }),
    }));
    await load("days", at(4, 10));
    // 34 reads of 200 rows.
    expect(reads).toBeLessThan(5 * 34 * 200);
  });

  it("starts each day at local midnight where DST skips midnight", async () => {
    vi.stubEnv("TZ", "America/Santiago");
    // 6 September 2026 has no 00:00.
    daemon();
    const t = await load("days", at(9, 6, 12));
    expect(t?.buckets[28]).toEqual({ from: at(9, 5), to: at(9, 6) });
    const { calls } = daemon();
    await load("days", at(10, 5, 12));
    expect(calls[32]?.from).toBe(at(8, 7));
  });
});

describe("loadTrends sums", () => {
  it("orders clients as the config, with Unassigned last", async () => {
    daemon((c) =>
      c.groupBy === "project"
        ? [row(null, { projectId: null }), row("a", { projectId: "shop" })]
        : [row(null), row("b"), row("a")],
    );
    const t = await load("days", at(4, 10));
    expect(t?.clients.map((c) => [c.id, c.name, c.color])).toEqual([
      ["a", "Acme", "Red"],
      ["b", "Bolt", ""],
      [null, "Unassigned", ""],
    ]);
    expect(t?.projects.map((p) => [p.id, p.name, p.client])).toEqual([
      [null, "Unassigned", "-"],
      ["shop", "Shop", "Acme"],
    ]);
    expect(t?.hasProjects).toBe(true);
  });

  it("adds split reads, and cost is null only if null in all parts", async () => {
    let n = 0;
    daemon((c) => {
      // The first two weekly ranges hold a client row per read.
      if (c.to - c.from <= 8 * 86_400_000) return [];
      const k = n++;
      const more = { cost: k % 3 ? 2 : null, unpricedModels: [`m${k % 2}`] };
      return c.groupBy === "client"
        ? [row("a", more), row("b", { cost: null })]
        : [row("a", { ...more, projectId: "shop" })];
    });
    const t = await load("weeks", at(11, 8, 9));
    const [a, b] = t?.clients ?? [];
    expect(a?.now).toEqual({
      input: 3,
      output: 6,
      cacheWrite: 9,
      cacheRead: 12,
      cost: 4,
      unpricedModels: ["m0", "m1"],
      activeMs: 30,
    });
    expect(b?.now?.cost).toBeNull();
    expect(a?.buckets).toEqual(Array(12).fill(null));
    expect(t?.projects[0]?.now?.input).toBe(3);
    expect(t?.now).toEqual({
      input: 6,
      output: 12,
      cacheWrite: 18,
      cacheRead: 24,
      cost: 4,
      unpricedModels: ["m0", "m1"],
    });
    expect(t?.before?.input).toBe(6);
  });

  it("puts each bucket's rows on its client", async () => {
    daemon((c) =>
      c.from === at(4, 9) && c.to === at(4, 10) ? [row("b")] : [],
    );
    const t = await load("days", at(4, 10, 8));
    expect(t?.clients).toHaveLength(1);
    expect(t?.clients[0]?.buckets[28]?.input).toBe(1);
    expect(t?.clients[0]?.buckets[29]).toBeNull();
  });

  it("is empty without usage", async () => {
    daemon();
    const t = await load("days", at(4, 10));
    expect(t).toMatchObject({ range: "days", clients: [], projects: [] });
    expect(t?.now.cost).toBe(0);
    expect(t?.before).toBeNull();
  });

  it("has no before without earlier usage", async () => {
    daemon((c) =>
      c.from >= at(3, 12)
        ? [row("a", c.groupBy === "project" ? { projectId: "shop" } : {})]
        : [],
    );
    const t = await load("days", at(4, 10));
    expect(t?.before).toBeNull();
    expect(t?.clients[0]?.before).toBeNull();
    expect(t?.projects[0]?.before).toBeNull();
  });
});

describe("bucketLabel", () => {
  const day = (month: number, date: number) =>
    new Date(2026, month - 1, date).getTime();

  it("names the last bucket and dates the others", () => {
    // Built here: beforeEach sets TZ, and the label is in local time.
    const bucket = { from: day(12, 17), to: day(12, 18) };
    expect(bucketLabel(bucket, "days", true)).toBe("Today");
    expect(bucketLabel(bucket, "weeks", true)).toBe("This week");
    expect(bucketLabel(bucket, "days", false)).toBe("Thu 17 Dec");
    expect(bucketLabel({ from: day(1, 5), to: 0 }, "weeks", false)).toBe(
      "Mon 5 Jan",
    );
  });
});

describe("signed", () => {
  it("gives a sign to each change that is not zero", () => {
    const format = (n: number) => `$${n}`;
    expect([3, -3, 0].map((n) => signed(n, format))).toEqual([
      "+$3",
      "-$3",
      "$0",
    ]);
  });
});
