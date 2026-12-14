import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Logger } from "./log.js";

export type ServerOptions = {
  port: number;
  version: string;
  onShutdown: () => void;
  log: Logger;
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export function startServer(
  opts: ServerOptions,
): Promise<{ port: number; close: () => Promise<void> }> {
  const { port, version, onShutdown, log } = opts;
  // Filled after listen, so port 0 uses the bound port.
  let hosts: string[] = [];
  let origins: string[] = [];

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
