import {
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { ignoredKeys, pathKey } from "./projects.js";

export const LOG_LEVELS = ["error", "warn", "info", "debug"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface Price {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}
export interface Connection {
  id: string;
  provider: "azure-devops";
  organization: string;
}
export interface Client {
  id: string;
  name: string;
  color?: string;
  ticketRegex?: string;
  connections?: Connection[];
}
export interface ProjectPath {
  path: string;
  connectionId?: string;
  repo?: string;
}
export interface Project {
  id: string;
  clientId: string;
  name: string;
  color?: string;
  ticketRegex?: string;
  pollSeconds?: number;
  paths?: ProjectPath[];
}
export interface Config {
  port: number;
  logLevel: LogLevel;
  activeGapMinutes: number;
  mascot: boolean;
  prices: Record<string, Price>;
  clients: Client[];
  projects: Project[];
  /** Folders left out of the AI use reads. Entries that are not absolute have no effect. */
  ignoredPaths: string[];
}

const DEFAULTS: Config = {
  port: 24655,
  logLevel: "info",
  activeGapMinutes: 5,
  mascot: true,
  prices: {},
  clients: [],
  projects: [],
  ignoredPaths: [],
};

type Obj = Record<string, unknown>;

export class ConfigInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigInvalidError";
  }
}

export class ConfigChangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigChangeError";
  }
}

function fail(file: string, key: string, problem: string): never {
  throw new ConfigInvalidError(`Invalid config ${file}: ${key} ${problem}`);
}

export const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function str(
  file: string,
  o: Obj,
  k: string,
  path: string,
  required = false,
): void {
  if (o[k] === undefined && !required) return;
  if (typeof o[k] !== "string") fail(file, `${path}.${k}`, "must be a string");
}

function positive(file: string, v: unknown, key: string): void {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0)
    fail(file, key, "must be a number greater than 0");
}

function nonNegative(file: string, v: unknown, key: string): void {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0)
    fail(file, key, "must be a number of 0 or more");
}

function regex(file: string, o: Obj, path: string): void {
  str(file, o, "ticketRegex", path);
  if (typeof o.ticketRegex !== "string") return;
  try {
    new RegExp(o.ticketRegex);
  } catch {
    fail(file, `${path}.ticketRegex`, "must be a valid regular expression");
  }
}

function list(
  file: string,
  v: unknown,
  key: string,
  each: (o: Obj, p: string) => void,
): void {
  if (v === undefined) return;
  if (!Array.isArray(v)) fail(file, key, "must be an array");
  v.forEach((item, i) => {
    if (!isObj(item)) fail(file, `${key}[${i}]`, "must be an object");
    each(item, `${key}[${i}]`);
  });
}

export function loadConfig(filePath: string): Config {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(
        `Cannot read config ${filePath}: ${(e as Error).message}`,
      );
    }
    return structuredClone(DEFAULTS);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new ConfigInvalidError(
      `Invalid config ${filePath}: bad JSON: ${(e as Error).message}`,
    );
  }
  return validate(raw, filePath);
}

function validate(raw: unknown, filePath: string): Config {
  if (!isObj(raw)) fail(filePath, "config", "must be an object");
  const f = filePath;
  for (const k of Object.keys(raw)) {
    if (!(k in DEFAULTS)) fail(f, k, "is not a known key");
  }

  if (
    raw.port !== undefined &&
    !(
      Number.isInteger(raw.port) &&
      (raw.port as number) >= 1 &&
      (raw.port as number) <= 65535
    )
  ) {
    fail(f, "port", "must be an integer from 1 to 65535");
  }
  if (
    raw.logLevel !== undefined &&
    !LOG_LEVELS.includes(raw.logLevel as LogLevel)
  ) {
    fail(f, "logLevel", `must be one of ${LOG_LEVELS.join(", ")}`);
  }
  if (raw.activeGapMinutes !== undefined)
    positive(f, raw.activeGapMinutes, "activeGapMinutes");
  if (raw.mascot !== undefined && typeof raw.mascot !== "boolean")
    fail(f, "mascot", "must be true or false");

  if (raw.prices !== undefined) {
    if (!isObj(raw.prices)) fail(f, "prices", "must be an object");
    for (const [model, p] of Object.entries(raw.prices)) {
      if (!isObj(p)) fail(f, `prices.${model}`, "must be an object");
      for (const k of ["input", "output", "cacheWrite", "cacheRead"])
        nonNegative(f, p[k], `prices.${model}.${k}`);
    }
  }

  const clientIds = new Set<string>();
  const connectionIds = new Set<string>();
  list(f, raw.clients, "clients", (c, p) => {
    str(f, c, "id", p, true);
    str(f, c, "name", p, true);
    str(f, c, "color", p);
    regex(f, c, p);
    list(f, c.connections, `${p}.connections`, (n, q) => {
      str(f, n, "id", q, true);
      if (connectionIds.has(n.id as string))
        fail(f, `${q}.id`, `is a duplicate id: ${n.id}`);
      connectionIds.add(n.id as string);
      if (n.provider !== "azure-devops")
        fail(f, `${q}.provider`, "must be azure-devops");
      // The organization goes into the provider URL.
      if (
        typeof n.organization !== "string" ||
        !/^[A-Za-z0-9-]+$/.test(n.organization)
      )
        fail(f, `${q}.organization`, "must have only letters, digits and -");
    });
    if (clientIds.has(c.id as string))
      fail(f, `${p}.id`, `is a duplicate id: ${c.id}`);
    clientIds.add(c.id as string);
  });
  const paths = raw.ignoredPaths === undefined ? [] : raw.ignoredPaths;
  if (!Array.isArray(paths) || paths.some((s) => typeof s !== "string"))
    fail(f, "ignoredPaths", "must be a list of strings");
  const ignored = ignoredKeys(paths);
  const projectIds = new Set<string>();
  list(f, raw.projects, "projects", (r, p) => {
    for (const k of ["id", "clientId", "name"]) str(f, r, k, p, true);
    if (projectIds.has(r.id as string))
      fail(f, `${p}.id`, `is a duplicate id: ${r.id}`);
    projectIds.add(r.id as string);
    str(f, r, "color", p);
    regex(f, r, p);
    if (r.pollSeconds !== undefined)
      positive(f, r.pollSeconds, `${p}.pollSeconds`);
    if (!clientIds.has(r.clientId as string))
      fail(f, `${p}.clientId`, "matches no client");
    list(f, r.paths, `${p}.paths`, (n, q) => {
      str(f, n, "path", q, true);
      const path = n.path as string;
      if (isAbsolute(path) && ignored.has(pathKey(path)))
        fail(f, `${q}.path`, "is also in ignoredPaths");
      str(f, n, "connectionId", q);
      str(f, n, "repo", q);
      // A blank, "." or ".." part can rewrite the path of a URL that carries the token.
      const parts = (n.repo as string | undefined)?.split("/");
      if (
        parts &&
        (parts.length !== 2 ||
          parts.some((s) => ["", ".", ".."].includes(s.trim())))
      )
        fail(f, `${q}.repo`, "must be <project>/<repository>");
    });
  });

  return { ...structuredClone(DEFAULTS), ...raw } as Config;
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Re-reads the file, applies `change`, checks and renames a temp file over it. Calls run one at a time.
 * `commit` runs between the check and the write. It resolves with its undo, which runs
 * if the write fails. It can take long, so the file is then read, changed and checked
 * again: `change` runs twice.
 */
export function updateConfig(
  filePath: string,
  change: (config: Config) => Config,
  commit?: () => Promise<() => Promise<void>>,
): Promise<Config> {
  const run = queue.then(async () => {
    const apply = () => validateChange(filePath, change(loadConfig(filePath)));
    let next = apply();
    const undo = await commit?.();
    try {
      // A hand edit made meanwhile stays, and an invalid file is not overwritten.
      if (commit) next = apply();
      writeConfig(filePath, next);
    } catch (e) {
      await undo?.();
      throw e;
    }
    return next;
  });
  queue = run.catch(() => {});
  return run;
}

function writeConfig(filePath: string, next: Config): void {
  // Write next to the real file, so a symlinked config.json stays a link.
  const target = resolveTarget(filePath);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    const old = statSync(target, { throwIfNoEntry: false });
    const mode = old && old.mode & 0o777;
    const fd = openSync(tmp, "w", mode);
    try {
      // open() applies the umask and keeps the mode of a leftover temp file.
      if (mode !== undefined) fchmodSync(fd, mode);
      writeFileSync(fd, `${JSON.stringify(next, null, 2)}\n`);
      fsyncSync(fd); // so a crash cannot leave an empty file after the rename
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, target);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

function resolveTarget(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  try {
    // dangling link (shortcut: one hop only)
    return lstatSync(filePath).isSymbolicLink()
      ? resolve(dirname(filePath), readlinkSync(filePath))
      : filePath;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return filePath;
  }
}

// A bad result is a caller bug, not an invalid file.
function validateChange(filePath: string, next: Config): Config {
  try {
    return validate(JSON.parse(JSON.stringify(next)), filePath);
  } catch (e) {
    throw new ConfigChangeError((e as Error).message);
  }
}
