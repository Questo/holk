import type { Config, Session, UsageRow } from "./api.js";
import type { UsageTree } from "./dashboard-model.js";

/** Clients, projects and tickets from the three `groupBy` replies. A stub until it is built. */
export function buildUsage(
  _config: Config,
  _byClient: UsageRow[],
  _byProject: UsageRow[],
  _byTicket: UsageRow[],
  _sessions: Session[],
): UsageTree {
  return {
    tokens: 0,
    cost: 0,
    unpricedModels: [],
    clients: [],
    directories: [],
  };
}
