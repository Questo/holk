import type { HolkEvent } from "@holk/shared";
import { describe, expect, it } from "vitest";
import {
  activeIntervals,
  clipIntervals,
  type MessageEvent,
  unionMs,
} from "./intervals.js";

const MIN = 60_000;

function msg(itemId: string, time: number, repo = "r"): MessageEvent {
  return {
    kind: "session.message",
    time,
    itemId,
    path: null,
    repo,
    branch: null,
    dedupKey: null,
    payload: { model: "m", input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
  };
}

const byRepo = (e: MessageEvent) => e.repo;

describe("activeIntervals", () => {
  it("counts a gap of exactly gapMs", () => {
    const a = msg("s", 0);
    const r = activeIntervals([a, msg("s", 5 * MIN)], 5 * MIN, byRepo);
    expect(r).toEqual([
      { start: 0, end: 5 * MIN, sessionId: "s", first: a, key: "r" },
    ]);
  });

  it("gives no interval for a gap over gapMs", () => {
    expect(
      activeIntervals([msg("s", 0), msg("s", 5 * MIN + 1)], 5 * MIN, byRepo),
    ).toEqual([]);
  });

  it("sorts by time and gives none for a single event", () => {
    const r = activeIntervals([msg("s", 2000), msg("s", 1000)], 5000, byRepo);
    expect(r.map((i) => [i.start, i.end])).toEqual([[1000, 2000]]);
    expect(activeIntervals([msg("s", 1)], 5000, byRepo)).toEqual([]);
  });

  it("works per session", () => {
    const r = activeIntervals(
      [msg("a", 0), msg("b", 10), msg("a", 20)],
      100,
      byRepo,
    );
    expect(r.map((i) => i.sessionId)).toEqual(["a"]);
  });

  it("counts the overlap of two sessions once", () => {
    const r = activeIntervals(
      [msg("a", 0), msg("a", 60), msg("b", 30), msg("b", 90)],
      100,
      byRepo,
    );
    expect(r).toHaveLength(2);
    expect(unionMs(r)).toBe(90);
  });

  it("tags each interval with classify of its first event", () => {
    const r = activeIntervals(
      [msg("s", 0, "one"), msg("s", 10, "two"), msg("s", 20, "two")],
      100,
      byRepo,
    );
    expect(r.map((i) => i.key)).toEqual(["one", "two"]);
  });

  it("ignores events that are not session.message", () => {
    const hook = { ...msg("s", 10), kind: "session.prompt", payload: {} };
    expect(
      activeIntervals(
        [msg("s", 0), hook as unknown as HolkEvent as MessageEvent],
        100,
        byRepo,
      ),
    ).toEqual([]);
  });
});

function iv(start: number, end: number) {
  return { start, end, sessionId: "s", first: msg("s", start), key: "r" };
}

describe("clipIntervals", () => {
  it("drops intervals outside [from, to)", () => {
    expect(clipIntervals([iv(0, 10), iv(50, 60)], 10, 50)).toEqual([]);
  });

  it("keeps the part after from", () => {
    expect(
      clipIntervals([iv(0, 20)], 10, 100).map((i) => [i.start, i.end]),
    ).toEqual([[10, 20]]);
  });

  it("keeps the part before to", () => {
    expect(
      clipIntervals([iv(40, 70)], 0, 50).map((i) => [i.start, i.end]),
    ).toEqual([[40, 50]]);
  });
});

describe("unionMs", () => {
  it("counts three parallel hours once", () => {
    const h = 60 * MIN;
    expect(unionMs([iv(0, h), iv(0, h), iv(0, h)])).toBe(h);
  });

  it("counts overlap once and adds touching intervals", () => {
    expect(unionMs([iv(0, 10), iv(5, 15), iv(15, 20)])).toBe(20);
  });
});
