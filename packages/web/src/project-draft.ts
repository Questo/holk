import type { Client, Config, Folder, Project, SaveBody } from "./api.js";
import { cleanClient } from "./client-fields.js";
import { baseName, COLORS } from "./html.js";
import type { FieldError } from "./screen.js";

export type ProjectDraft = {
  id: string;
  name: string;
  /** "", "new" or a client id. */
  clientId: string;
  /** The new client, when `clientId` is "new". */
  client: Client;
  color: string;
  ticketRegex: string;
  pollMinutes: string;
  paths: { path: string; connectionId: string; repo: string }[];
};

function newClient(organization: string, config: Config): Client {
  const used = new Set(config.clients.map((c) => c.color?.toUpperCase()));
  const words = organization.replaceAll("-", " ");
  return {
    id: crypto.randomUUID(),
    name: words.charAt(0).toUpperCase() + words.slice(1),
    color:
      Object.values(COLORS).find((c) => !used.has(c)) ??
      (COLORS.Slate as string),
    ticketRegex: "[A-Z]+-\\d+",
    connections: [
      { id: crypto.randomUUID(), provider: "azure-devops", organization },
    ],
  };
}

export function draftFromFolder(
  folder: Folder,
  config: Config,
): { draft: ProjectDraft; words: string } {
  const { path, remote } = folder;
  const name = baseName(path);
  const organization = remote?.organization ?? "";
  const same = organization.toLowerCase();
  const client = newClient(organization, config);
  let clientId = "";
  let connectionId = "";
  let words = remote
    ? `This one is on ${remote.host}. I can only read pull requests from Azure DevOps, but I can count your AI use. Which client is it for?`
    : "This folder has no git remote, so there are no pull requests to read. I can still count your AI use. Which client is it for?";

  if (organization) {
    clientId = "new";
    connectionId = client.connections?.[0]?.id ?? "";
    words = `I haven't seen the ${organization} organization before, so I set up a new client. It needs a token before I can read pull requests.`;
    for (const owner of config.clients) {
      const known = owner.connections?.find(
        (k) => k.organization.toLowerCase() === same,
      );
      if (!known) continue;
      clientId = owner.id;
      connectionId = known.id;
      words = `This is ${name} from the ${organization} organization. That's ${owner.name}, so I filled in the rest.`;
      break;
    }
  }

  const draft: ProjectDraft = {
    id: crypto.randomUUID(),
    name,
    clientId,
    client,
    color: "",
    ticketRegex: "",
    pollMinutes: "2",
    paths: [{ path, connectionId, repo: remote?.repo ?? "" }],
  };
  return { draft, words };
}

export function draftFromProject(
  project: Project,
  config: Config,
): ProjectDraft {
  const { id, name, clientId, color, ticketRegex, pollSeconds } = project;
  const client = config.clients.find((c) => c.id === clientId);
  const has = new Set(client?.connections?.map((c) => c.id));
  return {
    id,
    name,
    clientId,
    client: newClient("", config),
    color: color ?? "",
    ticketRegex: ticketRegex ?? "",
    pollMinutes: String((pollSeconds ?? 120) / 60),
    paths: (project.paths ?? []).map(({ path, connectionId = "", repo }) => ({
      path,
      connectionId: has.has(connectionId) ? connectionId : "",
      repo: repo ?? "",
    })),
  };
}

// shortcut: `~` and letter case are not resolved here; the daemon answers 409.
export const samePath = (path: string) =>
  path.trim().replace(/(?<=.)[/\\]+$/, "");

const isRepo = (repo: string) => {
  const parts = repo.trim().split("/");
  return (
    parts.length === 2 &&
    parts.every((s) => !["", ".", ".."].includes(s.trim()))
  );
};

function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

export function checkProject(
  draft: ProjectDraft,
  config: Config,
): FieldError[] {
  const errors: FieldError[] = [];
  const add = (field: string, message: string) =>
    errors.push({ field, message });

  if (!draft.name.trim()) add("name", "Enter a name.");
  if (
    draft.clientId !== "new" &&
    !config.clients.some((c) => c.id === draft.clientId)
  )
    add("clientId", "Choose a client.");

  const taken = new Map<string, string>();
  let saved = false;
  for (const p of config.projects) {
    if (p.id === draft.id) saved = true;
    else for (const r of p.paths ?? []) taken.set(samePath(r.path), p.name);
  }
  // A saved project may have no folder.
  if (!saved && draft.paths.length === 0) add("paths", "Add a folder.");

  draft.paths.forEach(({ path, connectionId, repo }, i) => {
    const key = samePath(path);
    const owner = taken.get(key);
    if (!key) add(`paths.${i}.path`, "Add a folder.");
    else if (owner !== undefined)
      add(`paths.${i}.path`, `${owner} already has this folder.`);
    else taken.set(key, draft.name);
    if (connectionId && !isRepo(repo))
      add(`paths.${i}.repo`, "Enter the repository as project/repository.");
  });

  const minutes = Number(draft.pollMinutes);
  if (!(minutes > 0 && Number.isFinite(minutes)))
    add("pollMinutes", "Enter a number above 0.");
  if (!compiles(draft.ticketRegex))
    add("ticketRegex", "This pattern is not valid.");
  return errors;
}

export function toSaveBody(draft: ProjectDraft, config: Config): SaveBody {
  const added =
    draft.clientId === "new" ? cleanClient(draft.client) : undefined;
  const client = added ?? config.clients.find((c) => c.id === draft.clientId);
  const project: Project = {
    id: draft.id,
    clientId: client?.id ?? draft.clientId,
    name: draft.name.trim(),
    ...(draft.color && { color: draft.color }),
    ...(draft.ticketRegex && { ticketRegex: draft.ticketRegex }),
    // Rounded so a saved 31 s does not come back as 31.000000000000004.
    pollSeconds: Math.round(Number(draft.pollMinutes) * 60_000) / 1000,
    paths: draft.paths.map(({ path, connectionId, repo }) => ({
      path: path.trim(),
      // The daemon refuses a connection that the client does not have.
      ...(client?.connections?.some((k) => k.id === connectionId) && {
        connectionId,
        ...(repo.trim() && { repo: repo.trim() }),
      }),
    })),
  };
  return { ...(added && { client: added }), project };
}
