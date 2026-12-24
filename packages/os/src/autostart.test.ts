import { execFileSync } from "node:child_process";
import {
  chmodSync,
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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  findUnit,
  installUnit,
  planUnit,
  removeUnit,
  startUnit,
} from "./autostart.js";

describe("units on disk", () => {
  let dir: string;
  let calls: string[];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "holk-autostart-"));
    calls = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const options = (failOn?: string) => ({
    platform: "linux" as const,
    home: dir,
    env: {},
    systemctl: async (args: string[]) => {
      calls.push(args.join(" "));
      if (args[0] === failOn) throw new Error("boom");
    },
  });
  const planned = () => {
    const u = planUnit("/n", "/s", options());
    if (!u) throw new Error("no unit");
    return u;
  };

  it("finds nothing without a file", () => {
    expect(findUnit(options())).toBeUndefined();
  });
  it("installs the file in new folders, then reloads and enables", async () => {
    const u = planned();
    await installUnit(u, options());
    expect(readFileSync(u.path, "utf8")).toBe(u.text);
    expect(readdirSync(dirname(u.path))).toEqual(["holk.service"]);
    expect(calls).toEqual(["daemon-reload", "enable holk.service"]);
    expect(findUnit(options())).toEqual(u);
    expect(findUnit({ ...options(), platform: "darwin" })).toBeUndefined();
  });
  it("replaces an older file", async () => {
    const u = planned();
    await installUnit({ ...u, text: "old" }, options());
    await installUnit(u, options());
    expect(readFileSync(u.path, "utf8")).toBe(u.text);
  });
  it("leaves no temp file if the write fails", async () => {
    const u = planned();
    mkdirSync(u.path, { recursive: true }); // rename onto a folder fails
    await expect(installUnit(u, options())).rejects.toThrow();
    expect(readdirSync(dirname(u.path))).toEqual(["holk.service"]);
    expect(calls).toEqual([]);
  });
  it("does not read a FIFO", () => {
    const u = planned();
    mkdirSync(dirname(u.path), { recursive: true });
    execFileSync("mkfifo", [u.path]);
    expect(() => findUnit(options())).toThrow("not a file");
  });
  it("restarts the unit", async () => {
    await startUnit(options());
    expect(calls).toEqual(["restart holk.service"]);
  });
  it("disables, deletes and reloads", async () => {
    const u = planned();
    await installUnit(u, options());
    calls = [];
    await removeUnit(options());
    expect(existsSync(u.path)).toBe(false);
    expect(calls).toEqual(["disable --now holk.service", "daemon-reload"]);
  });
  it("removes nothing without a unit file", async () => {
    await removeUnit(options());
    expect(calls).toEqual([]);
  });
  it.each(["daemon-reload", "enable"])(
    "install rejects and names the command if %s fails",
    async (command) => {
      await expect(installUnit(planned(), options(command))).rejects.toThrow(
        `systemctl --user ${command}`,
      );
    },
  );
  it("start rejects and names the command", async () => {
    await expect(startUnit(options("restart"))).rejects.toThrow(
      "systemctl --user restart holk.service failed: boom",
    );
  });
  it("keeps the file if disable failed", async () => {
    const u = planned();
    await installUnit(u, options());
    await expect(removeUnit(options("disable"))).rejects.toThrow(
      "systemctl --user disable --now holk.service",
    );
    expect(existsSync(u.path)).toBe(true);
  });

  // The default runner. PATH holds only the temp folder, so never the real systemctl.
  const real = () => ({ platform: "linux" as const, env: { PATH: dir } });
  it("rejects if systemctl is missing", async () => {
    await expect(startUnit(real())).rejects.toThrow(
      /systemctl --user restart holk\.service.*ENOENT/,
    );
  });
  it("runs systemctl --user", async () => {
    const log = join(dir, "log");
    writeFileSync(join(dir, "systemctl"), `#!/bin/sh\necho "$@" > '${log}'\n`);
    chmodSync(join(dir, "systemctl"), 0o755);
    await startUnit(real());
    expect(readFileSync(log, "utf8")).toBe("--user restart holk.service\n");
  });
});

const linux = (env: Record<string, string | undefined> = {}) => ({
  platform: "linux" as const,
  home: "/home/u",
  env,
});

const text = (
  node: string,
  script: string,
  env: Record<string, string | undefined> = {},
) => planUnit(node, script, linux(env))?.text ?? "";

const unit = (execStart: string, environment = "") => `[Unit]
Description=Holk
PartOf=graphical-session.target
After=graphical-session.target
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
ExecStart=${execStart}
${environment}Restart=on-failure
RestartSec=5
KillMode=process

[Install]
WantedBy=graphical-session.target
`;

describe("planUnit text", () => {
  it("is the unit file", () => {
    expect(text("/usr/bin/node", "/opt/holk.js")).toBe(
      unit('"/usr/bin/node" "/opt/holk.js" start'),
    );
  });
  it("keeps the XDG variables that are set", () => {
    expect(
      text("/n", "/s", { XDG_CONFIG_HOME: "/c", XDG_DATA_HOME: "/d d" }),
    ).toBe(
      unit(
        '"/n" "/s" start',
        'Environment="XDG_CONFIG_HOME=/c"\nEnvironment="XDG_DATA_HOME=/d d"\n',
      ),
    );
  });
  it("has no line for an empty variable", () => {
    expect(
      text("/n", "/s", { XDG_CONFIG_HOME: "", XDG_DATA_HOME: "" }),
    ).not.toContain("Environment");
  });
  it("escapes quoted values", () => {
    const raw = '/a\\b"c%d$e';
    expect(text("/n", raw, { XDG_DATA_HOME: raw })).toBe(
      unit(
        '"/n" "/a\\\\b\\"c%%d$$e" start',
        'Environment="XDG_DATA_HOME=/a\\\\b\\"c%%d$e"\n',
      ),
    );
  });
  it("does not double $ in the program path", () => {
    expect(text("/a$b%c", "/s")).toContain('ExecStart="/a$b%%c" "/s" start');
  });
  it.each(["\n", "\r", "\t", "\0", "\x7f"])(
    "throws on the control character %j",
    (c) => {
      expect(() => text(`/n${c}`, "/s")).toThrow("control character");
      expect(() => text("/n", `/s${c}`)).toThrow("control character");
      expect(() => text("/n", "/s", { XDG_DATA_HOME: `/d${c}` })).toThrow(
        "control character",
      );
    },
  );
});

describe("planUnit path", () => {
  it("uses XDG_CONFIG_HOME", () => {
    expect(planUnit("/n", "/s", linux({ XDG_CONFIG_HOME: "/x" }))?.path).toBe(
      "/x/systemd/user/holk.service",
    );
  });
  it.each([undefined, "", "relative/dir"])(
    "falls back when XDG_CONFIG_HOME is %j",
    (v) => {
      expect(planUnit("/n", "/s", linux({ XDG_CONFIG_HOME: v }))?.path).toBe(
        "/home/u/.config/systemd/user/holk.service",
      );
    },
  );
  it.each(["darwin", "win32"] as const)("is undefined on %s", (platform) => {
    expect(planUnit("/n", "/s", { ...linux(), platform })).toBeUndefined();
  });
});
