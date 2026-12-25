// The API types that web reads (ADR 0008). The daemon owns the contract (SPEC 5).

import type { Kind } from "@holk/shared";

export type TokenState = "missing" | "unchecked" | "ok" | "refused";

export type Connection = {
  id: string;
  provider: "azure-devops";
  organization: string;
  /** In replies only. */
  tokenState?: TokenState;
  /** In a save only. The daemon never returns it. */
  token?: string;
};

export type Client = {
  id: string;
  name: string;
  color?: string;
  ticketRegex?: string;
  connections?: Connection[];
};

export type ProjectPath = {
  path: string;
  connectionId?: string;
  repo?: string;
};

export type Project = {
  id: string;
  clientId: string;
  name: string;
  color?: string;
  ticketRegex?: string;
  pollSeconds?: number;
  paths?: ProjectPath[];
};

export type Config = {
  mascot: boolean;
  clients: Client[];
  projects: Project[];
  ignoredPaths?: string[];
};

export type Session = {
  id: string;
  state: "running" | "idle" | "waiting" | "ended" | "unknown";
  path: string | null;
  branch: string | null;
  clientId: string | null;
  projectId: string | null;
  ticket: string | null;
  firstTime: number;
  lastTime: number;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  cost: number | null;
  unpricedModels: string[];
  activeMs: number;
};

export type Remote = {
  host: string;
  /** Set with `repo`, for Azure DevOps only. */
  organization?: string;
  repo?: string;
};

export type Folder = {
  path: string;
  exists: boolean;
  remote: Remote | null;
};

export type SaveBody = {
  mascot?: boolean;
  client?: Client;
  project?: Project;
};

export type Totals = {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  cost: number | null;
  unpricedModels: string[];
  activeMs: number;
};

export type GroupBy = "client" | "project" | "ticket";

/** Keys below the group level are absent. A null key is "Unassigned" or "no ticket". */
export type UsageRow = Totals & {
  clientId: string | null;
  projectId?: string | null;
  ticket?: string | null;
};

export type AssignReply = {
  path: string;
  projectId: string;
  connectionId: string | null;
  repo: string | null;
  remote: Remote | null;
};

export type NewsItem = {
  id: string;
  kind: Kind;
  time: number;
  title: string;
  author: string;
  url: string;
  repo: string;
  clientId: string;
  projectId: string;
  read: boolean;
  /** For a vote only. */
  vote?: "approved" | "rejected";
};

export type News = {
  items: NewsItem[];
  failedRepos: string[];
};

export class ApiError extends Error {
  /** 0 when the daemon did not answer. */
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function send(url: string, init?: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    throw new ApiError(0, err instanceof Error ? err.message : String(err));
  }
  if (res.status === 204) return undefined;
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const error = (body as { error?: unknown } | null | undefined)?.error;
    throw new ApiError(
      res.status,
      typeof error === "string" ? error : res.statusText,
    );
  }
  if (body === undefined) throw new ApiError(res.status, "Invalid reply");
  return body;
}

const post = (url: string, body: unknown) =>
  send(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export const getConfig = () => send("/api/config") as Promise<Config>;

export async function getSessions(from: number): Promise<Session[]> {
  const body = await send(`/api/sessions?from=${from}`);
  return (body as { sessions: Session[] }).sessions;
}

export async function getUsage(
  from: number,
  groupBy: GroupBy,
  to?: number,
): Promise<UsageRow[]> {
  const end = to === undefined ? "" : `&to=${to}`;
  const body = await send(`/api/usage?from=${from}&groupBy=${groupBy}${end}`);
  return (body as { rows: UsageRow[] }).rows;
}

export const getNews = () => send("/api/news") as Promise<News>;

export async function markRead(id: string): Promise<void> {
  await post("/api/read", { id });
}

export const assignPath = (path: string, projectId: string) =>
  post("/api/assign", { path, projectId }) as Promise<AssignReply>;

export const readFolder = (path: string) =>
  post("/api/folder", { path }) as Promise<Folder>;

export async function setIgnored(
  path: string,
  ignored: boolean,
): Promise<void> {
  await post("/api/ignore", { path, ignored });
}

export async function deleteProject(projectId: string): Promise<void> {
  await post("/api/delete", { projectId });
}

export async function deleteClient(clientId: string): Promise<void> {
  await post("/api/delete", { clientId });
}

export async function saveConfig(body: SaveBody): Promise<void> {
  await post("/api/config", body);
}
