import { homedir } from "node:os";
import { isAbsolute, normalize } from "node:path";
import {
  checkNotIgnored,
  DuplicateRuleError,
  key,
  resolveRoot,
} from "./assign.js";
import {
  type Client,
  type Config,
  ConfigChangeError,
  isObj,
  loadConfig,
  type Project,
  updateConfig,
} from "./config.js";
import { pathKey } from "./projects.js";
import type { Store } from "./store.js";
import { type Keyring, type NewToken, putTokens } from "./tokens.js";

export class BadFieldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadFieldError";
  }
}

export class NotEmptyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotEmptyError";
  }
}

export type DeleteBody = { kind: "client" | "project"; id: string };

export function parseDelete(body: string): DeleteBody {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    throw new BadFieldError("Body is not valid JSON");
  }
  const { projectId, clientId } = isObj(v) ? v : {};
  if ((projectId === undefined) === (clientId === undefined)) {
    throw new BadFieldError("Body needs projectId or clientId, not both");
  }
  const kind = projectId === undefined ? "client" : "project";
  const id = projectId ?? clientId;
  if (typeof id !== "string") {
    throw new BadFieldError(`${kind}Id must be a string`);
  }
  return { kind, id };
}

export type SaveBody = {
  mascot?: unknown;
  client?: Record<string, unknown>;
  project?: Record<string, unknown>;
  /** The non-empty tokens. `client` does not hold them. */
  tokens?: NewToken[];
};

// A value of the wrong type stays as it is, so the config check rejects it.
const pick = (v: unknown, keys: string[]) =>
  isObj(v) ? Object.fromEntries(keys.map((k) => [k, v[k]])) : v;
const each = (v: unknown, change: (item: unknown) => unknown) =>
  Array.isArray(v) ? v.map(change) : v;
const items = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const field = (v: unknown, k: string) => (isObj(v) ? v[k] : undefined);

/** Keeps the SPEC 10 keys only. Throws for a body that cannot be saved. */
export function parseSave(body: string): SaveBody {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    // Not the parser message: it quotes the body, which can hold a token.
    throw new BadFieldError("Body is not valid JSON");
  }
  if (!isObj(v)) throw new BadFieldError("Body must be an object");
  const { mascot, client, project } = v;
  if (mascot === undefined && client === undefined && project === undefined) {
    throw new BadFieldError("Body needs mascot, client or project");
  }
  for (const [name, entry] of Object.entries({ client, project })) {
    if (entry !== undefined && !isObj(entry)) {
      throw new BadFieldError(`${name} must be an object`);
    }
  }
  const tokens: NewToken[] = [];
  for (const n of items(field(client, "connections"))) {
    const token = field(n, "token");
    if (token !== undefined && typeof token !== "string") {
      throw new BadFieldError("token must be a string");
    }
    // A bad id or organization fails the config check before the keyring is used.
    if (token) {
      const id = field(n, "id") as string;
      const organization = field(n, "organization") as string;
      tokens.push({ id, organization, token });
    }
  }

  const save: SaveBody = { mascot, tokens };
  if (isObj(client)) {
    save.client = {
      ...(pick(client, ["id", "name", "color", "ticketRegex"]) as object),
      connections: each(client.connections, (n) =>
        pick(n, ["id", "provider", "organization"]),
      ),
    };
  }
  if (isObj(project)) {
    save.project = {
      ...(pick(project, [
        "id",
        "clientId",
        "name",
        "color",
        "ticketRegex",
        "pollSeconds",
      ]) as object),
      paths: each(project.paths, (r) =>
        pick(r, ["path", "connectionId", "repo"]),
      ),
    };
  }
  return save;
}

export type IgnoreBody = { path: string; ignored: boolean };

export function parseIgnore(body: string): IgnoreBody {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    throw new BadFieldError("Body is not valid JSON");
  }
  const { path, ignored } = isObj(v) ? v : {};
  const full = typeof path === "string" ? expand(path) : "";
  if (!isAbsolute(full)) {
    throw new BadFieldError("path must be a non-empty absolute path");
  }
  if (typeof ignored !== "boolean") {
    throw new BadFieldError("ignored must be true or false");
  }
  return { path: full, ignored };
}

/** Adds or removes an ignored path. The path itself is stored, not its root. */
export function ignorePath(
  configFile: string,
  { path, ignored }: IgnoreBody,
): Promise<Config> {
  return updateConfig(configFile, (config) => {
    const target = pathKey(path);
    const others = config.ignoredPaths.filter(
      (p) => !isAbsolute(p) || pathKey(p) !== target,
    );
    if (!ignored) {
      config.ignoredPaths = others;
    } else if (others.length === config.ignoredPaths.length) {
      const rules = config.projects.flatMap((p) => p.paths ?? []);
      if (rules.some((r) => isAbsolute(r.path) && pathKey(r.path) === target)) {
        throw new DuplicateRuleError(`Path is already a rule: ${target}`);
      }
      config.ignoredPaths.push(target);
    }
    return config;
  });
}

function upsert<T extends { id: string }>(list: T[], entry: T): void {
  const i = list.findIndex((e) => e.id === entry.id);
  if (i < 0) list.push(entry);
  else list[i] = entry;
}

function putClient(config: Config, client: Client): void {
  const kept = new Set(
    items(client.connections).map((n) => field(n, "id") as string),
  );
  const old = config.clients.find((c) => c.id === client.id);
  const left = old?.connections?.find((n) => !kept.has(n.id));
  if (left) throw new BadFieldError(`Connection is left out: ${left.id}`);
  upsert(config.clients, client);
}

function checkConnectionIds(config: Config, project: Project): void {
  const client = config.clients.find((c) => c.id === project.clientId);
  // An unknown clientId is left to the config check.
  if (!client) return;
  const known = new Set<unknown>(
    items(client.connections).map((n) => field(n, "id")),
  );
  for (const r of items(project.paths)) {
    const id = field(r, "connectionId");
    if (id !== undefined && !known.has(id)) {
      throw new BadFieldError("connectionId is not a connection of the client");
    }
  }
}

/** A leading `~` becomes the home directory. */
export const expand = (path: string) =>
  normalize(path.replace(/^~(?=\/|$)/, () => homedir()));

function checkDuplicatePaths(config: Config): void {
  const seen = new Set<string>();
  for (const p of config.projects) {
    for (const r of items(p.paths)) {
      const path = field(r, "path");
      if (typeof path !== "string") continue;
      const same = key(expand(path));
      if (seen.has(same)) {
        throw new DuplicateRuleError(`Path is in the config twice: ${path}`);
      }
      seen.add(same);
    }
  }
}

type Root = Awaited<ReturnType<typeof resolveRoot>>;

const savedPaths = (config: Config) =>
  new Set(config.projects.flatMap((p) => p.paths?.map((r) => r.path) ?? []));

/** Looks up each new path before the write, because the change cannot wait. */
async function lookUp(
  configFile: string,
  store: Pick<Store, "getRoot">,
  project: unknown,
) {
  const roots = new Map<string, Root>();
  if (project === undefined) return roots;
  const saved = savedPaths(loadConfig(configFile));
  for (const r of items(field(project, "paths"))) {
    const raw = field(r, "path");
    if (typeof raw !== "string" || saved.has(raw)) continue;
    const full = expand(raw);
    // A relative path is an error only if it is not a saved one.
    if (isAbsolute(full)) {
      roots.set(raw, await resolveRoot(full, store));
    }
  }
  return roots;
}

async function save(
  configFile: string,
  store: Pick<Store, "getRoot" | "setRoot">,
  { mascot, client, project, tokens = [] }: SaveBody,
  keyring?: Keyring,
  lost: (id: string) => void = () => {},
): Promise<Config> {
  const roots = await lookUp(configFile, store, project);
  const found: Root[] = [];
  const change = (config: Config) => {
    found.length = 0;
    if (mascot !== undefined) config.mascot = mascot as boolean;
    if (client) putClient(config, client as unknown as Client);
    if (project) {
      const saved = savedPaths(config);
      const paths = each(project.paths, (r) => {
        const raw = field(r, "path");
        if (typeof raw !== "string" || saved.has(raw)) return r;
        const root = roots.get(raw);
        if (!root) throw new BadFieldError("path must be an absolute path");
        checkNotIgnored(config, root);
        found.push(root);
        return { ...(r as object), path: root.path };
      });
      const entry = { ...project, paths } as unknown as Project;
      checkConnectionIds(config, entry);
      upsert(config.projects, entry);
    }
    checkDuplicatePaths(config);
    return config;
  };
  const next = await updateConfig(
    configFile,
    change,
    tokens.length ? () => putTokens(keyring, tokens, lost) : undefined,
  ).catch((e) => {
    if (!(e instanceof ConfigChangeError)) throw e;
    // The file was valid, so the posted entry is not. Do not blame the file.
    const problem = e.message
      .replace(`Invalid config ${configFile}: `, "")
      .replace(/^(client|project)s\[\d+\]/, "$1");
    throw new BadFieldError(`Invalid entry: ${problem}`);
  });
  // Only now, so a rejected save leaves no path root behind.
  for (const { clean, gitRoot } of found) {
    if (gitRoot) store.setRoot(clean, gitRoot);
  }
  return next;
}

/** Deletes an empty client or project. A client's tokens go first. */
function remove(
  configFile: string,
  { kind, id }: DeleteBody,
  keyring?: Keyring,
  lost: (id: string) => void = () => {},
): Promise<Config> {
  let tokens: { id: string }[] = [];
  const change = (config: Config) => {
    if (kind === "project") {
      const project = config.projects.find((p) => p.id === id);
      if (!project) throw new BadFieldError("Unknown projectId");
      if (project.paths?.length) {
        throw new NotEmptyError("The project has paths");
      }
      config.projects = config.projects.filter((p) => p !== project);
    } else {
      const client = config.clients.find((c) => c.id === id);
      if (!client) throw new BadFieldError("Unknown clientId");
      if (config.projects.some((p) => p.clientId === id)) {
        throw new NotEmptyError("The client has projects");
      }
      tokens = client.connections?.map((n) => ({ id: n.id })) ?? [];
      config.clients = config.clients.filter((c) => c !== client);
    }
    return config;
  };
  return updateConfig(configFile, change, async () =>
    // No connections: do not need a keyring.
    tokens.length ? putTokens(keyring, tokens, lost) : async () => {},
  );
}

let queue: Promise<unknown> = Promise.resolve();

/** Writes run one at a time in call order, so a slow lookup cannot overwrite a newer one. */
function inOrder<T>(write: () => Promise<T>): Promise<T> {
  const run = queue.then(write);
  queue = run.catch(() => {});
  return run;
}

export const saveConfig = (...args: Parameters<typeof save>) =>
  inOrder(() => save(...args));

export const deleteEntry = (...args: Parameters<typeof remove>) =>
  inOrder(() => remove(...args));
