import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/index.js";

const dir = mkdtempSync(join(tmpdir(), "holk-cfg-"));
let n = 0;
function write(content: unknown): string {
  const p = join(dir, `c${n++}.json`);
  writeFileSync(
    p,
    typeof content === "string" ? content : JSON.stringify(content),
  );
  return p;
}

const conn = { id: "k", provider: "azure-devops", organization: "org" };

describe("loadConfig (integration)", () => {
  it("returns defaults for a missing file", () => {
    expect(loadConfig(join(dir, "none.json"))).toEqual({
      port: 24655,
      logLevel: "info",
      activeGapMinutes: 5,
      mascot: true,
      prices: {},
      clients: [],
      projects: [],
      ignoredPaths: [],
    });
  });

  it("valid file overrides defaults", () => {
    const full = {
      port: 3000,
      logLevel: "debug",
      activeGapMinutes: 10,
      mascot: false,
      prices: { m: { input: 1, output: 2, cacheWrite: 3, cacheRead: 4 } },
      clients: [{ id: "c", name: "C", connections: [conn] }],
      projects: [
        { id: "p", clientId: "c", name: "P", paths: [{ path: "/x" }] },
      ],
      ignoredPaths: ["/y"],
    };
    expect(loadConfig(write(full))).toEqual(full);
  });

  it("empty object gives defaults", () => {
    expect(loadConfig(write({})).port).toBe(24655);
  });

  it("bad JSON names file and problem", () => {
    const p = write("{nope");
    expect(() => loadConfig(p)).toThrow(new RegExp(`${p}.*JSON`));
  });

  const bad: [string, unknown, string][] = [
    ["port 0", { port: 0 }, "port"],
    ["port 70000", { port: 70000 }, "port"],
    ["logLevel", { logLevel: "loud" }, "logLevel"],
    [
      "price string",
      { prices: { m: { input: "1", output: 1, cacheWrite: 1, cacheRead: 1 } } },
      "prices.m.input",
    ],
    ["price missing", { prices: { m: { input: 1 } } }, "prices.m.output"],
    ["mascot", { mascot: "yes" }, "mascot"],
    ["activeGap", { activeGapMinutes: "5" }, "activeGapMinutes"],
    [
      "orphan project",
      {
        clients: [{ id: "c", name: "C" }],
        projects: [{ id: "p", clientId: "z", name: "P" }],
      },
      "projects[0].clientId",
    ],
    [
      "connection no id",
      { clients: [{ id: "c", name: "C", connections: [{}] }] },
      "clients[0].connections[0].id",
    ],
    [
      "path no path",
      {
        clients: [{ id: "c", name: "C" }],
        projects: [{ id: "p", clientId: "c", name: "P", paths: [{}] }],
      },
      "projects[0].paths[0].path",
    ],
  ];
  for (const [name, content, key] of bad) {
    it(`rejects ${name} naming file and key`, () => {
      const p = write(content);
      expect(() => loadConfig(p)).toThrow(p);
      expect(() => loadConfig(p)).toThrow(key);
    });
  }

  it("accepts optional nested fields omitted", () => {
    const c = { clients: [{ id: "c", name: "C", connections: [conn] }] };
    expect(() => loadConfig(write(c))).not.toThrow();
  });

  it("loads the connectionId of another client", () => {
    const c = {
      clients: [
        { id: "a", name: "A", connections: [conn] },
        { id: "b", name: "B" },
      ],
      projects: [
        {
          id: "p",
          clientId: "b",
          name: "P",
          paths: [{ path: "/x", connectionId: "k" }],
        },
      ],
    };
    expect(() => loadConfig(write(c))).not.toThrow();
  });

  it("never writes the file", () => {
    const p = write({ port: 1234 });
    const before = [readFileSync(p, "utf8"), statSync(p).mtimeMs];
    loadConfig(p);
    expect([readFileSync(p, "utf8"), statSync(p).mtimeMs]).toEqual(before);
    const q = write({ port: 0 });
    const b2 = readFileSync(q, "utf8");
    expect(() => loadConfig(q)).toThrow();
    expect(readFileSync(q, "utf8")).toBe(b2);
  });
});
