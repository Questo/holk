import { execFileSync, spawnSync } from "node:child_process";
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
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const bundle = join(root, "dist", "holk.js");
let dir: string;
let files: string[];
let packed: { version: string };
const installed = () => join(dir, "install", "node_modules", "holk");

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
  it("lists only package.json and the two bundles", () => {
    // npm always adds LICENSE, README and CHANGELOG files.
    const extra = /^package\/(LICENSE|LICENCE|README|CHANGELOG)(\.[^/]*)?$/i;
    expect(files.filter((f) => !extra.test(f)).sort()).toEqual([
      "package/dist/holk.js",
      "package/dist/hook.js",
      "package/package.json",
    ]);
  });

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
    const port = await new Promise<number>((res) => {
      const srv = createServer().listen(0, "127.0.0.1", () => {
        const p = (srv.address() as { port: number }).port;
        srv.close(() => res(p));
      });
    });
    mkdirSync(join(dir, "config", "holk"), { recursive: true });
    writeFileSync(
      join(dir, "config", "holk", "config.json"),
      JSON.stringify({ port }),
    );
    const r = spawnSync(
      join(dir, "install", "node_modules", ".bin", "holk"),
      ["status"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          XDG_CONFIG_HOME: join(dir, "config"),
          XDG_DATA_HOME: join(dir, "data"),
        },
      },
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("not running");
  });
});
