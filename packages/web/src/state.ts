// The pure part of the entry: routes and loose folders.

import type { Session } from "./api.js";
import type { LooseFolder } from "./screen.js";

export type Route = {
  screen: "list" | "add" | "project" | "client" | "edit";
  arg: string;
};

const LIST: Route = { screen: "list", arg: "" };

/** An unknown route or a broken `%` sequence is the list. */
export function parseRoute(hash: string): Route {
  if (hash === "#add") return { screen: "add", arg: "" };
  const at = hash.indexOf("=");
  const screen = hash.slice(1, at);
  if (
    at < 0 ||
    (screen !== "project" && screen !== "client" && screen !== "edit")
  )
    return LIST;
  try {
    const arg = decodeURIComponent(hash.slice(at + 1));
    return arg ? { screen, arg } : LIST;
  } catch {
    return LIST;
  }
}

/** The row a form was opened from, or "". */
export function routeRow({ screen, arg }: Route): string {
  if (screen === "client") return `client:${arg.split(":")[0]}`;
  if (screen === "edit") return `project:${arg}`;
  return screen === "project" ? `folder:${arg}` : "";
}

export const sessionsFrom = (now: number): number => now - 30 * 86_400_000;

export function looseFolders(sessions: Session[]): LooseFolder[] {
  const byPath = new Map<string, LooseFolder>();
  for (const { path, branch, lastTime, projectId } of sessions) {
    if (!path || projectId !== null) continue;
    const seen = byPath.get(path);
    if (!seen || lastTime > seen.lastTime)
      byPath.set(path, { path, branch, lastTime });
  }
  return [...byPath.values()].sort((a, b) => b.lastTime - a.lastTime);
}
