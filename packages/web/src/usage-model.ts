import type { Config, Session, UsageRow } from "./api.js";
import type { UsageNode, UsageTree } from "./dashboard-model.js";

export const groupBy = <T>(rows: T[], key: (r: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const group = groups.get(k);
    if (group) group.push(r);
    else groups.set(k, [r]);
  }
  return groups;
};

const sum = (rows: Omit<UsageRow, "clientId" | "activeMs">[]) => ({
  tokens: rows.reduce(
    (n, r) => n + r.input + r.output + r.cacheWrite + r.cacheRead,
    0,
  ),
  cost:
    rows.length && rows.every((r) => r.cost === null)
      ? null
      : rows.reduce((n, r) => n + (r.cost ?? 0), 0),
  unpricedModels: [...new Set(rows.flatMap((r) => r.unpricedModels))].sort(),
});

const node = (
  { clientId, projectId, ticket, ...totals }: UsageRow,
  key: string,
  label: string,
  color: string,
  children: UsageNode[],
): UsageNode => ({ ...totals, key, label, color, children });

/** Clients, projects and tickets from the three `groupBy` replies. */
export function buildUsage(
  config: Config,
  byClient: UsageRow[],
  byProject: UsageRow[],
  byTicket: UsageRow[],
  sessions: Session[],
): UsageTree {
  const projectKey = (r: UsageRow) => JSON.stringify([r.clientId, r.projectId]);
  const projects = groupBy(byProject, (r) => String(r.clientId));
  const tickets = groupBy(byTicket, projectKey);

  const clients = byClient.map((c) => {
    const client = config.clients.find((x) => x.id === c.clientId);
    const children = (projects.get(String(c.clientId)) ?? []).map((p) => {
      const project = config.projects.find((x) => x.id === p.projectId);
      const color = project?.color || client?.color || "";
      return node(
        p,
        p.projectId ?? "",
        project?.name ?? p.projectId ?? "Unassigned",
        color,
        (tickets.get(projectKey(p)) ?? []).map((t) =>
          node(t, t.ticket ?? "", t.ticket ?? "No ticket", color, []),
        ),
      );
    });
    return node(
      c,
      c.clientId ?? "",
      client?.name ?? c.clientId ?? "Unassigned",
      client?.color ?? "",
      children,
    );
  });
  clients.sort((a, b) => Number(!a.key) - Number(!b.key));

  const unassigned = sessions.filter(
    (s): s is Session & { path: string } => !s.projectId && s.path !== null,
  );
  const directories = [...groupBy(unassigned, (s) => s.path)]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, rows]) => ({ path, ...sum(rows) }));
  return { ...sum(byClient), clients, directories };
}
