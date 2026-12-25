import type { HolkEvent } from "@holk/shared";
import type { Config } from "./config.js";
import type { Logger } from "./log.js";
import type { SessionFact, Store } from "./store.js";
import { ticketFor } from "./ticket.js";
import {
  groupTotals,
  isIgnored,
  type Mapper,
  memoMapper,
  rollup,
  type Totals,
} from "./usage.js";

type Seen = {
  id: string;
  firstTime: number;
  lastTime: number;
  path: string | null;
  branch: string | null;
};
type State = "running" | "idle" | "waiting" | "ended" | "unknown";
const STATES: Record<string, State> = {
  "session.started": "idle",
  "session.idle": "idle",
  "session.prompt": "running",
  "session.waiting": "waiting",
  "session.stopped": "ended",
};
// A crashed session sends no hook, so silence ends it.
const STALE_MS = 4 * 60 * 60 * 1000;
function stateOf(fact: SessionFact | undefined, now: number): State {
  if (fact && now - fact.lastTime > STALE_MS) return "ended";
  return STATES[fact?.lastHook?.kind ?? ""] ?? "unknown";
}

export type SessionRow = Seen &
  Totals & {
    state: State;
    clientId: string | null;
    projectId: string | null;
    ticket: string | null;
  };

export function sessionRows(o: {
  store: Store;
  config: Config;
  mapper: Mapper;
  from: number;
  to: number;
  now: number;
  log?: Logger;
}): { sessions: SessionRow[] } {
  const { store, config, from, to, now, log } = o;
  const mapper = memoMapper(o.mapper);
  const { messages, groups } = rollup(store, config, from, to, (e) =>
    isIgnored(mapper, e.path) ? null : e.itemId,
  );
  // Both lists are in time order. On equal times a hook event counts as the later one.
  const events: HolkEvent[] = [
    ...messages,
    ...store.hooks(from, to).filter((e) => !isIgnored(mapper, e.path)),
  ];
  const seen = new Map<string, Seen>();
  // The ticket regex belongs to the project the branch was seen in, as in /api/usage.
  const branchPaths = new Map<string, string | null>();
  for (const e of events) {
    let s = seen.get(e.itemId);
    if (!s) {
      s = {
        id: e.itemId,
        firstTime: e.time,
        lastTime: e.time,
        path: e.path,
        branch: null,
      };
      seen.set(e.itemId, s);
    }
    s.firstTime = Math.min(s.firstTime, e.time);
    if (e.time >= s.lastTime) {
      s.lastTime = e.time;
      s.path = e.path;
    }
    // Only messages have a branch, so this is the latest one in the range.
    if (e.branch) {
      s.branch = e.branch;
      branchPaths.set(e.itemId, e.path);
    }
  }
  const facts = store.sessionFacts([...seen.keys()]);
  const sessions = [...seen.values()]
    .sort((a, b) => b.lastTime - a.lastTime || (a.id < b.id ? -1 : 1))
    .map((s) => {
      const hit = s.path === null ? null : mapper(s.path);
      const projectId = hit?.projectId ?? null;
      const g = groups.get(s.id);
      const branchPath = branchPaths.get(s.id);
      const branchProjectId = branchPath
        ? (mapper(branchPath)?.projectId ?? null)
        : null;
      return {
        ...s,
        state: stateOf(facts.get(s.id), now),
        ...groupTotals(config, g?.msgs ?? [], g?.ivs ?? []),
        clientId: hit?.clientId ?? null,
        projectId,
        ticket: ticketFor(config, branchProjectId, s.branch, log),
      };
    });
  return { sessions };
}
