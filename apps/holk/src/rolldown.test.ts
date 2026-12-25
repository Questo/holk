import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
let dir: string;
const at = (path: string) => join(dir, path);
const write = (path: string, text = "") => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
};
// The real config on a fake workspace: its paths are relative to the cwd.
const build = () =>
  spawnSync(
    join(root, "node_modules", ".bin", "rolldown"),
    ["-c", join(root, "rolldown.config.ts")],
    { cwd: at("apps/holk"), encoding: "utf8" },
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "holk-build-"));
  write("apps/holk/dist/index.js");
  write("packages/hook/dist/index.js");
  write("packages/web/static/a.html", "page");
  write("packages/web/static/fonts/f.txt", "font");
  write("packages/web/node_modules/dep/index.js", "export const d = 'dep-ok';");
  write(
    "packages/web/dist/clients.js",
    "import { d } from 'dep';\nconsole.log(d);",
  );
  write(
    "packages/web/dist/dashboard.js",
    "import { d } from 'dep';\nconsole.log('dashboard', d);",
  );
  write("packages/web/dist/trends.js", "console.log('trends');");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("web build", () => {
  it("bundles clients.js into dist/web with no bare imports", () => {
    expect(build().status).toBe(0);
    const out = at("apps/holk/dist/web/clients.js");
    expect(existsSync(out)).toBe(true);
    const code = readFileSync(out, "utf8");
    expect(code).toContain("dep-ok");
    expect(code).not.toMatch(/\b(from|import)\s*\(?\s*["']/);
  });

  it("writes dashboard.js next to clients.js", () => {
    write("packages/web/dist/clients.js", "console.log('clients');");
    expect(build().status).toBe(0);
    expect(existsSync(at("apps/holk/dist/web/clients.js"))).toBe(true);
    expect(existsSync(at("apps/holk/dist/web/dashboard.js"))).toBe(true);
  });

  it("bundles dashboard.js alone, with no chunk and no import", () => {
    write(
      "packages/web/dist/dashboard.js",
      "import { d } from 'dep';\nimport('./lazy.js').then((m) => console.log(d, m.l));",
    );
    write("packages/web/dist/lazy.js", "export const l = 'lazy-ok';");
    expect(build().status).toBe(0);
    expect(readdirSync(at("apps/holk/dist/web")).sort()).toEqual([
      "a.html",
      "clients.js",
      "dashboard.js",
      "fonts",
      "trends.js",
    ]);
    const code = readFileSync(at("apps/holk/dist/web/dashboard.js"), "utf8");
    expect(code).toContain("dep-ok");
    expect(code).toContain("lazy-ok");
    expect(code).not.toMatch(/\b(from|import)\s*\(?\s*["']/);
  });

  it("fails and names an import the dashboard cannot resolve", () => {
    write("packages/web/dist/dashboard.js", "import 'nope-dash';");
    const r = build();
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain("nope-dash");
  });

  it("bundles trends.js alone, with no chunk and no import", () => {
    write(
      "packages/web/dist/trends.js",
      "import('./lazy.js').then((m) => console.log(m.l));",
    );
    write("packages/web/dist/lazy.js", "export const l = 'lazy-ok';");
    expect(build().status).toBe(0);
    expect(readdirSync(at("apps/holk/dist/web"))).not.toContain("lazy.js");
    const code = readFileSync(at("apps/holk/dist/web/trends.js"), "utf8");
    expect(code).toContain("lazy-ok");
    expect(code).not.toMatch(/\b(from|import)\s*\(?\s*["']/);
  });

  it("fails and names a missing trends entry", () => {
    rmSync(at("packages/web/dist/trends.js"));
    const r = build();
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain("web/dist/trends.js");
  });

  it("empties dist/web and copies static with its subfolders", () => {
    write("apps/holk/dist/web/stale.txt");
    expect(build().status).toBe(0);
    expect(existsSync(at("apps/holk/dist/web/stale.txt"))).toBe(false);
    const read = (f: string) => readFileSync(at(`apps/holk/dist/web/${f}`));
    expect(String(read("a.html"))).toBe("page");
    expect(String(read("fonts/f.txt"))).toBe("font");
  });

  it("fails and names an import it cannot resolve", () => {
    write("packages/web/dist/clients.js", "import 'nope';");
    const r = build();
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain("nope");
  });

  it("fails and names a missing static folder", () => {
    rmSync(at("packages/web/static"), { recursive: true });
    const r = build();
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain("web/static");
  });

  it("fails and names a missing entry", () => {
    rmSync(at("packages/web/dist/clients.js"));
    const r = build();
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain("web/dist/clients.js");
  });
});
