import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const bundle = join(root, "dist", "holk.js");
let dir: string;
let files: string[];
let packed: { version: string };
const installed = () => join(dir, "install", "node_modules", "holk");
const webStatic = join(root, "..", "..", "packages", "web", "static");
const staticFiles = readdirSync(webStatic, {
  recursive: true,
  withFileTypes: true,
})
  .filter((e) => e.isFile())
  .map((e) => relative(webStatic, join(e.parentPath, e.name)));

const freePort = () =>
  new Promise<number>((res) => {
    const srv = createServer().listen(0, "127.0.0.1", () => {
      const p = (srv.address() as { port: number }).port;
      srv.close(() => res(p));
    });
  });

/** Writes a config with a free port and returns the env of the installed holk. */
async function holkEnv() {
  const port = await freePort();
  mkdirSync(join(dir, "config", "holk"), { recursive: true });
  writeFileSync(
    join(dir, "config", "holk", "config.json"),
    JSON.stringify({ port }),
  );
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_DATA_HOME: join(dir, "data"),
    // No bus, so that the tray never reaches the real desktop.
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(dir, "no-bus")}`,
  };
  return { port, env };
}

beforeAll(() => {
  if (!existsSync(bundle))
    throw new Error("dist/holk.js is missing. Run pnpm build first.");
  dir = mkdtempSync(join(tmpdir(), "holk-pack-"));
  execFileSync("pnpm", ["pack", "--pack-destination", dir], { cwd: root });
  const tgz = join(dir, readdirSync(dir).find((f) => f.endsWith(".tgz")) ?? "");
  const names = execFileSync("tar", ["-tzf", tgz], { encoding: "utf8" });
  files = names.split("\n").filter(Boolean);
  mkdirSync(join(dir, "install"));
  execFileSync("npm", ["init", "-y"], { cwd: join(dir, "install") });
  execFileSync(
    "npm",
    ["install", "--offline", "--no-audit", "--no-fund", tgz],
    {
      cwd: join(dir, "install"),
    },
  );
  packed = JSON.parse(readFileSync(join(installed(), "package.json"), "utf8"));
}, 120_000);

// Runs even when beforeAll fails.
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("packed tarball", () => {
  it("lists only package.json, the two bundles and the web app", () => {
    // npm always adds LICENSE, README and CHANGELOG files.
    const extra = /^package\/(LICENSE|LICENCE|README|CHANGELOG)(\.[^/]*)?$/i;
    expect(files.filter((f) => !extra.test(f)).sort()).toEqual(
      [
        "package/dist/holk.js",
        "package/dist/hook.js",
        "package/package.json",
        ...["clients.js", "dashboard.js", "trends.js", ...staticFiles].map(
          (f) => `package/dist/web/${f}`,
        ),
      ].sort(),
    );
  });

  it("serves each page and each file it names", async () => {
    const { port, env } = await holkEnv();
    const child = spawn(
      join(dir, "install", "node_modules", ".bin", "holk"),
      ["start"],
      { env, stdio: ["ignore", "pipe", "pipe"] },
    );
    const exited = new Promise((res) => child.once("exit", res));
    try {
      await new Promise<void>((res, rej) => {
        let text = "";
        child.stdout.on("data", (d) => {
          text += d;
          if (text.includes("listening")) res();
        });
        child.once("exit", (code) => rej(new Error(`holk exited: ${code}`)));
      });
      const base = `http://127.0.0.1:${port}/`;
      const pages = staticFiles.filter((f) => f.endsWith(".html"));
      // A set also grows while it is iterated, so this follows every name.
      const urls = new Set(["", ...pages].map((p) => new URL(p, base).href));
      for (const url of urls) {
        const res = await fetch(url);
        expect(res.status, url).toBe(200);
        const type = res.headers.get("content-type") ?? "";
        const names = type.startsWith("text/html")
          ? /(?:href|src)="([^"]+)"/g
          : type.startsWith("text/css")
            ? /url\(\s*["']?([^"')]+)/g
            : undefined;
        if (!names) continue;
        for (const [, name] of (await res.text()).matchAll(names))
          urls.add(new URL(name as string, url).href);
      }
      expect([...urls]).toEqual(
        expect.arrayContaining(
          ["clients.js", "owl.png", "fonts/FamiljenGrotesk.ttf"].map(
            (f) => base + f,
          ),
        ),
      );
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
  }, 30_000);

  it("installs outside the workspace", () => {
    expect(installed().startsWith(root)).toBe(false);
    expect(existsSync(join(installed(), "dist", "holk.js"))).toBe(true);
  });

  it("has the keyring and the Azure DevOps provider inside holk.js", () => {
    const code = readFileSync(join(installed(), "dist", "holk.js"), "utf8");
    expect(code).toContain("org.freedesktop.secrets");
    expect(code).toContain("https://dev.azure.com/");
  });

  it("installed bin has the execute bit", () => {
    const bin = join(dir, "install", "node_modules", ".bin", "holk");
    expect(statSync(bin).mode & 0o111).not.toBe(0);
  });

  it("packed version matches the source package.json", () => {
    const src = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(packed.version).toBe(src.version);
  });

  it("status with no daemon reports not running and exits non-zero", async () => {
    const { env } = await holkEnv();
    const r = spawnSync(
      join(dir, "install", "node_modules", ".bin", "holk"),
      ["status"],
      { encoding: "utf8", env },
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("not running");
  });
});
