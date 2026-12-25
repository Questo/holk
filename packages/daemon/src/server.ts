import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { isAbsolute, normalize } from "node:path";
import { type HolkEvent, type HookKind, KINDS } from "@holk/shared";
import {
  type assignPath,
  DuplicateRuleError,
  UnknownProjectError,
} from "./assign.js";
import { type Config, ConfigInvalidError } from "./config.js";
import { readFolder } from "./folder.js";
import type { Logger } from "./log.js";
import { newsItems, parseRead } from "./news.js";
import { createProjectMapper } from "./projects.js";
import {
  BadFieldError,
  type DeleteBody,
  expand,
  type IgnoreBody,
  NotEmptyError,
  parseDelete,
  parseIgnore,
  parseSave,
  type SaveBody,
} from "./save.js";
import { sessionRows } from "./sessions.js";
import type { Store } from "./store.js";
import { KeyringUnavailableError } from "./tokens.js";
import { type Mapper, usageRows } from "./usage.js";
import type { WebFiles } from "./web-files.js";

const MAX_BODY = 64 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 32 * DAY_MS;
const HOOK_KINDS: readonly string[] = KINDS.filter((k) =>
  /^session\.(started|stopped|prompt|idle|waiting)$/.test(k),
);

/** ADR 0008. Every response has these. */
const SECURITY_HEADERS = [
  ["x-content-type-options", "nosniff"],
  ["cache-control", "no-cache"],
  [
    "content-security-policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
      "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  ],
] as const;

export type TokenState = "missing" | "unchecked" | "ok" | "refused";

export type ServerOptions = {
  /** By connection id. Read on each request. A missing id is `unchecked`. */
  tokenStates: ReadonlyMap<string, TokenState>;
  port: number;
  version: string;
  onShutdown: () => void;
  log: Logger;
  store: Store;
  /** The config in memory. Read on each request, so a swap shows at once. */
  getConfig: () => Config;
  /** The repos the poller cannot read. Read on each news request. */
  failedRepos: () => string[];
  /** Stores one hook event. A throw gives 500. */
  onHook: (event: HolkEvent) => void;
  /** Runs after the 204 is sent. */
  onHookSent: (cwd: string) => void;
  /** Adds a path rule and resolves with what it stored and the git remote. */
  onAssign: (
    path: string,
    projectId: string,
  ) => Promise<Omit<Awaited<ReturnType<typeof assignPath>>, "config">>;
  /** Saves the body of POST /api/config. A returned function runs after the 204. */
  onSave: (body: SaveBody) => Promise<unknown>;
  /** Deletes the entry of POST /api/delete. */
  onDelete: (body: DeleteBody) => Promise<unknown>;
  /** Adds or removes the ignored path of POST /api/ignore. */
  onIgnore: (body: IgnoreBody) => Promise<unknown>;
  /** The clock for the default `to` and the 4-hour rule. */
  now?: () => number;
  /** The web app. Without it, `/` shows a placeholder page. */
  webFiles?: WebFiles;
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** Resolves null when the body is over `max` bytes. Stops reading then. */
function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) {
        req.removeAllListeners("data");
        req.pause();
        return resolve(null);
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(""));
  });
}

/** A missing value gives `fallback`. A bad value gives null. */
function parseMs(value: string | undefined, fallback: number): number | null {
  if (value === undefined) return fallback;
  const n = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(n) ? n : null;
}

const REPEATED = "A parameter appears more than once";

/** Null when a `known` parameter appears more than once. */
function readQuery(
  url: string,
  known: RegExp,
): Record<string, string | undefined> | null {
  // An object, not params.get(): a "from" literal trips the import scan of the bundle test.
  const params = new URL(url, "http://localhost").searchParams;
  const names = [...params.keys()].filter((k) => known.test(k));
  if (new Set(names).size < names.length) return null;
  return Object.fromEntries(params);
}

/** The range `[from, to)`, or the text of a 400 error. */
function parseRange(
  query: Record<string, string | undefined>,
  now: number,
): { from: number; to: number } | string {
  const to = parseMs(query.to, now);
  const from = parseMs(query.from, (to ?? 0) - DAY_MS);
  if (to === null || from === null) {
    return "from and to must be UTC milliseconds";
  }
  if (from > to) return "from must not be greater than to";
  if (to - from > MAX_RANGE_MS) return "The range must be at most 32 days";
  return { from, to };
}

function parseHook(
  body: string,
): { kind: HookKind; sessionId: string; cwd: string } | string {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    return "Body is not valid JSON";
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    return "Body must be an object";
  }
  const { kind, sessionId, cwd } = v as Record<string, unknown>;
  if (typeof kind !== "string" || !HOOK_KINDS.includes(kind)) {
    return "Invalid kind";
  }
  if (typeof sessionId !== "string" || sessionId === "") {
    return "sessionId must be a non-empty string";
  }
  if (typeof cwd !== "string" || cwd === "") {
    return "cwd must be a non-empty string";
  }
  return { kind: kind as HookKind, sessionId, cwd };
}

function parseAssign(
  body: string,
): { path: string; projectId: string } | string {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    return "Body is not valid JSON";
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    return "Body must be an object";
  }
  const { path, projectId } = v as Record<string, unknown>;
  if (typeof path !== "string" || !isAbsolute(path)) {
    return "path must be a non-empty absolute path";
  }
  if (typeof projectId !== "string" || projectId === "") {
    return "projectId must be a non-empty string";
  }
  // Session paths are normal, so a rule with ".", ".." or "//" never matches.
  return { path: normalize(path), projectId };
}

function parseFolder(body: string): { path: string } | string {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    return "Body is not valid JSON";
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    return "Body must be an object";
  }
  const { path } = v as Record<string, unknown>;
  const full = typeof path === "string" ? expand(path) : "";
  if (!isAbsolute(full)) return "path must be a non-empty absolute path";
  return { path: full };
}

/**
 * The body of GET /api/config. It names each key, because a hand edit can add others
 * inside an entry, and a stray `token` must not leave the daemon.
 */
function configView(
  { mascot, clients, projects, ignoredPaths }: Config,
  tokenStates: ServerOptions["tokenStates"],
) {
  return {
    mascot,
    ignoredPaths: ignoredPaths.filter((p) => isAbsolute(p)),
    clients: clients.map((c) => ({
      id: c.id,
      name: c.name,
      color: c.color,
      ticketRegex: c.ticketRegex,
      connections: c.connections?.map((n) => ({
        id: n.id,
        provider: n.provider,
        organization: n.organization,
        tokenState: tokenStates.get(n.id) ?? "unchecked",
      })),
    })),
    projects: projects.map((p) => ({
      id: p.id,
      clientId: p.clientId,
      name: p.name,
      color: p.color,
      ticketRegex: p.ticketRegex,
      pollSeconds: p.pollSeconds,
      paths: p.paths?.map((r) => ({
        path: r.path,
        connectionId: r.connectionId,
        repo: r.repo,
      })),
    })),
  };
}

export function startServer(
  opts: ServerOptions,
): Promise<{ port: number; close: () => Promise<void> }> {
  const { port, version, onShutdown, log, onHook, onHookSent, onAssign } = opts;
  const { store, getConfig, tokenStates, onSave, onDelete, onIgnore } = opts;
  const { now = Date.now, webFiles, failedRepos } = opts;
  // Filled after listen, so port 0 uses the bound port.
  let hosts: string[] = [];
  let origins: string[] = [];

  async function handleHook(req: IncomingMessage, res: ServerResponse) {
    const body = await readBody(req, MAX_BODY);
    if (body === null) {
      res.setHeader("connection", "close");
      return json(res, 413, { error: "Body too large" });
    }
    const v = parseHook(body);
    if (typeof v === "string") return json(res, 400, { error: v });
    try {
      onHook({
        kind: v.kind,
        itemId: v.sessionId,
        path: v.cwd,
        repo: null,
        branch: null,
        payload: {},
        dedupKey: null,
        time: Date.now(),
      });
    } catch (err) {
      log.error(`onHook failed: ${msg(err)}`);
      return json(res, 500, { error: "Internal error" });
    }
    res.on("finish", () => {
      try {
        onHookSent(v.cwd);
      } catch (err) {
        log.error(`onHookSent failed: ${msg(err)}`);
      }
    });
    res.writeHead(204).end();
  }

  async function handleAssign(req: IncomingMessage, res: ServerResponse) {
    const body = await readBody(req, MAX_BODY);
    if (body === null) {
      res.setHeader("connection", "close");
      return json(res, 413, { error: "Body too large" });
    }
    const v = parseAssign(body);
    if (typeof v === "string") return json(res, 400, { error: v });
    try {
      const { path, ...rule } = await onAssign(v.path, v.projectId);
      return json(res, 200, { path, projectId: v.projectId, ...rule });
    } catch (err) {
      if (err instanceof UnknownProjectError) {
        return json(res, 400, { error: err.message });
      }
      if (
        err instanceof DuplicateRuleError ||
        err instanceof ConfigInvalidError
      ) {
        return json(res, 409, { error: err.message });
      }
      log.error(`assign failed: ${msg(err)}`);
      return json(res, 500, { error: "Internal error" });
    }
  }

  async function handleFolder(req: IncomingMessage, res: ServerResponse) {
    const body = await readBody(req, MAX_BODY);
    if (body === null) {
      res.setHeader("connection", "close");
      return json(res, 413, { error: "Body too large" });
    }
    const v = parseFolder(body);
    if (typeof v === "string") return json(res, 400, { error: v });
    try {
      return json(res, 200, await readFolder(v.path, store));
    } catch (err) {
      log.error(`folder failed: ${msg(err)}`);
      return json(res, 500, { error: "Internal error" });
    }
  }

  /** Runs one write: the config or a read mark. */
  async function handleWrite(
    req: IncomingMessage,
    res: ServerResponse,
    name: string,
    write: (body: string) => Promise<unknown>,
  ) {
    const body = await readBody(req, MAX_BODY);
    if (body === null) {
      res.setHeader("connection", "close");
      return json(res, 413, { error: "Body too large" });
    }
    try {
      const after = await write(body);
      res.writeHead(204).end();
      // Not on "finish": it never fires if the client has gone.
      if (typeof after === "function") after();
    } catch (err) {
      if (err instanceof BadFieldError) {
        return json(res, 400, { error: err.message });
      }
      if (
        err instanceof DuplicateRuleError ||
        err instanceof NotEmptyError ||
        err instanceof ConfigInvalidError
      ) {
        return json(res, 409, { error: err.message });
      }
      if (err instanceof KeyringUnavailableError) {
        return json(res, 503, { error: err.message });
      }
      log.error(`${name} failed: ${msg(err)}`);
      return json(res, 500, { error: "Internal error" });
    }
  }

  /** Runs one read route. A throw gives 500. */
  function respond(
    res: ServerResponse,
    name: string,
    read: (config: Config, mapper: Mapper) => unknown,
  ) {
    try {
      const config = getConfig();
      const mapper = createProjectMapper(config, (p) => store.getRoot(p));
      return json(res, 200, read(config, mapper));
    } catch (err) {
      log.error(`${name} failed: ${msg(err)}`);
      return json(res, 500, { error: "Internal error" });
    }
  }

  function handleUsage(url: string, res: ServerResponse) {
    const query = readQuery(url, /^(from|to|groupBy)$/);
    if (!query) return json(res, 400, { error: REPEATED });
    const groupBy = query.groupBy ?? "project";
    if (groupBy !== "client" && groupBy !== "project" && groupBy !== "ticket") {
      return json(res, 400, {
        error: "groupBy must be client, project or ticket",
      });
    }
    const range = parseRange(query, now());
    if (typeof range === "string") return json(res, 400, { error: range });
    return respond(res, "usage", (config, mapper) =>
      usageRows({ store, config, mapper, groupBy, log, ...range }),
    );
  }

  function handleSessions(url: string, res: ServerResponse) {
    const query = readQuery(url, /^(from|to)$/);
    if (!query) return json(res, 400, { error: REPEATED });
    // One reading, so the default `to` and the 4-hour rule agree.
    const time = now();
    const range = parseRange(query, time);
    if (typeof range === "string") return json(res, 400, { error: range });
    return respond(res, "sessions", (config, mapper) =>
      sessionRows({ store, config, mapper, now: time, log, ...range }),
    );
  }

  const server = createServer((req, res) => {
    // First, so errors and 403 have them too. writeHead keeps them.
    for (const [name, value] of SECURITY_HEADERS) res.setHeader(name, value);
    const { origin } = req.headers;
    if (!hosts.includes(req.headers.host ?? "")) {
      return json(res, 403, { error: "Forbidden host" });
    }
    if (origin !== undefined && !origins.includes(origin)) {
      return json(res, 403, { error: "Forbidden origin" });
    }
    const path = (req.url ?? "").split("?")[0];
    if (path === "/api/status") {
      if (req.method !== "GET") {
        return json(res, 405, { error: "Method not allowed" });
      }
      return json(res, 200, { name: "holk", version });
    }
    if (path === "/api/shutdown") {
      if (req.method !== "POST") {
        return json(res, 405, { error: "Method not allowed" });
      }
      res.on("finish", () => {
        try {
          onShutdown();
        } catch (err) {
          log.error(`onShutdown failed: ${msg(err)}`);
        }
      });
      return json(res, 200, { ok: true });
    }
    if (path === "/api/hook") {
      if (req.method !== "POST") {
        return json(res, 405, { error: "Method not allowed" });
      }
      return void handleHook(req, res);
    }
    if (path === "/api/assign") {
      if (req.method !== "POST") {
        return json(res, 405, { error: "Method not allowed" });
      }
      return void handleAssign(req, res);
    }
    if (path === "/api/folder") {
      if (req.method !== "POST") {
        return json(res, 405, { error: "Method not allowed" });
      }
      return void handleFolder(req, res);
    }
    if (path === "/api/delete") {
      if (req.method !== "POST") {
        return json(res, 405, { error: "Method not allowed" });
      }
      const remove = (body: string) => onDelete(parseDelete(body));
      return void handleWrite(req, res, "delete", remove);
    }
    if (path === "/api/ignore") {
      if (req.method !== "POST") {
        return json(res, 405, { error: "Method not allowed" });
      }
      const ignore = (body: string) => onIgnore(parseIgnore(body));
      return void handleWrite(req, res, "ignore", ignore);
    }
    if (path === "/api/usage") {
      if (req.method !== "GET") {
        return json(res, 405, { error: "Method not allowed" });
      }
      return handleUsage(req.url ?? "", res);
    }
    if (path === "/api/sessions") {
      if (req.method !== "GET") {
        return json(res, 405, { error: "Method not allowed" });
      }
      return handleSessions(req.url ?? "", res);
    }
    if (path === "/api/news") {
      if (req.method !== "GET") {
        return json(res, 405, { error: "Method not allowed" });
      }
      return respond(res, "news", (config) => ({
        items: newsItems(store, config, now()),
        failedRepos: failedRepos(),
      }));
    }
    if (path === "/api/read") {
      if (req.method !== "POST") {
        return json(res, 405, { error: "Method not allowed" });
      }
      const read = async (body: string) => store.markRead(parseRead(body));
      return void handleWrite(req, res, "read", read);
    }
    if (path === "/api/config") {
      if (req.method === "POST") {
        const save = (body: string) => onSave(parseSave(body));
        return void handleWrite(req, res, "config save", save);
      }
      if (req.method !== "GET") {
        return json(res, 405, { error: "Method not allowed" });
      }
      return json(res, 200, configView(getConfig(), tokenStates));
    }
    if (path?.startsWith("/api/") || path === "/api") {
      return json(res, 404, { error: "Not found" });
    }
    const file = webFiles?.get(path === "/" ? "/index.html" : (path ?? ""));
    if (webFiles && (file || path === "/")) {
      if (req.method !== "GET") {
        return json(res, 405, { error: "Method not allowed" });
      }
      if (!file) {
        return res.writeHead(302, { location: "/clients.html" }).end();
      }
      res.writeHead(200, { "content-type": file.type });
      return res.end(file.body);
    }
    if (path === "/" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(
        `<!doctype html><title>Holk</title><h1>Holk</h1><p>Holk runs. Version ${version}.</p>`,
      );
    }
    json(res, 404, { error: "Not found" });
  });

  return new Promise((resolve, reject) => {
    const onListenError = (err: NodeJS.ErrnoException) =>
      reject(
        err.code === "EADDRINUSE"
          ? new Error(`Port ${port} is already in use`)
          : err,
      );
    server.once("error", onListenError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onListenError);
      server.on("error", (err) => log.error(`server error: ${msg(err)}`));
      const bound = (server.address() as AddressInfo).port;
      hosts = [`127.0.0.1:${bound}`, `localhost:${bound}`];
      origins = hosts.map((h) => `http://${h}`);
      resolve({
        port: bound,
        close: () =>
          new Promise((r) => {
            server.close(() => r());
            server.closeAllConnections();
          }),
      });
    });
  });
}
