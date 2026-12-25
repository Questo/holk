import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  assignPath,
  DuplicateRuleError,
  UnknownProjectError,
} from "./assign.js";
import { ConfigInvalidError } from "./config.js";
import { createProjectMapper, createRootSaver } from "./projects.js";
import { openStore } from "./store.js";

const hasGit = spawnSync("git", ["--version"]).status === 0;
if (!hasGit) console.warn("skipped: git not found, worktree tests need git");
const dir = realpathSync(mkdtempSync(join(tmpdir(), "holk-assign-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function makeRepoWithWorktree() {
  const root = mkdtempSync(join(dir, "w-"));
  const repo = join(root, "repo");
  const wt = join(root, "wt");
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

const base = {
  port: 1234,
  clients: [{ id: "c", name: "C" }],
  projects: [
    { id: "p1", clientId: "c", name: "One" },
    { id: "p2", clientId: "c", name: "Two", paths: [{ path: "/taken/" }] },
  ],
};
const store = {
  getRoot: (_: string): string | null => null,
  setRoot: () => {},
};

function configFile(content: string = JSON.stringify(base)) {
  const file = join(mkdtempSync(join(dir, "c-")), "config.json");
  writeFileSync(file, content);
  return file;
}
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

describe("assignPath", () => {
  it.skipIf(!hasGit)(
    "saves the root of a worktree when the main repository is already a rule",
    async () => {
      const { repo, wt } = makeRepoWithWorktree();
      const db = openStore(join(mkdtempSync(join(dir, "db-")), "d.db"));
      const file = configFile();
      await assignPath(file, db, repo, "p1");
      const before = readFileSync(file, "utf8");
      await expect(assignPath(file, db, wt, "p1")).rejects.toThrow(
        DuplicateRuleError,
      );
      expect(db.getRoot(wt)).toBe(repo);
      expect(readFileSync(file, "utf8")).toBe(before);
    },
  );

  it.skipIf(!hasGit)("writes no rule when saving the root fails", async () => {
    const { wt } = makeRepoWithWorktree();
    const file = configFile();
    const before = readFileSync(file, "utf8");
    const broken = {
      ...store,
      setRoot: () => {
        throw new Error("db");
      },
    };
    await expect(assignPath(file, broken, wt, "p1")).rejects.toThrow("db");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("returns the stored path and the new config", async () => {
    const result = await assignPath(configFile(), store, "/no/repo", "p1");
    expect(result.path).toBe("/no/repo");
    expect(result.config.projects[0]?.paths).toEqual([{ path: "/no/repo" }]);
  });

  it.skipIf(!hasGit)(
    "stores the main repository root of a git worktree",
    async () => {
      const { repo, wt } = makeRepoWithWorktree();
      const stored = { ...store, getRoot: () => "/from/store" };
      const result = await assignPath(configFile(), stored, wt, "p1");
      expect(result.path).toBe(repo);
    },
  );

  it.skipIf(!hasGit)(
    "stores the saved root of a deleted worktree",
    async () => {
      const { repo, wt } = makeRepoWithWorktree();
      const db = openStore(join(mkdtempSync(join(dir, "db-")), "d.db"));
      await createRootSaver(db)(wt);
      rmSync(wt, { recursive: true });
      const result = await assignPath(configFile(), db, wt, "p1");
      expect(result.path).toBe(repo);
    },
  );

  it("ignores a trailing slash in the saved root lookup and the stored path", async () => {
    const saved = {
      ...store,
      getRoot: (p: string) => (p === "/gone/wt" ? "/gone/repo" : null),
    };
    expect(
      (await assignPath(configFile(), saved, "/gone/wt//", "p1")).path,
    ).toBe("/gone/repo");
    expect(
      (await assignPath(configFile(), store, "/no/repo/", "p1")).path,
    ).toBe("/no/repo");
  });

  it("keeps / as /", async () => {
    expect((await assignPath(configFile(), store, "/", "p1")).path).toBe("/");
  });

  it("stores // as / and does not count an empty rule as /", async () => {
    const file = configFile(
      JSON.stringify({
        ...base,
        projects: [{ ...base.projects[0], paths: [{ path: "" }] }],
      }),
    );
    expect((await assignPath(file, store, "//", "p1")).path).toBe("/");
  });

  it.skipIf(!hasGit)(
    "saves the git root, so the mapper assigns the worktree",
    async () => {
      const { wt } = makeRepoWithWorktree();
      const db = openStore(join(mkdtempSync(join(dir, "db-")), "d.db"));
      db.setRoot(wt, "/old/root");
      const { config } = await assignPath(configFile(), db, `${wt}/`, "p1");
      expect(createProjectMapper(config, db.getRoot)(wt)?.projectId).toBe("p1");
    },
  );

  it.skipIf(!hasGit)("saves no root when the assign fails", async () => {
    const { wt } = makeRepoWithWorktree();
    const db = openStore(join(mkdtempSync(join(dir, "db-")), "d.db"));
    await expect(assignPath(configFile(), db, wt, "nope")).rejects.toThrow(
      UnknownProjectError,
    );
    expect(db.getRoot(wt)).toBeNull();
  });

  it("appends the rule and keeps the other content", async () => {
    const file = configFile();
    await assignPath(file, store, "/new", "p2");
    expect(read(file)).toEqual({
      ...base,
      activeGapMinutes: 5,
      logLevel: "info",
      mascot: true,
      prices: {},
      ignoredPaths: [],
      projects: [
        base.projects[0],
        { ...base.projects[1], paths: [{ path: "/taken/" }, { path: "/new" }] },
      ],
    });
  });

  it("gives UnknownProjectError and writes nothing", async () => {
    const file = configFile();
    const before = readFileSync(file, "utf8");
    await expect(assignPath(file, store, "/new", "nope")).rejects.toThrow(
      UnknownProjectError,
    );
    expect(readFileSync(file, "utf8")).toBe(before);

    const missing = join(mkdtempSync(join(dir, "m-")), "config.json");
    await expect(assignPath(missing, store, "/new", "p1")).rejects.toThrow(
      UnknownProjectError,
    );
    expect(existsSync(missing)).toBe(false);
  });

  it("gives DuplicateRuleError for a rule in any project and writes nothing", async () => {
    const file = configFile();
    const before = readFileSync(file, "utf8");
    for (const [path, projectId] of [
      ["/taken", "p1"],
      ["/taken/", "p2"],
    ] as const) {
      await expect(assignPath(file, store, path, projectId)).rejects.toThrow(
        DuplicateRuleError,
      );
    }
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("allows a path nested under another rule", async () => {
    const result = await assignPath(configFile(), store, "/taken/sub", "p1");
    expect(result.path).toBe("/taken/sub");
  });

  it("adds one rule for two calls at the same time", async () => {
    const file = configFile();
    const [a, b] = await Promise.allSettled([
      assignPath(file, store, "/same", "p1"),
      assignPath(file, store, "/same/", "p2"),
    ]);
    expect([a.status, b.status].sort()).toEqual(["fulfilled", "rejected"]);
    const failed = a.status === "rejected" ? a : (b as PromiseRejectedResult);
    expect(failed.reason).toBeInstanceOf(DuplicateRuleError);
    const rules = read(file).projects.flatMap(
      (p: { paths?: { path: string }[] }) => p.paths ?? [],
    );
    expect(rules).toEqual(
      expect.arrayContaining([{ path: "/same" }, { path: "/taken/" }]),
    );
    expect(rules).toHaveLength(2);
  });

  const connection = (id: string, organization: string) => ({
    id,
    provider: "azure-devops",
    organization,
  });
  const withConnections = {
    ...base,
    clients: [
      { id: "other", name: "O", connections: [connection("o1", "theirs")] },
      {
        id: "c",
        name: "C",
        connections: [
          connection("n0", "else"),
          connection("n1", "ACME"),
          connection("n2", "acme"),
        ],
      },
    ],
  };
  function makeRepoWithOrigin(url?: string) {
    const repo = mkdtempSync(join(dir, "r-"));
    execFileSync("git", ["-C", repo, "init", "-q"]);
    if (url) execFileSync("git", ["-C", repo, "remote", "add", "origin", url]);
    return repo;
  }

  it.skipIf(!hasGit)(
    "stores the first connection of the client that matches the organization",
    async () => {
      const path = makeRepoWithOrigin("git@ssh.dev.azure.com:v3/Acme/P/R");
      const file = configFile(JSON.stringify(withConnections));
      const result = await assignPath(file, store, path, "p1");
      const rule = { connectionId: "n1", repo: "P/R" };
      expect(result).toMatchObject({
        ...rule,
        remote: {
          host: "ssh.dev.azure.com",
          organization: "Acme",
          repo: "P/R",
        },
      });
      expect(read(file).projects[0].paths).toEqual([{ path, ...rule }]);
    },
  );

  it.skipIf(!hasGit).each([
    ["no remote", undefined],
    ["another host", "https://github.com/acme/r.git"],
    ["an unknown organization", "https://dev.azure.com/nobody/P/_git/R"],
    ["another client's organization", "https://dev.azure.com/theirs/P/_git/R"],
    ["a repo the config rejects", "git@ssh.dev.azure.com:v3/acme/P/.."],
  ])("stores a path-only rule for %s", async (_, url) => {
    const path = makeRepoWithOrigin(url);
    const file = configFile(JSON.stringify(withConnections));
    const result = await assignPath(file, store, path, "p1");
    expect(result).toMatchObject({ connectionId: null, repo: null });
    expect(read(file).projects[0].paths).toEqual([{ path }]);
  });

  it("stores a path-only rule for a folder that does not exist", async () => {
    const result = await assignPath(configFile(), store, "/no/repo", "p1");
    expect(result).toMatchObject({
      connectionId: null,
      repo: null,
      remote: null,
    });
  });

  it("gives ConfigInvalidError and leaves an invalid file unchanged", async () => {
    const file = configFile("{ not json");
    await expect(assignPath(file, store, "/new", "p1")).rejects.toThrow(
      ConfigInvalidError,
    );
    expect(readFileSync(file, "utf8")).toBe("{ not json");
  });
});
