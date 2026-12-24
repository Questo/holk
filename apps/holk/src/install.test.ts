import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findUnit, planUnit } from "@holk/os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Ctx, run } from "./cli.js";

let dir: string;
let port: number;
let out: string[];
let err: string[];
/** What happened, in order. */
let log: string[];
let servers: Server[];
let settings: string;

const never = () => {
  throw new Error("install must not call this");
};

const serve = (handler: RequestListener, at = port) =>
  new Promise<Server>((res) => {
    const s = createServer(handler).listen(at, "127.0.0.1", () => res(s));
    servers.push(s);
  });

const close = (s: Server) => {
  s.close();
  s.closeAllConnections();
};

/** A fake daemon that stops on shutdown, unless `stubborn`. */
const holk = async (stubborn = false) => {
  const s = await serve((q, r) => {
    log.push(`${q.method} ${q.url}`);
    r.setHeader("Connection", "close");
    r.end(JSON.stringify({ name: "holk", version: "1" }));
    if (q.method === "POST" && !stubborn) s.close();
  });
};

const unitFile = () => join(dir, ".config", "systemd", "user", "holk.service");

const autostart: Ctx["autostart"] = {
  findUnit: (o) => findUnit({ ...o, platform: "linux", home: dir }),
  removeUnit: async () => {
    const text = existsSync(settings) ? readFileSync(settings, "utf8") : "";
    log.push(`removeUnit, Holk hook left: ${text.includes("hook.js")}`);
    rmSync(unitFile());
  },
  planUnit: (node, script, o) =>
    planUnit(node, script, { ...o, platform: "linux", home: dir }),
  installUnit: async (unit) => {
    log.push(`installUnit, settings written: ${existsSync(settings)}`);
    expect(unit.path).toBe(unitFile());
  },
  startUnit: async () => {
    log.push("startUnit");
    await holk();
  },
};

const ctx = (over: Partial<Ctx> = {}): Ctx => ({
  configDir: join(dir, "config"),
  dataDir: join(dir, "data"),
  version: "1",
  webDir: join(dir, "web"),
  out: (s) => out.push(s),
  err: (s) => err.push(s),
  startTray: never,
  openUrl: never,
  startNotifier: never,
  keyring: { get: never, set: never, delete: never },
  createProvider: never,
  settingsPath: settings,
  nodePath: "/opt/node/bin/node",
  distDir: "/opt/holk/dist",
  env: {},
  ask: async () => "y",
  autostart,
  waitMs: 300,
  ...over,
});

const install = (over?: Partial<Ctx>) => run(["install"], ctx(over));
const read = () => JSON.parse(readFileSync(settings, "utf8"));
const hook = () => ({
  type: "command",
  command: "/opt/node/bin/node",
  args: ["/opt/holk/dist/hook.js", String(port)],
  timeout: 2,
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "holk-install-"));
  settings = join(dir, "settings.json");
  out = [];
  err = [];
  log = [];
  servers = [];
  const s = await serve(() => {}, 0);
  port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  mkdirSync(join(dir, "config"));
  writeFileSync(join(dir, "config", "config.json"), JSON.stringify({ port }));
});
afterEach(() => {
  for (const s of servers) close(s);
  rmSync(dir, { recursive: true, force: true });
});

describe("install", () => {
  it("is in the usage text", async () => {
    expect(await run([], ctx())).toBe(1);
    expect(err.join("")).toContain("install");
  });

  it("writes the hooks, installs the unit and starts Holk", async () => {
    expect(await install()).toBe(0);
    expect(read().hooks.Stop).toEqual([{ hooks: [hook()] }]);
    expect(log).toEqual([
      "installUnit, settings written: true",
      "startUnit",
      "GET /api/status",
    ]);
  });

  it("shows removed and added hooks and the unit, no other settings", async () => {
    const old = { type: "command", command: "/old/holk/dist/hook.js 1" };
    writeFileSync(
      settings,
      JSON.stringify({
        apiKeyHelper: "private",
        hooks: { Stop: [{ hooks: [old] }] },
      }),
    );
    let shown = "";
    await install({
      ask: async (q) => {
        shown = out.join("") + q;
        return "n";
      },
    });
    expect(shown).toContain(`- Stop ${JSON.stringify(old)}`);
    expect(shown).toContain(`+ Stop ${JSON.stringify(hook())}`);
    expect(shown).toContain(unitFile());
    expect(shown).toContain(
      'ExecStart="/opt/node/bin/node" "/opt/holk/dist/holk.js" start',
    );
    expect(shown).not.toContain("private");
  });

  it.each(["y", "yes"])("writes on %j", async (answer) => {
    expect(await install({ ask: async () => answer })).toBe(0);
    expect(existsSync(settings)).toBe(true);
  });

  it.each(["", "n", "Y", "yess", undefined])(
    "writes nothing on %j, after one question",
    async (answer) => {
      const ask = vi.fn(async () => answer);
      expect(await install({ ask })).toBe(1);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(existsSync(settings)).toBe(false);
      expect(log).toEqual([]);
      expect(err.join("")).toContain("nothing written");
    },
  );

  const refused = async (reason: RegExp, over: Partial<Ctx> = {}) => {
    const ask = vi.fn(async () => "y");
    expect(await install({ ask, ...over })).toBe(1);
    expect(err.join("")).toMatch(reason);
    expect(ask).not.toHaveBeenCalled();
    expect(log.filter((l) => !l.startsWith("GET"))).toEqual([]);
  };

  it("fails before the question if CLAUDE_CONFIG_DIR is set", () =>
    refused(/CLAUDE_CONFIG_DIR/, { env: { CLAUDE_CONFIG_DIR: "/x" } }));

  it("fails before the question on an invalid config", async () => {
    writeFileSync(join(dir, "config", "config.json"), "{ nope");
    await refused(/Invalid config/);
  });

  it.each(["{ nope", '{"hooks": []}'])(
    "fails before the question on settings %j",
    async (text) => {
      writeFileSync(settings, text);
      await refused(/settings\.json: /);
      expect(readFileSync(settings, "utf8")).toBe(text);
    },
  );

  it("fails before the question if another service has the port", async () => {
    await serve((_q, r) => r.end("{}"));
    await refused(/is not holk/);
  });

  it("fails before the question if the port does not answer", async () => {
    await serve(() => {});
    await refused(/is not holk/);
  }, 10000);

  it.each(["'", '"', "\\"])(
    "fails before the question on a Node path with %s",
    (c) => refused(/Node path/, { nodePath: `/opt/a${c}b/node` }),
  );

  it("does not write unchanged settings", async () => {
    await install();
    for (const s of servers) close(s);
    const before = statSync(settings).ino;
    expect(await install()).toBe(0);
    expect(statSync(settings).ino).toBe(before);
    expect(out.join("")).toContain("no change");
  });

  it.each([false, true])(
    "writes neither file if the settings change at the question (hooks set: %s)",
    async (installed) => {
      if (installed) await install();
      for (const s of servers) close(s);
      log = [];
      const ask = async () => {
        writeFileSync(settings, '{"model": "x"}');
        return "y";
      };
      expect(await install({ ask })).toBe(1);
      expect(err.join("")).toMatch(/changed/);
      expect(read()).toEqual({ model: "x" });
      expect(log).toEqual([]);
    },
  );

  it("stops a running Holk before it starts the unit", async () => {
    await holk();
    expect(await install()).toBe(0);
    expect(log.filter((l) => !l.startsWith("GET"))).toEqual([
      "installUnit, settings written: true",
      "POST /api/shutdown",
      "startUnit",
    ]);
  });

  it("fails if the old Holk does not stop", async () => {
    await holk(true);
    expect(await install()).toBe(1);
    expect(err.join("")).toMatch(/did not stop/);
    expect(log).not.toContain("startUnit");
  });

  it("names the log command if the new Holk does not answer", async () => {
    const startUnit = async () => {};
    expect(await install({ autostart: { ...autostart, startUnit } })).toBe(1);
    expect(err.join("")).toContain("journalctl --user -u holk");
  });

  it.each(["planUnit", "installUnit", "startUnit"] as const)(
    "prints the error of a failing %s",
    async (name) => {
      const fail = () => {
        throw new Error(`${name} broke`);
      };
      expect(await install({ autostart: { ...autostart, [name]: fail } })).toBe(
        1,
      );
      expect(err.join("")).toContain(`${name} broke`);
    },
  );

  it("installs only the hooks without autostart", async () => {
    await holk();
    const planUnit = () => undefined;
    expect(
      await install({
        autostart: { ...autostart, planUnit },
        nodePath: "C:\\node.exe",
      }),
    ).toBe(0);
    expect(read().hooks.Stop).toHaveLength(1);
    expect(out.join("")).toMatch(/Autostart is not available.*holk start/);
    expect(log.filter((l) => !l.startsWith("GET"))).toEqual([]);
  });
});

describe("uninstall", () => {
  const uninstall = (over?: Partial<Ctx>) => run(["uninstall"], ctx(over));
  const other = { type: "command", command: "other" };
  const writeUnit = () => {
    mkdirSync(join(unitFile(), ".."), { recursive: true });
    writeFileSync(unitFile(), "unit text\n");
  };
  const writeHooks = () => {
    const hooks = { Stop: [{ hooks: [other] }, { hooks: [hook()] }] };
    writeFileSync(settings, JSON.stringify({ model: "x", hooks }));
  };
  const installed = () => {
    writeHooks();
    writeUnit();
  };

  it("is in the usage text", async () => {
    expect(await run([], ctx())).toBe(1);
    expect(err.join("")).toContain("uninstall");
  });

  it("shows the removed hooks and the unit, then asks", async () => {
    installed();
    let shown = "";
    await uninstall({
      ask: async (q) => {
        shown = out.join("") + q;
        return "n";
      },
    });
    expect(shown).toContain(`- Stop ${JSON.stringify(hook())}`);
    expect(shown).toContain(`${unitFile()}:\nunit text\n`);
    expect(shown).toContain("[y/N]");
    expect(shown).not.toContain("other");
  });

  it.each(["", "n", undefined])("changes nothing on %j", async (answer) => {
    installed();
    const before = readFileSync(settings, "utf8");
    expect(await uninstall({ ask: async () => answer })).toBe(1);
    expect(err.join("")).toContain("nothing written");
    expect(readFileSync(settings, "utf8")).toBe(before);
    expect(log).toEqual([]);
  });

  it("removes the hooks, then the unit, and keeps the config", async () => {
    installed();
    expect(await uninstall()).toBe(0);
    expect(read()).toEqual({
      model: "x",
      hooks: { Stop: [{ hooks: [other] }] },
    });
    expect(log).toEqual(["removeUnit, Holk hook left: false"]);
    expect(existsSync(unitFile())).toBe(false);
    expect(existsSync(join(dir, "config", "config.json"))).toBe(true);
  });

  it.each([undefined, '{"model": "x"}'])(
    "has nothing to remove with settings %j and no unit",
    async (text) => {
      if (text) writeFileSync(settings, text);
      const ask = vi.fn(async () => "y");
      expect(await uninstall({ ask })).toBe(0);
      expect(out.join("")).toMatch(/nothing to remove/i);
      expect(ask).not.toHaveBeenCalled();
      expect(log).toEqual([]);
      expect(existsSync(settings)).toBe(text !== undefined);
    },
  );

  it("removes a unit without hooks", async () => {
    writeUnit();
    expect(await uninstall()).toBe(0);
    expect(existsSync(unitFile())).toBe(false);
    expect(existsSync(settings)).toBe(false);
  });

  it("changes neither on invalid settings", async () => {
    writeUnit();
    writeFileSync(settings, "{ nope");
    const ask = vi.fn(async () => "y");
    expect(await uninstall({ ask })).toBe(1);
    expect(err.join("")).toContain("settings.json: ");
    expect(ask).not.toHaveBeenCalled();
    expect(readFileSync(settings, "utf8")).toBe("{ nope");
    expect(log).toEqual([]);
  });

  it.each([false, true])(
    "changes neither if the settings change at the question (hooks set: %s)",
    async (hooks) => {
      writeUnit();
      if (hooks) writeHooks();
      const ask = async () => {
        writeFileSync(settings, '{"model": "y"}');
        return "y";
      };
      expect(await uninstall({ ask })).toBe(1);
      expect(err.join("")).toMatch(/changed/);
      expect(read()).toEqual({ model: "y" });
      expect(log).toEqual([]);
    },
  );

  it("prints the error if removing the unit fails", async () => {
    installed();
    const removeUnit = async () => {
      throw new Error("removeUnit broke");
    };
    expect(await uninstall({ autostart: { ...autostart, removeUnit } })).toBe(
      1,
    );
    expect(err.join("")).toContain("removeUnit broke");
  });

  it("works with an invalid config", async () => {
    installed();
    writeFileSync(join(dir, "config", "config.json"), "{ nope");
    expect(await uninstall()).toBe(0);
    expect(existsSync(unitFile())).toBe(false);
  });

  it("removes only the hooks without autostart", async () => {
    writeHooks();
    const findUnit = () => undefined;
    expect(await uninstall({ autostart: { ...autostart, findUnit } })).toBe(0);
    expect(read().hooks.Stop).toEqual([{ hooks: [other] }]);
    expect(log).toEqual([]);
  });
});
