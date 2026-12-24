import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Daemon, startDaemon } from "./daemon.js";

const running: Daemon[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (running.length) await running.pop()?.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function temp(): string {
  const d = mkdtempSync(join(tmpdir(), "holk-web-"));
  dirs.push(d);
  return d;
}

async function options(webDir?: string) {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  const dir = temp();
  const configPath = join(dir, "config.json");
  writeFileSync(configPath, JSON.stringify({ port }));
  return {
    configPath,
    dbPath: join(dir, "holk.db"),
    logsDir: temp(),
    version: "9.9.9",
    logWrite: () => {},
    webDir,
  };
}

function webFolder(files: Record<string, string>): string {
  const dir = temp();
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

async function start(webDir?: string) {
  const d = await startDaemon(await options(webDir));
  running.push(d);
  return d.port;
}

// node:http sends the path as written. fetch would resolve "..".
function get(
  port: number,
  path: string,
  method = "GET",
  headers: Record<string, string> = {},
) {
  return new Promise<{
    status: number;
    body: string;
    headers: Record<string, unknown>;
  }>((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method, headers },
      (res) => {
        let body = "";
        res.on("data", (c) => {
          body += c;
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body,
            headers: res.headers,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("web files", () => {
  it("reads the folder and its subfolders once at start", async () => {
    const dir = webFolder({ "a.js": "top", "sub/deep/b.js": "deep" });
    const port = await start(dir);
    rmSync(dir, { recursive: true });
    expect((await get(port, "/a.js")).body).toBe("top");
    expect((await get(port, "/sub/deep/b.js")).body).toBe("deep");
  });

  it.each([
    ["html", "text/html; charset=utf-8"],
    ["js", "text/javascript; charset=utf-8"],
    ["css", "text/css; charset=utf-8"],
    ["png", "image/png"],
    ["ttf", "font/ttf"],
    ["txt", "text/plain; charset=utf-8"],
  ])("gives a .%s file its content-type", async (ext, type) => {
    const port = await start(webFolder({ [`f.${ext}`]: "x" }));
    const res = await get(port, `/f.${ext}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe(type);
  });

  it("serves index.html on /", async () => {
    const port = await start(
      webFolder({ "index.html": "dash", "clients.html": "x" }),
    );
    const res = await get(port, "/?a=1");
    expect(res.status).toBe(200);
    expect(res.body).toBe("dash");
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
  });

  it.each([
    ["a POST", "POST", {}, 405],
    ["a foreign Host", "GET", { Host: "evil.com" }, 403],
    ["a foreign Origin", "GET", { Origin: "http://evil.com" }, 403],
  ])("refuses %s on / with index.html", async (_, method, headers, status) => {
    const port = await start(webFolder({ "index.html": "dash" }));
    expect((await get(port, "/", method, headers)).status).toBe(status);
  });

  it("redirects / to /clients.html without index.html", async () => {
    const port = await start(webFolder({ "clients.html": "x" }));
    const res = await get(port, "/");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/clients.html");
  });

  it.each([
    "/nope",
    "/../a.txt",
    "/%2e%2e/a.txt",
    "/..%2fa.txt",
    "/sub/../a.txt",
    "/__proto__",
  ])("gives 404 for %s", async (path) => {
    const port = await start(webFolder({ "a.txt": "x", "sub/b.txt": "y" }));
    expect((await get(port, path)).status).toBe(404);
  });

  it.each([
    ["POST", "/a.txt"],
    ["HEAD", "/a.txt"],
    ["DELETE", "/"],
  ])("gives 405 for %s %s", async (method, path) => {
    const port = await start(webFolder({ "a.txt": "x" }));
    expect((await get(port, path, method)).status).toBe(405);
  });

  it("answers an /api path from the route, not from a file", async () => {
    const port = await start(
      webFolder({ "api/status": "file", "api/x.txt": "file" }),
    );
    expect((await get(port, "/api/status")).body).toContain('"holk"');
    expect((await get(port, "/api/x.txt")).status).toBe(404);
  });

  it("stops the start for a webDir that does not exist, and names it", async () => {
    const missing = join(temp(), "no-web");
    await expect(start(missing)).rejects.toThrow(
      `Cannot read the web folder ${missing}`,
    );
  });

  it("shows the placeholder page on / without webDir", async () => {
    const port = await start();
    const res = await get(port, "/");
    expect(res.status).toBe(200);
    expect(res.body).toContain("Holk runs. Version 9.9.9.");
  });

  it("skips a symlink and a FIFO", async () => {
    const dir = webFolder({ "a.txt": "x" });
    symlinkSync(join(dir, "a.txt"), join(dir, "link.txt"));
    execFileSync("mkfifo", [join(dir, "pipe.txt")]);
    const port = await start(dir);
    expect((await get(port, "/link.txt")).status).toBe(404);
    expect((await get(port, "/pipe.txt")).status).toBe(404);
  });

  it.each([
    ["a web file", "GET", "/a.txt", {}, 200],
    ["the redirect", "GET", "/", {}, 302],
    ["an /api route", "GET", "/api/status", {}, 200],
    ["an unknown path", "GET", "/nope", {}, 404],
    ["an /api error", "GET", "/api/shutdown", {}, 405],
    ["a foreign Host", "GET", "/a.txt", { Host: "evil.com" }, 403],
    ["a foreign Origin", "GET", "/a.txt", { Origin: "http://evil.com" }, 403],
  ])(
    "sets the security headers on %s",
    async (_, method, path, headers, status) => {
      const port = await start(webFolder({ "a.txt": "x" }));
      const res = await get(port, path, method, headers);
      expect(res.status).toBe(status);
      expect(res.headers).toMatchObject({
        "x-content-type-options": "nosniff",
        "cache-control": "no-cache",
        "content-security-policy":
          "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      });
    },
  );
});
