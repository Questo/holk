import type { Config } from "./config.js";

// Keyed by source string. A null value means the source is invalid.
const cache = new Map<string, RegExp | null>();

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

export function ticketFor(
  config: Config,
  projectId: string | null,
  branch: string | null,
): string | null {
  if (!branch || projectId === null) return null;
  const project = config.projects.find((p) => p.id === projectId);
  if (!project) return null;
  const client = config.clients.find((c) => c.id === project.clientId);
  const source = project.ticketRegex || client?.ticketRegex;
  if (source === undefined) return null;
  const re = compile(source);
  if (!re) return null;
  for (const m of branch.matchAll(re)) if (m[0]) return m[0];
  return null;
}
