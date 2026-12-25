import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  ConfigChangeError,
  ConfigInvalidError,
  loadConfig,
  updateConfig,
} from "./config.js";
import type { Config } from "./index.js";

// A nearly full disk: writeSync stores only part of the text and does not throw.
const disk = vi.hoisted(() => ({ shortWrite: false }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    writeSync: (fd: number, text: string) =>
      fs.writeSync(fd, disk.shortWrite ? text.slice(0, 5) : text),
  };
});

const dir = mkdtempSync(join(tmpdir(), "holk-config-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
function write(content: unknown): string {
  const file = join(dir, `config-${n++}.json`);
  writeFileSync(
    file,
    typeof content === "string" ? content : JSON.stringify(content),
  );
  return file;
}

const client = { id: "c1", name: "Client" };
const project = { id: "p1", clientId: "c1", name: "Project" };
const conn = { id: "k", provider: "azure-devops", organization: "My-org1" };
const withConn = (o: object) => ({
  clients: [{ ...client, connections: [{ ...conn, ...o }] }],
});
const withRepo = (repo: string) => ({
  clients: [client],
  projects: [{ ...project, paths: [{ path: "/a", repo }] }],
});

describe("loadConfig", () => {
  it("returns defaults for a missing file", () => {
    expect(loadConfig(join(dir, "missing.json"))).toEqual({
      port: 24655,
      logLevel: "info",
      activeGapMinutes: 5,
      mascot: true,
      clients: [],
      projects: [],
      prices: {},
      ignoredPaths: [],
    });
  });

  it("loads a config without ignoredPaths with an empty list", () => {
    expect(loadConfig(write({ port: 3000 })).ignoredPaths).toEqual([]);
  });

  const inProject = (path: string, ignored: string) => ({
    clients: [client],
    projects: [{ ...project, paths: [{ path }] }],
    ignoredPaths: [ignored],
  });
  it.each<[string, unknown]>([
    ["a text", { ignoredPaths: "/a" }],
    ["null", { ignoredPaths: null }],
    ["a list with a number", { ignoredPaths: ["/a", 1] }],
    ["a project path", inProject("/a", "/a")],
    ["a project path with other slashes", inProject("/a/", "/a//")],
    ["the root in a project", inProject("/", "//")],
  ])("refuses ignoredPaths that is %s", (_n, content) => {
    expect(() => loadConfig(write(content))).toThrow(ConfigInvalidError);
  });

  it("lets an ignored path and a project path be inside each other", () => {
    for (const content of [
      inProject("/a", "/a/b"),
      inProject("/a/b", "/a"),
      // The daemon ignores both entries, so they are not the same folder.
      inProject("~/a", "~/a"),
    ]) {
      expect(() => loadConfig(write(content))).not.toThrow();
    }
  });

  it("lets a valid file override defaults", () => {
    const input = {
      port: 3000,
      logLevel: "debug",
      activeGapMinutes: 10,
      mascot: false,
      prices: { m: { input: 1, output: 2, cacheWrite: 3, cacheRead: 4 } },
      clients: [
        { ...client, color: "#fff", ticketRegex: "X-\\d+", connections: [] },
      ],
      projects: [
        {
          ...project,
          paths: [{ path: "/a", connectionId: "k", repo: "My Project/r" }],
        },
      ],
      ignoredPaths: ["/ignored"],
    };
    expect(loadConfig(write(input))).toEqual(input);
  });

  it("accepts connections and paths with only the required fields", () => {
    const input = {
      clients: [{ ...client, connections: [conn] }],
      projects: [{ ...project, paths: [{ path: "/a" }] }],
    };
    expect(loadConfig(write(input))).toEqual({
      ...loadConfig(write({})),
      ...input,
    });
  });

  it("keeps defaults for keys the file omits", () => {
    const cfg = loadConfig(write({ port: 3000 }));
    expect(cfg.port).toBe(3000);
    expect(cfg.logLevel).toBe("info");
  });

  it("throws on bad JSON, naming the file and the problem", () => {
    const file = write("{ nope");
    expect(() => loadConfig(file)).toThrow(
      new RegExp(`${file}.*(JSON|Unexpected|Expected)`, "s"),
    );
  });

  it.each([
    ["port", { port: 0 }],
    ["port", { port: 70000 }],
    ["port", { port: 1.5 }],
    ["logLevel", { logLevel: "loud" }],
    ["activeGapMinutes", { activeGapMinutes: "5" }],
    ["mascot", { mascot: "yes" }],
    [
      "prices.m.input",
      { prices: { m: { input: "1", output: 2, cacheWrite: 3, cacheRead: 4 } } },
    ],
    [
      "prices.m.cacheRead",
      { prices: { m: { input: 1, output: 2, cacheWrite: 3 } } },
    ],
    ["clients[0].name", { clients: [{ id: "c1" }] }],
    ["projects[0].clientId", { projects: [{ ...project, clientId: "nope" }] }],
    [
      "projects[0].name",
      { projects: [{ id: "p1", clientId: "c1", name: 5 }], clients: [client] },
    ],
    ["clients", { clients: {} }],
    ["clients[0].ticketRegex", { clients: [{ ...client, ticketRegex: "(" }] }],
    [
      "projects[0].ticketRegex",
      { clients: [client], projects: [{ ...project, ticketRegex: "[" }] },
    ],
    ["colour", { colour: "red" }],
    [
      "prices.m.output",
      { prices: { m: { input: 1, output: -1, cacheWrite: 3, cacheRead: 4 } } },
    ],
    ["activeGapMinutes", { activeGapMinutes: 0 }],
    ["activeGapMinutes", { activeGapMinutes: -1 }],
    [
      "projects[0].pollSeconds",
      { clients: [client], projects: [{ ...project, pollSeconds: 0 }] },
    ],
    [
      "projects[0].pollSeconds",
      { clients: [client], projects: [{ ...project, pollSeconds: -5 }] },
    ],
    ["clients[1].id", { clients: [client, client] }],
    ["projects[1].id", { clients: [client], projects: [project, project] }],
    [
      "clients[0].connections[0].id",
      { clients: [{ ...client, connections: [{}] }] },
    ],
    [
      "clients[0].connections[0].provider",
      { clients: [{ ...client, connections: [{ id: "k", provider: 1 }] }] },
    ],
    [
      "projects[0].paths[0].path",
      { clients: [client], projects: [{ ...project, paths: [{}] }] },
    ],
    [
      "projects[0].paths[0].repo",
      {
        clients: [client],
        projects: [{ ...project, paths: [{ path: "/a", repo: 1 }] }],
      },
    ],
  ])("throws on a bad value, naming the file and %s", (key, input) => {
    const file = write(input);
    expect(() => loadConfig(file)).toThrow(file);
    expect(() => loadConfig(file)).toThrow(key);
  });

  it.each([
    ["provider", { provider: undefined }],
    ["provider", { provider: "github" }],
    ["organization", { organization: undefined }],
    ["organization", { organization: "" }],
    ["organization", { organization: "a/b" }],
    ["organization", { organization: "a.b" }],
    ["organization", { organization: "a b" }],
    ["organization", { organization: "org\n" }],
  ])("rejects a bad connection %s: %j", (key, change) => {
    const file = write(withConn(change));
    expect(() => loadConfig(file)).toThrow(ConfigInvalidError);
    expect(() => loadConfig(file)).toThrow(`clients[0].connections[0].${key}`);
  });

  it.each([
    ["in one client", [{ ...client, connections: [conn, conn] }]],
    [
      "in two clients",
      [
        { ...client, connections: [conn] },
        { ...client, id: "c2", connections: [conn] },
      ],
    ],
  ])("rejects a connection id used twice %s", (_n, clients) => {
    const file = write({ clients });
    expect(() => loadConfig(file)).toThrow(ConfigInvalidError);
    expect(() => loadConfig(file)).toThrow(/connections\[\d\]\.id .*: k/);
  });

  it.each([
    "",
    "r",
    "p/",
    "/r",
    "/",
    "p/r/x",
    "./r",
    "p/.",
    "../r",
    "p/..",
    "../..",
    " /r",
    "p/ ",
    "p/ .. ",
  ])("rejects the repo %j", (repo) => {
    const file = write(withRepo(repo));
    expect(() => loadConfig(file)).toThrow(ConfigInvalidError);
    expect(() => loadConfig(file)).toThrow("projects[0].paths[0].repo");
  });

  it("loads an unknown connectionId and a path listed twice", () => {
    const rule = { path: "/a", connectionId: "nope" };
    const input = {
      clients: [client],
      projects: [{ ...project, paths: [rule, rule] }],
    };
    expect(loadConfig(write(input)).projects).toEqual(input.projects);
  });

  it("accepts a price of 0", () => {
    const prices = { m: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 } };
    expect(loadConfig(write({ prices })).prices).toEqual(prices);
  });

  it("reads a file that starts with a BOM", () => {
    expect(loadConfig(write('\uFEFF{"port": 3000}')).port).toBe(3000);
  });

  it("does not share mutable defaults between calls", () => {
    const a = loadConfig(join(dir, "missing.json"));
    a.clients.push({ id: "x", name: "x" });
    a.prices.m = { input: 1, output: 1, cacheWrite: 1, cacheRead: 1 };
    const b = loadConfig(join(dir, "missing.json"));
    expect(b.clients).toEqual([]);
    expect(b.prices).toEqual({});
    expect(loadConfig(write({})).clients).toEqual([]);
  });

  it("names the id of a duplicate", () => {
    expect(() => loadConfig(write({ clients: [client, client] }))).toThrow(
      "c1",
    );
  });

  it("throws Cannot read config for a read error that is not a missing file", () => {
    expect(() => loadConfig(dir)).toThrow(
      new RegExp(`Cannot read config ${dir}`),
    );
  });

  it("returns a value of the exported Config type", () => {
    const cfg: Config = loadConfig(join(dir, "missing.json"));
    expect(cfg.port).toBe(24655);
  });

  it("does not change the file", () => {
    const file = write({ port: 3000 });
    const before = readFileSync(file, "utf8");
    loadConfig(file);
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});

describe("updateConfig", () => {
  it("re-reads the file, applies the change, writes and returns it", async () => {
    const file = write({ port: 3000 });
    writeFileSync(file, JSON.stringify({ port: 4000 }));
    const seen: number[] = [];
    const result = await updateConfig(file, (c) => {
      seen.push(c.port);
      return { ...c, mascot: false };
    });
    expect(seen).toEqual([4000]);
    expect(result.mascot).toBe(false);
    const text = readFileSync(file, "utf8");
    expect(text).toBe(`${JSON.stringify(result, null, 2)}\n`);
  });

  it("creates the file and folder when missing, starting from defaults", async () => {
    const file = join(dir, "new", "sub", "config.json");
    const result = await updateConfig(file, (c) => ({ ...c, port: 5000 }));
    expect(result.activeGapMinutes).toBe(5);
    expect(loadConfig(file).port).toBe(5000);
  });

  it("throws on a bad result, leaves the file and leaves no temp file", async () => {
    const file = write({ port: 3000 });
    const before = readFileSync(file, "utf8");
    await expect(
      updateConfig(file, (c) => ({ ...c, port: 0 })),
    ).rejects.toThrow("port");
    await expect(
      updateConfig(file, (c) => ({ ...c, port: 0 })),
    ).rejects.toBeInstanceOf(ConfigChangeError);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it.each([
    ["connection", withConn({ organization: "a/b" })],
    ["duplicate id", { clients: [{ ...client, connections: [conn, conn] }] }],
    ["repo", withRepo("r")],
  ])("refuses a change that breaks the %s rule", async (_n, change) => {
    const file = write({ port: 3000 });
    const before = readFileSync(file, "utf8");
    await expect(
      updateConfig(file, (c) => ({ ...c, ...(change as Partial<Config>) })),
    ).rejects.toBeInstanceOf(ConfigChangeError);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it.each([
    ["bad JSON", "{ nope"],
    ["bad values", { port: 0 }],
  ])(
    "throws ConfigInvalidError for an invalid file (%s) and keeps it",
    async (_n, content) => {
      const file = write(content);
      const before = readFileSync(file, "utf8");
      let called = false;
      await expect(
        updateConfig(file, (c) => {
          called = true;
          return c;
        }),
      ).rejects.toBeInstanceOf(ConfigInvalidError);
      expect(called).toBe(false);
      expect(readFileSync(file, "utf8")).toBe(before);
    },
  );

  it("keeps the old file and no temp file when the write fails", async () => {
    const sub = join(dir, "ro");
    const file = join(sub, "config.json");
    await updateConfig(file, (c) => ({ ...c, port: 3000 }));
    const before = readFileSync(file, "utf8");
    chmodSync(sub, 0o500);
    try {
      await expect(
        updateConfig(file, (c) => ({ ...c, port: 4000 })),
      ).rejects.toThrow();
    } finally {
      chmodSync(sub, 0o700);
    }
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(readdirSync(sub)).toEqual(["config.json"]);
  });

  it("writes the whole file when a write call is short", async () => {
    const file = write({ port: 3000 });
    disk.shortWrite = true;
    try {
      await updateConfig(file, (c) => ({ ...c, port: 4000 }));
    } finally {
      disk.shortWrite = false;
    }
    expect(loadConfig(file).port).toBe(4000);
  });

  it.each([0o600, 0o664])("keeps the file mode %i", async (mode) => {
    const file = write({ port: 3000 });
    chmodSync(file, mode);
    await updateConfig(file, (c) => ({ ...c, port: 4000 }));
    expect(statSync(file).mode & 0o777).toBe(mode);
  });

  it("removes the temp file when rename fails", async () => {
    const sub = join(dir, "renamefail");
    const file = join(sub, "config.json");
    await updateConfig(file, (c) => c);
    await expect(
      updateConfig(file, (c) => {
        // Swap the file for a non-empty folder after the read, so rename fails.
        rmSync(file);
        mkdirSync(file);
        writeFileSync(join(file, "x"), "x");
        return c;
      }),
    ).rejects.toThrow();
    expect(readdirSync(sub)).toEqual(["config.json"]);
    expect(readdirSync(file)).toEqual(["x"]);
  });

  it("applies two calls in a row", async () => {
    const file = join(dir, "seq.json");
    await updateConfig(file, (c) => ({ ...c, port: 3001 }));
    await updateConfig(file, (c) => ({ ...c, mascot: false }));
    expect(loadConfig(file)).toMatchObject({ port: 3001, mascot: false });
  });

  it("does not lose a change when calls run in parallel", async () => {
    const file = join(dir, "par.json");
    await Promise.all([
      updateConfig(file, (c) => ({ ...c, port: 3002 })),
      updateConfig(file, (c) => ({ ...c, mascot: false })),
      updateConfig(file, (c) => ({ ...c, activeGapMinutes: 9 })),
    ]);
    expect(loadConfig(file)).toMatchObject({
      port: 3002,
      mascot: false,
      activeGapMinutes: 9,
    });
    expect(existsSync(`${file}.${process.pid}.tmp`)).toBe(false);
  });

  it("keeps a symlinked config.json a link and writes the target", async () => {
    const target = write({ port: 3000 });
    const link = join(dir, "link.json");
    symlinkSync(target, link);
    await updateConfig(link, (c) => ({ ...c, port: 3003 }));
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(loadConfig(target).port).toBe(3003);
  });

  it("keeps a dangling symlinked config.json a link and creates the target", async () => {
    const target = join(dir, "dangling-target", "real.json");
    const link = join(dir, "dangling.json");
    symlinkSync(join("dangling-target", "real.json"), link);
    await updateConfig(link, (c) => ({ ...c, port: 3004 }));
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(loadConfig(target).port).toBe(3004);
  });
});
