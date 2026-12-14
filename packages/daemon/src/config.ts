import { readFileSync } from "node:fs";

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
  provider?: string;
  organization?: string;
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
}

const DEFAULTS: Config = {
  port: 24655,
  logLevel: "info",
  activeGapMinutes: 5,
  mascot: true,
  prices: {},
  clients: [],
  projects: [],
};

type Obj = Record<string, unknown>;

function fail(file: string, key: string, problem: string): never {
  throw new Error(`Invalid config ${file}: ${key} ${problem}`);
}

const isObj = (v: unknown): v is Obj =>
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
    throw new Error(
      `Invalid config ${filePath}: bad JSON: ${(e as Error).message}`,
    );
  }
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
  list(f, raw.clients, "clients", (c, p) => {
    str(f, c, "id", p, true);
    str(f, c, "name", p, true);
    str(f, c, "color", p);
    regex(f, c, p);
    list(f, c.connections, `${p}.connections`, (n, q) => {
      str(f, n, "id", q, true);
      str(f, n, "provider", q);
      str(f, n, "organization", q);
    });
    if (clientIds.has(c.id as string))
      fail(f, `${p}.id`, `is a duplicate id: ${c.id}`);
    clientIds.add(c.id as string);
  });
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
      str(f, n, "connectionId", q);
      str(f, n, "repo", q);
    });
  });

  return { ...structuredClone(DEFAULTS), ...raw } as Config;
}
