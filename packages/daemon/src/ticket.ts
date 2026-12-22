import { createContext, Script } from "node:vm";
import type { Config } from "./config.js";
import type { Logger } from "./log.js";

// Keyed by source string. A null value means the source is invalid or timed out.
const cache = new Map<string, RegExp | null>();

// Branch names come from session logs, so one limit covers all regexes.
const results = new Map<string, string | null>();
const MAX_RESULTS = 10_000;

function compile(source: string): RegExp | null {
  if (!cache.has(source)) {
    try {
      cache.set(source, new RegExp(source, "g"));
    } catch {
      cache.set(source, null);
    }
  }
  return cache.get(source) ?? null;
}

// A fixed script: the regex and the branch go in as values, never as source text.
const script = new Script(`(() => {
  for (const m of branch.matchAll(re)) if (m[0]) return m[0];
  return null;
})()`);
const context = createContext({});
const LIMIT_MS = 100;

export function ticketFor(
  config: Config,
  projectId: string | null,
  branch: string | null,
  log?: Logger,
): string | null {
  if (!branch || projectId === null) return null;
  const project = config.projects.find((p) => p.id === projectId);
  if (!project) return null;
  const client = config.clients.find((c) => c.id === project.clientId);
  const source = project.ticketRegex || client?.ticketRegex;
  if (source === undefined) return null;
  const re = compile(source);
  if (!re) return null;
  // The length keeps two source and branch pairs from giving the same key.
  const key = `${source.length}:${source}${branch}`;
  const known = results.get(key);
  if (known !== undefined) return known;
  Object.assign(context, { re, branch });
  try {
    const ticket: string | null = script.runInContext(context, {
      timeout: LIMIT_MS,
    });
    // shortcut: drops all results when full, use LRU if more branches stay active.
    if (results.size >= MAX_RESULTS) results.clear();
    results.set(key, ticket);
    return ticket;
  } catch (err) {
    if ((err as { code?: unknown }).code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") {
      throw err;
    }
    // compile() returns null first, so cached results of this source are not read.
    cache.set(source, null);
    const owner = project.ticketRegex
      ? `project ${JSON.stringify(project.name)}`
      : `client ${JSON.stringify(client?.name)}`;
    log?.warn(
      `ticketRegex of ${owner} took over ${LIMIT_MS} ms and is off until restart`,
    );
    return null;
  }
}
