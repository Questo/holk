// The built CLI, clicked over a private bus, with a stub xdg-open. Needs `pnpm build`.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bin = fileURLToPath(new URL("../../dist/holk.js", import.meta.url));

let dir: string;
let address: string;
let port: number;
let stderr: string;
const children: ChildProcess[] = [];

const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

const until = <T>(f: () => T) => vi.waitFor(f, { timeout: 2000, interval: 20 });

// Always the private bus: --bus names it, so the session bus is never used.
const send = (dest: string, path: string, member: string, ...args: string[]) =>
  execFileSync(
    "/usr/bin/dbus-send",
    [
      `--bus=${address}`,
      "--print-reply",
      `--dest=${dest}`,
      path,
      member,
    ].concat(args),
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );

const menu = (name: string, member: string, ...args: string[]) =>
  send(name, "/MenuBar", `com.canonical.dbusmenu.${member}`, ...args);

// Starts holk and returns its bus name, the one that serves the menu.
async function start(path: string): Promise<string> {
  const holk = spawn(process.execPath, [bin, "start"], {
    env: {
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "config"),
      XDG_DATA_HOME: join(dir, "data"),
      DBUS_SESSION_BUS_ADDRESS: address,
      PATH: path,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  children.push(holk);
  holk.stderr?.on("data", (d) => {
    stderr += d;
  });
  // With no watcher on the bus, the registration fails once. The menu stays.
  await until(() => expect(stderr).toContain("tray: "));
  const names = send(
    "org.freedesktop.DBus",
    "/org/freedesktop/DBus",
    "org.freedesktop.DBus.ListNames",
  ).match(/:\d+\.\d+/g) as string[];
  for (const name of names) {
    try {
      menu(name, "AboutToShow", "int32:0");
      return name;
    } catch {
      // not holk
    }
  }
  throw new Error("no menu on the bus");
}

const click = (name: string, id: number) =>
  menu(
    name,
    "Event",
    `int32:${id}`,
    "string:clicked",
    "variant:int32:0",
    "uint32:0",
  );

const status = async () =>
  (await fetch(`http://127.0.0.1:${port}/api/status`)).status;

const stub = (body: string) => {
  writeFileSync(join(dir, "bin", "xdg-open"), `#!/bin/sh\n${body}\n`, {
    mode: 0o755,
  });
};

describe.skipIf(process.platform !== "linux")("Open dashboard", () => {
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "holk-open-"));
    mkdirSync(join(dir, "bin"));
    mkdirSync(join(dir, "config", "holk"), { recursive: true });
    port = await freePort();
    writeFileSync(
      join(dir, "config", "holk", "config.json"),
      JSON.stringify({ port }),
    );
    stderr = "";
    const bus = spawn(
      "/usr/bin/dbus-daemon",
      [
        "--session",
        "--nofork",
        "--print-address=1",
        `--address=unix:path=${join(dir, "bus")}`,
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    children.push(bus);
    address = await new Promise<string>((res) =>
      bus.stdout?.once("data", (d) => res(String(d).trim())),
    );
  });

  afterEach(() => {
    for (const c of children.splice(0).reverse()) c.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists Open dashboard before Quit", async () => {
    stub("exit 0");
    const name = await start(join(dir, "bin"));
    const layout = menu(
      name,
      "GetLayout",
      "int32:0",
      "int32:-1",
      "array:string:label",
    );
    const labels = [...layout.matchAll(/string "(Open dashboard|Quit)"/g)].map(
      (m) => m[1],
    );
    expect(labels).toEqual(["Open dashboard", "Quit"]);
  });

  it("passes the daemon URL to xdg-open and keeps running", async () => {
    const log = join(dir, "opened");
    stub(`echo "$@" >> '${log}'`);
    const name = await start(join(dir, "bin"));
    click(name, 1);
    await until(() =>
      expect(readFileSync(log, "utf8")).toBe(`http://127.0.0.1:${port}/\n`),
    );
    expect(await status()).toBe(200);
  });

  it.each([
    ["exits non-zero", "exit 3", "open url: xdg-open exited with 3"],
    ["is missing", undefined, "open url: xdg-open: ENOENT"],
  ])("warns and keeps running when xdg-open %s", async (_n, body, warning) => {
    if (body) stub(body);
    const name = await start(join(dir, "bin"));
    click(name, 1);
    await until(() => expect(stderr).toContain(warning));
    expect(await status()).toBe(200);
  });
});
