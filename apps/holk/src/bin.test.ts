import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dist = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const pkg = fileURLToPath(new URL("../package.json", import.meta.url));
const src = fileURLToPath(new URL("./index.ts", import.meta.url));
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
  it("maps holk to dist/index.js", () => {
    expect(JSON.parse(readFileSync(pkg, "utf8")).bin).toEqual({
      holk: "dist/index.js",
    });
  });

  it("keeps the shebang in src and dist", () => {
    expect(readFileSync(src, "utf8").split("\n")[0]).toBe(shebang);
    expect(readFileSync(dist, "utf8").split("\n")[0]).toBe(shebang);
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
