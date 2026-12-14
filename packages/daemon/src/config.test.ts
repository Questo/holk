import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import type { Config } from "./index.js";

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
    });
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
        { ...project, paths: [{ path: "/a", connectionId: "k", repo: "r" }] },
      ],
    };
    expect(loadConfig(write(input))).toEqual(input);
  });

  it("accepts connections and paths with only the required fields", () => {
    const input = {
      clients: [{ ...client, connections: [{ id: "k" }] }],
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
