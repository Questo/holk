import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assignPath, DuplicateRuleError } from "../../src/assign.js";
import { openStore } from "../../src/store.js";

const hasGit = spawnSync("git", ["--version"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "holk-assign-int-"));
const db = openStore(join(dir, "d.db"));
afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// assignPath runs git without GIT_CONFIG_GLOBAL, so move the user's config away.
beforeEach(() => {
  const home = join(dir, "home");
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", home);
});

function configFile(name: string) {
  const file = join(dir, `${name}.json`);
  writeFileSync(
    file,
    JSON.stringify({
      clients: [{ id: "c", name: "C" }],
      projects: [{ id: "p", clientId: "c", name: "P" }],
    }),
  );
  return file;
}

describe("assignPath (integration)", () => {
  it.skipIf(!hasGit)("stores the root of a bare repository", async () => {
    const base = realpathSync(mkdtempSync(join(dir, "git-")));
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
      ),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    };
    const git = (cwd: string, ...a: string[]) =>
      execFileSync("git", ["-C", cwd, ...a], { stdio: "ignore", env });
    const lib = join(base, "lib");
    const bare = join(base, "bare.git");
    const wt = join(base, "wt");
    git(base, "init", "-q", lib);
    git(lib, "commit", "--allow-empty", "-q", "-m", "i");
    git(base, "clone", "-q", "--bare", lib, bare);
    git(bare, "worktree", "add", "-q", wt);

    expect((await assignPath(configFile("bare"), db, wt, "p")).path).toBe(bare);
  });

  it("uses the real store for a gone path with a trailing slash", async () => {
    db.setRoot("/gone/wt", "/gone/repo");
    const file = configFile("gone");
    expect((await assignPath(file, db, "/gone/wt/", "p")).path).toBe(
      "/gone/repo",
    );
    await expect(assignPath(file, db, "/gone/wt", "p")).rejects.toThrow(
      DuplicateRuleError,
    );
  });

  it.each(["/", "//"])("gives a duplicate error for a second %s", async (p) => {
    const file = configFile(`slash${p.length}`);
    await assignPath(file, db, p, "p");
    const before = readFileSync(file, "utf8");
    await expect(assignPath(file, db, p, "p")).rejects.toThrow(
      DuplicateRuleError,
    );
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  // A fake git prints the empty path that git gives for a repository at "/".
  it("stores / when git prints an empty worktree path", async () => {
    const bin = mkdtempSync(join(dir, "bin-"));
    writeFileSync(join(bin, "git"), "#!/bin/sh\necho 'worktree '\n", {
      mode: 0o755,
    });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const file = configFile("fsroot");

    expect((await assignPath(file, db, "/fsroot/sub/", "p")).path).toBe("/");
    expect(db.getRoot("/fsroot/sub")).toBe("/");
    expect(JSON.parse(readFileSync(file, "utf8")).projects[0].paths).toEqual([
      { path: "/" },
    ]);
    await expect(assignPath(file, db, "/", "p")).rejects.toThrow(
      DuplicateRuleError,
    );
  });

  it("adds one rule for concurrent / and //", async () => {
    const file = configFile("concurrent-root");
    const results = await Promise.allSettled([
      assignPath(file, db, "/", "p"),
      assignPath(file, db, "//", "p"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(results.find((r) => r.status === "rejected")?.reason).toBeInstanceOf(
      DuplicateRuleError,
    );
    expect(JSON.parse(readFileSync(file, "utf8")).projects[0].paths).toEqual([
      { path: "/" },
    ]);
  });
});
