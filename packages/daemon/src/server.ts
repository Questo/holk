import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { type HolkEvent, type HookKind, KINDS } from "@holk/shared";
import type { Logger } from "./log.js";

const MAX_BODY = 64 * 1024;
const HOOK_KINDS: readonly string[] = KINDS.filter((k) =>
  /^session\.(started|stopped|prompt|idle|waiting)$/.test(k),
);

export type ServerOptions = {
  port: number;
  version: string;
  onShutdown: () => void;
  log: Logger;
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
