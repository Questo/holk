import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Config } from "./config.js";
import { readFolder } from "./folder.js";
import { createLogger } from "./log.js";
import { gitEnv } from "./projects.js";
import { startServer } from "./server.js";
import type { Store } from "./store.js";

// tests/setup.ts gives a temp HOME and no XDG_CONFIG_HOME. This also skips /etc/gitconfig,
// in the daemon's git too, which gets no GIT_* from process.env.
const noSystem = vi.hoisted(() => ({ GIT_CONFIG_NOSYSTEM: "1" }));
vi.mock("node:child_process", async (orig) => {
  const mod = await orig<typeof import("node:child_process")>();
  const execFile = vi.fn(
    (
      file: string,
      args: string[],
      options: import("node:child_process").ExecFileOptions,
      done: (err: Error | null, stdout: string | Buffer) => void,
    ) =>
      mod.execFile(
        file,
        args,
        { ...options, env: { ...options.env, ...noSystem } },
        done,
      ),
  );
  return { ...mod, execFile };
});

const hasGit = spawnSync("git", ["--version"]).status === 0;
if (!hasGit) console.warn("skipped: git not found, folder tests need git");
const dir = realpathSync(mkdtempSync(join(tmpdir(), "holk-folder-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const noRoots = { getRoot: (_: string): string | null => null };

const testEnv = () => ({ ...gitEnv(), ...noSystem });

function git(repo: string, ...a: string[]) {
  execFileSync("git", ["-C", repo, ...a], { stdio: "ignore", env: testEnv() });
}

function makeRepo(origin?: string) {
  const repo = mkdtempSync(join(dir, "r-"));
  git(repo, "init", "-q");
  if (origin !== undefined) git(repo, "config", "remote.origin.url", origin);
  return repo;
}

describe.skipIf(!hasGit)("test isolation", () => {
  it("keeps the git() helper out of an inherited GIT_DIR", () => {
    const victim = makeRepo("https://example.org/keep");
    vi.stubEnv("GIT_DIR", join(victim, ".git"));
    makeRepo("https://example.org/other");
    vi.unstubAllEnvs();
    expect(readFileSync(join(victim, ".git", "config"), "utf8")).toContain(
      "https://example.org/keep",
    );
  });

  it("reads no user or system git config", async () => {
    const repo = makeRepo();
    const args = ["-C", repo, "config", "--list", "--show-origin"];
    const origins = (out: string) =>
      new Set(
        out
          .trim()
          .split("\n")
          .map((l) => l.split("\t")[0]),
      );
    const helper = execFileSync("git", args, { env: testEnv() });
    const daemon = await new Promise<string>((resolve) =>
      execFile("git", args, { env: gitEnv() }, (_, out) => resolve(`${out}`)),
    );
    expect(origins(`${helper}`)).toEqual(new Set(["file:.git/config"]));
    expect(origins(daemon)).toEqual(new Set(["file:.git/config"]));
  });
});

const ado = (host: string, repo = "My Project/Api Repo") => ({
  host,
  organization: "acme",
  repo,
});

describe.skipIf(!hasGit)("readFolder remote", () => {
  const remoteOf = async (url: string) =>
    (await readFolder(makeRepo(url), noRoots)).remote;

  it.each([
    [
      "https://dev.azure.com/acme/My%20Project/_git/Api%20Repo",
      ado("dev.azure.com"),
    ],
    [
      "https://acme@dev.azure.com/acme/My%20Project/_git/Api%20Repo",
      ado("dev.azure.com"),
    ],
    ["https://dev.azure.com/acme/_git/Api", ado("dev.azure.com", "Api/Api")],
    [
      "git@ssh.dev.azure.com:v3/acme/My%20Project/Api%20Repo",
      ado("ssh.dev.azure.com"),
    ],
    [
      "ssh://git@ssh.dev.azure.com:22/v3/acme/My%20Project/Api%20Repo",
      ado("ssh.dev.azure.com"),
    ],
    [
      "https://acme.visualstudio.com/My%20Project/_git/Api%20Repo",
      ado("acme.visualstudio.com"),
    ],
    [
      "https://Acme.VisualStudio.com/DefaultCollection/My%20Project/_git/Api%20Repo",
      { ...ado("acme.visualstudio.com"), organization: "acme" },
    ],
    [
      "https://acme.visualstudio.com/DefaultCollection/_git/Api",
      ado("acme.visualstudio.com", "Api/Api"),
    ],
    [
      "acme@vs-ssh.visualstudio.com:v3/acme/My%20Project/Api%20Repo",
      ado("vs-ssh.visualstudio.com"),
    ],
    [
      "ssh://acme@vs-ssh.visualstudio.com/v3/acme/My%20Project/Api%20Repo",
      ado("vs-ssh.visualstudio.com"),
    ],
    ["https://github.com/o/r.git", { host: "github.com" }],
    ["git@GitHub.com:o/r.git", { host: "github.com" }],
    ["ssh://git@example.org:2222/r.git", { host: "example.org" }],
  ])("reads %s", async (url, remote) => {
    expect(await remoteOf(url)).toEqual(remote);
  });
});

const logged: string[] = [];
const writes = vi.fn(async () => "");
let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  server = await startServer({
    port: 0,
    version: "1",
    onShutdown: () => {},
    log: createLogger("debug", (line) => logged.push(line)),
    store: { ...noRoots, setRoot: writes } as unknown as Store,
    getConfig: () => ({}) as Config,
    tokenStates: new Map(),
    failedRepos: () => [],
    onHook: writes,
    onHookSent: writes,
    // Never called: /api/folder does not assign.
    onAssign: writes as never,
    onSave: writes,
    onDelete: writes,
    onIgnore: writes,
  });
});
afterAll(() => server.close());

async function post(body: string, method = "POST") {
  const res = await fetch(`http://127.0.0.1:${server.port}/api/folder`, {
    method,
    body: method === "GET" ? undefined : body,
  });
  return { status: res.status, text: await res.text() };
}
const postPath = (path: string) => post(JSON.stringify({ path }));

describe.skipIf(!hasGit)("POST /api/folder", () => {
  it("answers 200 with path, exists and remote and writes nothing", async () => {
    const repo = makeRepo("https://dev.azure.com/acme/p/_git/r");
    const res = await postPath(`${repo}/x/..`);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({
      path: repo,
      exists: true,
      remote: ado("dev.azure.com", "p/r"),
    });
    expect(writes).not.toHaveBeenCalled();
  });

  it.each([
    ["~/x", "x"],
    ["~", ""],
  ])("answers %s as for the home folder", async (short, rest) => {
    // Inside the test: each test gets its own HOME.
    const full = join(homedir(), rest);
    const res = await postPath(short);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual(
      JSON.parse((await postPath(full)).text),
    );
    expect(isAbsolute(JSON.parse(res.text).path)).toBe(true);
  });

  it("answers remote null when there is nothing to read", async () => {
    const plain = mkdtempSync(join(dir, "plain-"));
    const broken = makeRepo("https://github.com/o/r");
    writeFileSync(join(broken, ".git", "config"), "[broken");
    for (const path of [join(dir, "nope"), plain, makeRepo(), broken]) {
      const res = await postPath(path);
      expect(res.status).toBe(200);
      expect(JSON.parse(res.text).remote).toBeNull();
    }
    expect(JSON.parse((await postPath(join(dir, "nope"))).text).exists).toBe(
      false,
    );
  });

  it.each([
    "",
    "/srv/git/repo.git",
    "../repo",
    "file:///srv/repo.git",
    "C:/repos/x",
    "ext::sh -c true",
    "https://user:pa/ss@dev.azure.com/acme/p/_git/r",
    "https://dev.azure.com/acme/p/_git/bad%zz",
    "https://dev.azure.com/acme/p/_git/a%2Fb",
    "https://dev.azure.com/acme/p/r",
    "https://dev.azure.com/ac%20me/p/_git/r",
    "https://dev.azure.com/acme/p/_git/r/extra",
    "git@ssh.dev.azure.com:acme/p/r",
    "git@ssh.dev.azure.com:v3/acme/p",
  ])("answers remote null for the URL %j", async (url) => {
    const res = await postPath(makeRepo(url));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text).remote).toBeNull();
  });

  it.each([
    "https://user:s3cret@dev.azure.com/acme/p/_git/r",
    "https://user:s3cret@github.com/o/r",
    "https://user:s3cret@dev.azure.com/acme/broken",
    "https://user:s3cret@[bad",
    "user:s3cret@github.com:o/r",
    "token:pa/s3cret@github.com:o/r",
    "user:pa@s3cret/x@github.com:o/r",
    "https://token:1/s3cret@github.com/o/r",
    "https://token:12#s3cret@github.com/o/r",
    "https://token:12?s3cret@github.com/o/r",
  ])("never returns or logs the URL %s", async (url) => {
    const res = await postPath(makeRepo(url));
    expect(res.status).toBe(200);
    expect(res.text + logged.join()).not.toMatch(/s3cret|_git|user|token/);
  });

  it.each([
    "{",
    "[]",
    "null",
    "{}",
    '{"path":""}',
    '{"path":"rel"}',
    '{"path":"~name/x"}',
    '{"path":1}',
  ])("answers 400 for %s", async (body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(JSON.parse(res.text)).toEqual({ error: expect.any(String) });
  });

  it("answers 405 for another method", async () => {
    expect((await post("", "GET")).status).toBe(405);
  });

  it("answers 413 for a body over 64 KB", async () => {
    expect((await postPath(`/${"a".repeat(64 * 1024)}`)).status).toBe(413);
  });

  it("runs git without GIT_* variables and with a timeout", async () => {
    const repo = makeRepo("https://github.com/o/r");
    const other = makeRepo("https://example.org/o/r");
    vi.mocked(execFile).mockClear();
    vi.stubEnv("GIT_DIR", join(other, ".git"));
    try {
      expect(JSON.parse((await postPath(repo)).text).remote).toEqual({
        host: "github.com",
      });
    } finally {
      vi.unstubAllEnvs();
    }
    const calls = vi.mocked(execFile).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      const options = call[2] as { timeout: number; env: NodeJS.ProcessEnv };
      expect(options.timeout).toBeGreaterThan(0);
      expect(Object.keys(options.env)).not.toContain("GIT_DIR");
    }
  });
});

describe.skipIf(!hasGit)("readFolder path and exists", () => {
  it("returns the main repository root for a worktree subfolder", async () => {
    const repo = makeRepo();
    git(
      repo,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "i",
    );
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", wt);
    mkdirSync(join(wt, "sub"));
    expect(await readFolder(`${wt}//sub/`, noRoots)).toMatchObject({
      path: repo,
      exists: true,
    });
  });

  it("uses the saved root, else the path, for a missing folder or a file", async () => {
    const gone = join(dir, "gone");
    expect(await readFolder(`${gone}/`, noRoots)).toEqual({
      path: gone,
      exists: false,
      remote: null,
    });
    const saved = { getRoot: () => "/saved/root" };
    expect(await readFolder(gone, saved)).toEqual({
      path: "/saved/root",
      exists: false,
      remote: null,
    });
    const file = join(dir, "file");
    writeFileSync(file, "x");
    expect(await readFolder(file, noRoots)).toMatchObject({ exists: false });
  });
});
