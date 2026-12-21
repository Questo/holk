import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  createProjectMapper,
  createRootSaver,
  mainRepoRoot,
} from "./projects.js";
import { openStore } from "./store.js";

const hasGit = spawnSync("git", ["--version"]).status === 0;
if (!hasGit) console.warn("skipped: git not found, worktree tests need git");
const dir = realpathSync(mkdtempSync(join(tmpdir(), "holk-projects-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function makeRepoWithWorktree() {
  const base = mkdtempSync(join(dir, "w-"));
  const repo = join(base, "repo");
  const wt = join(base, "wt");
  mkdirSync(repo);
  const git = (...a: string[]) =>
    execFileSync("git", ["-C", repo, ...a], { stdio: "ignore" });
  git("init", "-q");
  writeFileSync(join(repo, "f"), "x");
  git("add", "f");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "i");
  git("worktree", "add", "-q", wt);
  return { repo, wt };
}

const config = {
  projects: [
    { id: "p1", clientId: "c1", name: "A", paths: [{ path: "/a/b/" }] },
    { id: "p2", clientId: "c2", name: "B", paths: [{ path: "/a/b/c" }] },
    { id: "p3", clientId: "c3", name: "C", paths: [{ path: "/x" }] },
  ],
};
const none = () => null;

describe("mainRepoRoot", () => {
  it("gives null for a missing folder and never throws", async () => {
    expect(await mainRepoRoot(join(dir, "nope"))).toBeNull();
  });
  it("gives null outside a repository", async () => {
    expect(await mainRepoRoot(dir)).toBeNull();
  });
  it.skipIf(!hasGit)(
    "gives the main root from a worktree (skipped: git not found)",
    async () => {
      const { repo, wt } = makeRepoWithWorktree();
      expect(await mainRepoRoot(wt)).toBe(repo);
      expect(await mainRepoRoot(repo)).toBe(repo);
    },
  );
});

describe("mainRepoRoot edge cases", () => {
  it.skipIf(!hasGit)("ignores inherited GIT_ variables", async () => {
    const a = makeRepoWithWorktree().repo;
    const b = makeRepoWithWorktree().repo;
    process.env.GIT_DIR = join(a, ".git");
    try {
      expect(await mainRepoRoot(b)).toBe(b);
    } finally {
      delete process.env.GIT_DIR;
    }
  });
  it("gives null for an empty or relative path", async () => {
    expect(await mainRepoRoot("")).toBeNull();
    expect(await mainRepoRoot(".")).toBeNull();
  });
  it.skipIf(!hasGit)(
    "works with a git that rejects -z (older than 2.36)",
    async () => {
      const real = spawnSync("sh", ["-c", "command -v git"])
        .stdout.toString()
        .trim();
      const bin = mkdtempSync(join(dir, "bin-"));
      const fake = join(bin, "git");
      writeFileSync(
        fake,
        `#!/bin/sh\nfor a; do [ "$a" = "-z" ] && exit 129; done\nexec ${real} "$@"\n`,
      );
      chmodSync(fake, 0o755);
      const { repo } = makeRepoWithWorktree();
      const oldPath = process.env.PATH;
      process.env.PATH = `${bin}:${oldPath}`;
      try {
        expect(await mainRepoRoot(repo)).toBe(repo);
      } finally {
        process.env.PATH = oldPath;
      }
    },
  );
});

describe("createRootSaver", () => {
  it("skips a relative path and treats a trailing slash as the same path", async () => {
    const store = openStore(join(dir, "d.db"));
    const lookup = vi.fn(async () => "/r");
    const save = createRootSaver(store, lookup);
    await save("rel");
    await save("");
    expect(lookup).not.toHaveBeenCalled();
    await save("/w/");
    await save("/w");
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(store.getRoot("/w")).toBe("/r");
  });
  it("never rejects and retries after setRoot throws", async () => {
    let fail = true;
    const store = {
      setRoot: vi.fn(() => {
        if (fail) throw new Error("db");
      }),
    };
    const lookup = vi.fn(async () => "/r");
    const save = createRootSaver(store, lookup);
    await expect(save("/p")).resolves.toBeUndefined();
    fail = false;
    await save("/p");
    expect(store.setRoot).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("runs git once per path, also in parallel, and saves the root", async () => {
    const store = openStore(join(dir, "a.db"));
    const lookup = vi.fn(async () => "/r");
    const save = createRootSaver(store, lookup);
    await Promise.all([save("/p"), save("/p")]);
    await save("/p");
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(store.getRoot("/p")).toBe("/r");
    await save("/q");
    expect(lookup).toHaveBeenCalledTimes(2);
  });
  it("keeps the saved row on failure", async () => {
    const store = openStore(join(dir, "b.db"));
    store.setRoot("/p", "/old");
    await createRootSaver(store, async () => null)("/p");
    expect(store.getRoot("/p")).toBe("/old");
  });
});

describe("createProjectMapper", () => {
  const map = createProjectMapper(config, none);
  it("matches whole folders only, longest wins", () => {
    expect(map("/a/b/c/d")).toEqual({ projectId: "p2", clientId: "c2" });
    expect(map("/a/b/z")).toEqual({ projectId: "p1", clientId: "c1" });
    expect(map("/a/b")).toEqual({ projectId: "p1", clientId: "c1" });
    expect(map("/a/bc")).toBeNull();
  });
  it("ignores trailing slashes in the cwd", () => {
    expect(map("/a/b/c/")).toEqual({ projectId: "p2", clientId: "c2" });
  });
  it("gives null with no matching rule", () => {
    expect(map("/zzz")).toBeNull();
  });
  it("matches on the saved root", () => {
    const m = createProjectMapper(config, (c) => (c === "/w" ? "/x/r/" : null));
    expect(m("/w")).toEqual({ projectId: "p3", clientId: "c3" });
  });
  it("finds the saved root for a cwd with a trailing slash", () => {
    const m = createProjectMapper(config, (c) => (c === "/w" ? "/x/r" : null));
    expect(m("/w/")).toEqual({ projectId: "p3", clientId: "c3" });
  });
  it("skips empty and relative rules", () => {
    const m = createProjectMapper(
      {
        projects: [
          {
            id: "e",
            clientId: "c",
            name: "E",
            paths: [{ path: "" }, { path: "rel" }],
          },
        ],
      },
      none,
    );
    expect(m("/anything")).toBeNull();
    expect(m("rel/x")).toBeNull();
  });
  // A quadratic trim takes several seconds here; a linear one a few milliseconds.
  it("trims a cwd with a long inner run of slashes in linear time", () => {
    const start = performance.now();
    expect(map(`/a/b${"/".repeat(100_000)}x`)).toEqual({
      projectId: "p1",
      clientId: "c1",
    });
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it("trims trailing slashes of the root and of an empty cwd", () => {
    expect(map("/a/b///")).toEqual({ projectId: "p1", clientId: "c1" });
    expect(map("/")).toBeNull();
    expect(map("")).toBeNull();
  });
  it("matches on the cwd only without a saved root", () => {
    expect(createProjectMapper(config, none)("/w")).toBeNull();
  });
  it.skipIf(!hasGit)(
    "keeps the project after the worktree is deleted and the daemon restarts",
    async () => {
      const { repo, wt } = makeRepoWithWorktree();
      const db = join(dir, "c.db");
      await createRootSaver(openStore(db))(wt);
      rmSync(wt, { recursive: true });
      const store = openStore(db);
      const m = createProjectMapper(
        {
          projects: [
            { id: "p", clientId: "c", name: "P", paths: [{ path: repo }] },
          ],
        },
        (c) => store.getRoot(c),
      );
      expect(m(wt)).toEqual({ projectId: "p", clientId: "c" });
    },
  );
});
