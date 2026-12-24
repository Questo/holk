import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dist = fileURLToPath(new URL("../dist/holk.js", import.meta.url));
const hookBundle = fileURLToPath(new URL("../dist/hook.js", import.meta.url));
const pkg = fileURLToPath(new URL("../package.json", import.meta.url));
const shebang = "#!/usr/bin/env node";
let dir: string;

const holk = (...args: string[]) =>
  spawnSync("holk", args, {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(dir, "bin")}${delimiter}${process.env.PATH}`,
      XDG_CONFIG_HOME: join(dir, "config"),
      XDG_DATA_HOME: join(dir, "data"),
    },
  });

const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

beforeAll(async () => {
  if (!existsSync(dist))
    throw new Error(`${dist} is missing. Run pnpm build first.`);
  dir = mkdtempSync(join(tmpdir(), "holk-bin-"));
  // tsc writes no execute bit. Package managers add it at link time. Do the same.
  chmodSync(dist, 0o755);
  mkdirSync(join(dir, "bin"));
  // An unused port keeps a running daemon on the default port out of the test.
  mkdirSync(join(dir, "config", "holk"), { recursive: true });
  writeFileSync(
    join(dir, "config", "holk", "config.json"),
    JSON.stringify({ port: await freePort() }),
  );
  symlinkSync(dist, join(dir, "bin", "holk"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("holk bin", () => {
  const json = JSON.parse(readFileSync(pkg, "utf8"));
  const specifiers = (file: string) =>
    [
      ...readFileSync(file, "utf8").matchAll(
        /(?:from|import)\s*["']([^"']+)["']/g,
      ),
    ].map((m) => m[1]);

  it("maps holk to dist/holk.js and ships the two bundles and the web app", () => {
    expect(json.bin).toEqual({ holk: "dist/holk.js" });
    expect(json.files).toEqual(["dist/holk.js", "dist/hook.js", "dist/web"]);
  });

  it("lists rolldown and all @holk/* packages as devDependencies", () => {
    expect(json.devDependencies.rolldown).toBe("~1.4.0");
    expect(
      Object.keys(json.devDependencies).filter((k) => k.startsWith("@holk/")),
    ).toHaveLength(6);
    expect(json.dependencies ?? {}).toEqual({});
  });

  it("starts holk.js with the shebang", () => {
    expect(readFileSync(dist, "utf8").split("\n")[0]).toBe(shebang);
  });

  it("has no @holk/* import and only node: imports in holk.js", () => {
    const s = specifiers(dist);
    expect(s.filter((x) => x.startsWith("@holk/"))).toEqual([]);
    expect(s.filter((x) => !x.startsWith("node:"))).toEqual([]);
  });

  it("builds a hook.js with no chunks and no daemon, os or web imports", () => {
    const s = specifiers(hookBundle);
    expect(s.filter((x) => !x.startsWith("node:"))).toEqual([]);
    expect(readFileSync(hookBundle, "utf8")).not.toMatch(
      /daemon|keyring|createServer/,
    );
  });

  it("emits no extra chunk files", () => {
    expect(
      readdirSync(join(dirname(dist))).filter(
        (f) =>
          /^(holk|hook)[-.]|^chunk/.test(f) &&
          !/^(holk|hook)\.(js|d\.ts)$/.test(f),
      ),
    ).toEqual([]);
  });
});

describe("holk bin run", () => {
  it("prints usage and exits non-zero with no command", () => {
    const r = holk();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Usage: holk");
  });

  it("status reports not running and exits non-zero", () => {
    const r = holk("status");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("not running");
  });
});
