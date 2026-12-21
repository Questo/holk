import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import type { Config } from "../../src/config.js";
import { createProjectMapper } from "../../src/projects.js";
import { openStore } from "../../src/store.js";
import { usageRows } from "../../src/usage.js";

const MIN = 60_000;
const dir = mkdtempSync(join(tmpdir(), "holk-usage-int-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("ticket rows can sum above the project row", () => {
  const config: Config = {
    port: 1,
    logLevel: "info",
    activeGapMinutes: 5,
    mascot: true,
    prices: {},
    clients: [{ id: "c1", name: "C1", ticketRegex: "[A-Z]+-\\d+" }],
    projects: [
      { id: "p1", clientId: "c1", name: "P1", paths: [{ path: "/work/a" }] },
    ],
  };
  const store = openStore(join(dir, "s.db"));
  const mapper = createProjectMapper(config, (p) => store.getRoot(p));
  const add = (s: string, time: number, branch: string) =>
    store.append({
      kind: "session.message",
      time,
      itemId: s,
      path: "/work/a",
      repo: null,
      branch,
      dedupKey: `${s}-${time}`,
      payload: { model: "m", input: 1, output: 1, cacheWrite: 0, cacheRead: 0 },
    });
  // s1 alternates tickets AB-1 / AB-2; s2 runs in parallel on AB-3.
  add("s1", 0, "AB-1");
  add("s1", 2 * MIN, "AB-1");
  add("s1", 3 * MIN, "AB-2");
  add("s1", 5 * MIN, "AB-2");
  add("s2", 0, "AB-3");
  add("s2", 4 * MIN, "AB-3");
  const run = (groupBy: "project" | "ticket") =>
    usageRows({ store, config, mapper, from: 0, to: 60 * MIN, groupBy }).rows;
  const proj = run("project")[0]?.activeMs ?? 0;
  const tickets = run("ticket");
  expect(tickets.map((r) => r.ticket)).toEqual(["AB-1", "AB-2", "AB-3"]);
  const sum = tickets.reduce((a, r) => a + r.activeMs, 0);
  expect(proj).toBe(5 * MIN);
  expect(sum).toBeGreaterThan(proj);
});
