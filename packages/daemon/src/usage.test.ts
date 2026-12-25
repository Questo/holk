import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Config } from "./config.js";
import { createProjectMapper } from "./projects.js";
import { openStore } from "./store.js";
import { usageRows } from "./usage.js";

const MIN = 60_000;
const dir = mkdtempSync(join(tmpdir(), "holk-usage-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;

const config = (over: Partial<Config> = {}): Config => ({
  port: 1,
  logLevel: "info",
  activeGapMinutes: 5,
  mascot: true,
  prices: { m: { input: 1_000_000, output: 0, cacheWrite: 0, cacheRead: 0 } },
  clients: [{ id: "c1", name: "C1", ticketRegex: "[A-Z]+-\\d+" }],
  projects: [
    {
      id: "p1",
      clientId: "c1",
      name: "P1",
      paths: [{ path: "/work/a" }],
    },
    { id: "p2", clientId: "c1", name: "P2", paths: [{ path: "/work/b" }] },
  ],
  ignoredPaths: [],
  ...over,
});

function setup(cfg = config()) {
  const store = openStore(join(dir, `s${n++}.db`));
  const mapper = createProjectMapper(cfg, (p) => store.getRoot(p));
  const add = (
    session: string,
    time: number,
    path: string | null,
    branch: string | null,
    input = 1,
    model = "m",
  ) =>
    store.append({
      kind: "session.message",
      time,
      itemId: session,
      path,
      repo: null,
      branch,
      dedupKey: `${session}-${time}`,
      payload: { model, input, output: 2, cacheWrite: 3, cacheRead: 4 },
    });
  const run = (
    groupBy: "client" | "project" | "ticket",
    from = 0,
    to = 100 * MIN,
    c = cfg,
  ) => usageRows({ store, config: c, mapper, from, to, groupBy }).rows;
  return { store, mapper, add, run };
}

describe("usageRows", () => {
  it("leaves out tokens, cost and active time under an ignored path", () => {
    const { add, run } = setup(config({ ignoredPaths: ["/ign/"] }));
    add("a", 1, "/work/a", null);
    add("b", MIN, "/ign", null, 10);
    add("b", 2 * MIN, "/ign/sub", null, 10);
    add("b", 3 * MIN, "/ign/sub", null, 10);
    expect(run("project")).toEqual([
      expect.objectContaining({
        projectId: "p1",
        input: 1,
        cost: 1,
        activeMs: 0,
      }),
    ]);
  });

  it("lets the longest of the project and ignored paths win", () => {
    const { add, run } = setup(
      config({ ignoredPaths: ["/work", "/work/a/private"] }),
    );
    add("a", 1, "/work/a/src", null);
    add("b", 2, "/work/a/private/x", null, 10);
    add("c", 3, "/work/other", null, 10);
    expect(run("project")).toEqual([
      expect.objectContaining({ projectId: "p1", input: 1 }),
    ]);
  });

  it("applies an ignored path to the saved root of an event", () => {
    const { add, run, store } = setup(config({ ignoredPaths: ["/ign"] }));
    store.setRoot("/tmp/wt", "/ign");
    add("a", 1, "/tmp/wt", null);
    expect(run("project")).toEqual([]);
  });

  it("gives no effect to an ignored path that is not absolute", () => {
    const { add, run } = setup(config({ ignoredPaths: ["rel", "", "~/x"] }));
    add("a", 1, "rel/x", null);
    add("b", 2, "~/x", null);
    expect(run("project")).toEqual([
      expect.objectContaining({ projectId: null, input: 2 }),
    ]);
  });

  it("gives the time between two events to the first one", () => {
    const { add, run } = setup(config({ ignoredPaths: ["/ign"] }));
    add("s", 0, "/work/a", null);
    add("s", MIN, "/ign", null);
    add("s", 3 * MIN, "/work/a", null);
    expect(run("project")).toEqual([
      expect.objectContaining({ projectId: "p1", input: 2, activeMs: MIN }),
    ]);
  });

  it("sums tokens and cost per client, with only clientId", () => {
    const { add, run } = setup();
    add("s", 1, "/work/a", null);
    add("s", 2, "/work/b", null, 2);
    add("s", 200 * MIN, "/work/a", null); // outside [from, to)
    expect(run("client")).toEqual([
      {
        clientId: "c1",
        input: 3,
        output: 4,
        cacheWrite: 6,
        cacheRead: 8,
        cost: 3,
        unpricedModels: [],
        activeMs: 1,
      },
    ]);
  });

  it("project rows carry clientId and projectId; unmapped path is null, last", () => {
    const { add, run } = setup();
    add("s", 1, "/nowhere", null);
    add("t", 1, "/work/b", null);
    add("u", 1, "/work/a", null);
    add("v", 1, null, null);
    const rows = run("project");
    expect(rows.map((r) => [r.clientId, r.projectId])).toEqual([
      ["c1", "p1"],
      ["c1", "p2"],
      [null, null],
    ]);
    expect(rows[2]).toMatchObject({ input: 2 });
    expect(rows[0]).not.toHaveProperty("ticket");
  });

  it("ticket rows follow each message's branch; null ticket last", () => {
    const { add, run } = setup();
    add("s", 1 * MIN, "/work/a", "feat/AB-1");
    add("s", 2 * MIN, "/work/a", "feat/AB-2");
    add("s", 3 * MIN, "/work/a", "main");
    add("s", 4 * MIN, "/work/a", "main");
    const rows = run("ticket");
    expect(rows.map((r) => r.ticket)).toEqual(["AB-1", "AB-2", null]);
    expect(rows.map((r) => r.activeMs)).toEqual([MIN, MIN, MIN]);
    expect(rows[0]).toMatchObject({ clientId: "c1", projectId: "p1" });
  });

  it("keeps a message's tokens and time in one row on a timeout", () => {
    const cfg = config({
      clients: [{ id: "c1", name: "C1", ticketRegex: "([A-Z]+-?)+\\d+$" }],
    });
    const { add, run } = setup(cfg);
    add("s", 1 * MIN, "/work/a", "AB-1");
    add("s", 2 * MIN, "/work/a", `${"A".repeat(27)}!`);
    add("s", 3 * MIN, "/work/a", "main");
    expect(run("ticket")).toMatchObject([
      { ticket: "AB-1", input: 1, activeMs: MIN },
      { ticket: null, input: 2, activeMs: MIN },
    ]);
  });

  it("counts an interval that starts before from, cut at from", () => {
    const { add, run } = setup();
    add("s", 8 * MIN, "/work/a", null);
    add("s", 12 * MIN, "/work/a", null);
    expect(run("project", 10 * MIN, 100 * MIN)[0]?.activeMs).toBe(2 * MIN);
  });

  it("counts an interval that runs past to, cut at to", () => {
    const { add, run } = setup();
    add("s", 8 * MIN, "/work/a", null);
    add("s", 12 * MIN, "/work/a", null);
    expect(run("project", 0, 10 * MIN)[0]?.activeMs).toBe(2 * MIN);
  });

  it("counts overlapping intervals of parallel sessions once", () => {
    const { add, run } = setup();
    for (const s of ["a", "b"]) {
      add(s, 0, "/work/a", null);
      add(s, 4 * MIN, "/work/a", null);
    }
    expect(run("project")[0]?.activeMs).toBe(4 * MIN);
  });

  it("uses activeGapMinutes", () => {
    const cfg = config({ activeGapMinutes: 1 });
    const { add, run } = setup(cfg);
    add("s", 0, "/work/a", null);
    add("s", 4 * MIN, "/work/a", null);
    expect(run("project", 0, 100 * MIN, cfg)[0]?.activeMs).toBe(0);
  });

  it("reports unpriced models and null cost", () => {
    const { add, run } = setup();
    add("s", 1, "/work/a", null, 1, "zzz");
    expect(run("client")[0]).toMatchObject({
      cost: null,
      unpricedModels: ["zzz"],
    });
  });

  it("uses saved roots and applies a new rule to old events", () => {
    const { store, add, mapper: _m } = setup();
    add("s", 1, "/tmp/wt", null);
    store.setRoot("/tmp/wt", "/work/b");
    const mk = (c: Config) => createProjectMapper(c, (p) => store.getRoot(p));
    const rows = (c: Config) =>
      usageRows({
        store,
        config: c,
        mapper: mk(c),
        from: 0,
        to: MIN,
        groupBy: "project",
      }).rows;
    expect(rows(config())[0]).toMatchObject({ projectId: "p2" });
    const c2 = config();
    c2.projects[0]?.paths?.push({ path: "/tmp/wt" });
    expect(rows(c2)[0]).toMatchObject({ projectId: "p1" });
  });

  it("calls the mapper once per distinct path", () => {
    const { add, mapper, store } = setup();
    add("s", 1, "/work/a", "AB-1");
    add("s", 2, "/work/a", "AB-1");
    add("s", 3, "/work/b", null);
    let calls = 0;
    usageRows({
      store,
      config: config(),
      mapper: (p) => {
        calls++;
        return mapper(p);
      },
      from: 0,
      to: MIN,
      groupBy: "ticket",
    });
    expect(calls).toBe(2);
  });
});
