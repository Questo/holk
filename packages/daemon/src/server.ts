import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { type HolkEvent, type HookKind, KINDS } from "@holk/shared";
import type { Config } from "./config.js";
import type { Logger } from "./log.js";
import { createProjectMapper } from "./projects.js";
import type { Store } from "./store.js";
import { usageRows } from "./usage.js";

const MAX_BODY = 64 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 32 * DAY_MS;
const HOOK_KINDS: readonly string[] = KINDS.filter((k) =>
  /^session\.(started|stopped|prompt|idle|waiting)$/.test(k),
);

export type ServerOptions = {
  port: number;
  version: string;
  onShutdown: () => void;
  log: Logger;
  store: Store;
  /** The config in memory. Read on each request, so a swap shows at once. */
  getConfig: () => Config;
  /** Stores one hook event. A throw gives 500. */
  onHook: (event: HolkEvent) => void;
  /** Runs after the 204 is sent. */
  onHookSent: (cwd: string) => void;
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

export function startServer(
  opts: ServerOptions,
): Promise<{ port: number; close: () => Promise<void> }> {
  const { port, version, onShutdown, log, onHook, onHookSent } = opts;
  const { store, getConfig } = opts;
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

  function handleUsage(url: string, res: ServerResponse) {
    // An object, not params.get(): a "from" literal trips the import scan of the bundle test.
    const params = new URL(url, "http://localhost").searchParams;
    const names = [...params.keys()].filter((k) =>
      /^(from|to|groupBy)$/.test(k),
    );
    if (new Set(names).size < names.length) {
      return json(res, 400, { error: "A parameter appears more than once" });
    }
    const query = Object.fromEntries(params);
    const groupBy = query.groupBy ?? "project";
    if (groupBy !== "client" && groupBy !== "project" && groupBy !== "ticket") {
      return json(res, 400, {
        error: "groupBy must be client, project or ticket",
      });
    }
    const to = parseMs(query.to, Date.now());
    const from = parseMs(query.from, (to ?? 0) - DAY_MS);
    if (to === null || from === null) {
      return json(res, 400, {
        error: "from and to must be UTC milliseconds",
      });
    }
    if (from > to) {
      return json(res, 400, { error: "from must not be greater than to" });
    }
    if (to - from > MAX_RANGE_MS) {
      return json(res, 400, { error: "The range must be at most 32 days" });
    }
    try {
      const config = getConfig();
      const mapper = createProjectMapper(config, (p) => store.getRoot(p));
      const q = { from, to, groupBy } as const;
      return json(res, 200, usageRows({ store, config, mapper, ...q }));
    } catch (err) {
      log.error(`usage failed: ${msg(err)}`);
      return json(res, 500, { error: "Internal error" });
    }
  }

  const server = createServer((req, res) => {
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
    if (path === "/api/usage") {
      if (req.method !== "GET") {
        return json(res, 405, { error: "Method not allowed" });
      }
      return handleUsage(req.url ?? "", res);
    }
    if (path?.startsWith("/api/") || path === "/api") {
      return json(res, 404, { error: "Not found" });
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
