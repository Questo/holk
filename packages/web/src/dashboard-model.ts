// The dashboard's data shapes and the helpers its panels share (issue 172).

import type { Config, Session, Totals } from "./api.js";
import { baseName, type Html, html } from "./html.js";

export type { Totals, UsageRow } from "./api.js";

export type Days = 1 | 7 | 30;

export type UsageNode = Totals & {
  key: string;
  label: string;
  color: string;
  children: UsageNode[];
};

export type Directory = {
  path: string;
  tokens: number;
  cost: number | null;
  unpricedModels: string[];
};

export type UsageTree = {
  tokens: number;
  cost: number | null;
  unpricedModels: string[];
  clients: UsageNode[];
  directories: Directory[];
};

export type Dash = {
  now: number;
  online: boolean;
  /** Null while loading. */
  config: Config | null;
  /** The last 24 hours. */
  sessions: Session[] | null;
  sessionsError: string;
  usage: UsageTree | null;
  usageError: string;
  days: Days;
  /** A session id. */
  picked: string | null;
  /** What was just assigned. */
  done: { directory: string; project: string; pulls: boolean } | null;
  copy: "" | "copied" | "failed";
};

/** Longest wait first: a waiting session's last event is the one that asked. */
export const waiting = (sessions: Session[]): Session[] =>
  sessions
    .filter((s) => s.state === "waiting")
    .sort((a, b) => a.lastTime - b.lastTime);

export function bubbleRow({ sessions, picked }: Dash): Session | null {
  const all = sessions ?? [];
  return all.find((s) => s.id === picked) ?? waiting(all)[0] ?? null;
}

export const title = (session: Session, config: Config | null): string =>
  config?.projects.find((p) => p.id === session.projectId)?.name ??
  (session.path ? baseName(session.path) : "Unknown directory");

/** A session's color: the project's own, else its client's. */
export function paint(
  row: Pick<Session, "projectId" | "clientId">,
  config: Config | null,
): string {
  const project = config?.projects.find((p) => p.id === row.projectId);
  const clientId = project?.clientId ?? row.clientId;
  // "" means "same as client".
  return (
    project?.color ||
    config?.clients.find((c) => c.id === clientId)?.color ||
    ""
  );
}

export const parseDays = (text: string | null): Days =>
  text === "7" ? 7 : text === "30" ? 30 : 1;

export function rangeStart(days: Days, now: number): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - (days - 1));
  return date.getTime();
}

export function assignList(
  config: Config,
  path: string,
  disabled = false,
): Html {
  if (!config.projects.length)
    return html`<a class="link" href="clients.html#add">Add your first project</a>`;
  const groups = config.clients.map((c) => {
    const projects = config.projects.filter((p) => p.clientId === c.id);
    return (
      projects.length > 0 &&
      html`<optgroup label="${c.name}">${projects.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</optgroup>`
    );
  });
  return html`<select name="assign:${path}"${disabled && html` disabled`} aria-label="Assign ${path} to a project"><option value="">Assign to project</option>${groups}</select>`;
}
