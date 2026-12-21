import type { HolkEvent } from "@holk/shared";

export type MessageEvent = Extract<HolkEvent, { kind: "session.message" }>;

export interface Interval<K = string> {
  start: number;
  end: number;
  sessionId: string;
  first: MessageEvent;
  key: K;
}

export function activeIntervals<K = string>(
  events: MessageEvent[],
  gapMs: number,
  classify: (event: MessageEvent) => K,
): Interval<K>[] {
  const bySession = new Map<string, MessageEvent[]>();
  for (const e of events) {
    if (e.kind !== "session.message") continue; // hook events never make intervals
    const list = bySession.get(e.itemId) ?? [];
    list.push(e);
    bySession.set(e.itemId, list);
  }
  const out: Interval<K>[] = [];
  for (const [sessionId, list] of bySession) {
    list.sort((a, b) => a.time - b.time);
    for (let i = 1; i < list.length; i++) {
      const first = list[i - 1] as MessageEvent;
      const end = (list[i] as MessageEvent).time;
      if (end - first.time <= gapMs) {
        out.push({
          start: first.time,
          end,
          sessionId,
          first,
          key: classify(first),
        });
      }
    }
  }
  return out;
}

export function clipIntervals<K>(
  intervals: Interval<K>[],
  from: number,
  to: number,
): Interval<K>[] {
  const out: Interval<K>[] = [];
  for (const i of intervals) {
    const start = Math.max(i.start, from);
    const end = Math.min(i.end, to);
    if (start < end) out.push({ ...i, start, end });
  }
  return out;
}

export function unionMs(intervals: { start: number; end: number }[]): number {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  let total = 0;
  let curEnd = Number.NEGATIVE_INFINITY;
  for (const { start, end } of sorted) {
    if (end <= curEnd) continue;
    total += end - Math.max(start, curEnd);
    curEnd = end;
  }
  return total;
}
