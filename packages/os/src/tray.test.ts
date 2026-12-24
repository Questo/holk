import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectDbus, type DbusConnection } from "./dbus-connection.js";
import type { DbusMessage, Variant } from "./dbus-message.js";
import { startTray, type TrayOptions } from "./index.js";

const missing = spawnSync("dbus-daemon", ["--version"]).error !== undefined;
const WATCHER = "org.kde.StatusNotifierWatcher";
const BUS = {
  destination: "org.freedesktop.DBus",
  path: "/org/freedesktop/DBus",
  interface: "org.freedesktop.DBus",
};

describe.skipIf(missing)("startTray on a private dbus-daemon", () => {
  let dir = "";
  let daemon: ChildProcess;
  // Only ever the private bus: the real one would show an icon on the desktop.
  let env: { DBUS_SESSION_BUS_ADDRESS: string };
  const open: DbusConnection[] = [];
  const stops: (() => void)[] = [];
  const warn = vi.fn();

  beforeEach(async () => {
    warn.mockReset();
    dir = mkdtempSync(join(tmpdir(), "holk-tray-"));
    daemon = spawn(
      "dbus-daemon",
      [
        "--session",
        "--nofork",
        "--print-address",
        `--address=unix:path=${join(dir, "bus")}`,
      ],
      // No DISPLAY, so an activated service cannot draw. HOME is the temporary
      // one: without it libdbus reads the services in the real home.
      {
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    const [line] = await once(daemon.stdout as NodeJS.ReadableStream, "data");
    env = { DBUS_SESSION_BUS_ADDRESS: String(line).trim() };
  });

  afterEach(async () => {
    for (const stop of stops.splice(0)) stop();
    for (const connection of open.splice(0)) connection.close();
    await killBus();
    rmSync(dir, { recursive: true, force: true });
  });

  async function killBus() {
    if (daemon.exitCode !== null || daemon.signalCode !== null) return;
    daemon.kill();
    await once(daemon, "exit");
  }

  // A fake watcher that records who registers.
  async function watcher() {
    const items: string[] = [];
    const connection = await connectDbus({
      env,
      onCall: (m: DbusMessage) => {
        if (m.member !== "RegisterStatusNotifierItem") return;
        items.push(m.body[0] as string);
        return {};
      },
    });
    open.push(connection);
    const name = (member: string, signature: string, body: unknown[]) =>
      connection.call({ ...BUS, member, signature, body });
    const own = () => name("RequestName", "su", [WATCHER, 0]);
    await own();
    return {
      items,
      connection,
      own,
      release: () => name("ReleaseName", "s", [WATCHER]),
    };
  }

  function start(items?: TrayOptions["items"]) {
    const stop = startTray({ warn, env, platform: "linux", items });
    stops.push(stop);
    return stop;
  }

  // Starts the tray and returns a way to call the item it registers.
  async function registered(menu?: TrayOptions["items"]) {
    const { items, connection } = await watcher();
    start(menu);
    await vi.waitFor(() => expect(items).toHaveLength(1));
    return (
      path: string,
      iface: string,
      member: string,
      signature = "",
      body: unknown[] = [],
    ) =>
      connection.call({
        destination: items[0],
        path,
        interface: iface,
        member,
        signature,
        body,
      });
  }

  const PROPERTIES = "org.freedesktop.DBus.Properties";
  const values = (entries: unknown) =>
    Object.fromEntries(
      (entries as [string, Variant][]).map(([key, v]) => [key, v.value]),
    );

  it("registers with the watcher and serves the item properties", async () => {
    const call = await registered();
    const item = "org.kde.StatusNotifierItem";
    const [all] = await call("/StatusNotifierItem", PROPERTIES, "GetAll", "s", [
      item,
    ]);
    const { IconPixmap, ...rest } = values(all);
    expect(rest).toEqual({
      Category: "ApplicationStatus",
      Id: "holk",
      Title: "Holk",
      Status: "Active",
      Menu: "/MenuBar",
      ItemIsMenu: false,
    });
    const [[width, height, argb]] = IconPixmap as [number, number, number[]][];
    expect([width, height, argb.length]).toEqual([32, 32, 4096]);
    // Back to RGBA: the hash is of the pixels made from the first idle frame.
    const rgba = Buffer.from(
      argb.map((_, i) => argb[i - (i % 4) + ((i + 1) % 4)] as number),
    );
    expect(createHash("sha256").update(rgba).digest("hex")).toBe(
      "e1c6789d89e3c9880d71b227b23d6ff6faca322274fc21b2b5789b47578e697d",
    );
    // transparent corner
    expect(argb[0]).toBe(0);
    await expect(
      call("/StatusNotifierItem", PROPERTIES, "Get", "ss", [item, "Id"]),
    ).resolves.toEqual([{ signature: "s", value: "holk" }]);
    await expect(
      call("/StatusNotifierItem", PROPERTIES, "Get", "ss", [item, "toString"]),
    ).rejects.toThrow("UnknownMethod");
    expect(warn).not.toHaveBeenCalled();
  });

  it("answers as an empty com.canonical.dbusmenu", async () => {
    const call = await registered();
    const menu = "com.canonical.dbusmenu";
    const on = (member: string, signature?: string, body?: unknown[]) =>
      call("/MenuBar", menu, member, signature, body);
    await expect(on("GetLayout", "iias", [0, -1, []])).resolves.toEqual([
      1,
      [0, [], []],
    ]);
    await expect(on("GetGroupProperties", "aias", [[], []])).resolves.toEqual([
      [],
    ]);
    await expect(on("AboutToShow", "i", [0])).resolves.toEqual([false]);
    await expect(on("AboutToShowGroup", "ai", [[0]])).resolves.toEqual([
      [],
      [],
    ]);
    await expect(
      on("Event", "isvu", [0, "opened", { signature: "i", value: 0 }, 0]),
    ).resolves.toEqual([]);
    await expect(on("EventGroup", "a(isvu)", [[]])).resolves.toEqual([[]]);
    const [all] = await call("/MenuBar", PROPERTIES, "GetAll", "s", [menu]);
    expect(values(all)).toEqual({
      Version: 3,
      TextDirection: "ltr",
      Status: "normal",
      IconThemePath: [],
    });
  });

  const onMenu = async (menu: TrayOptions["items"]) => {
    const call = await registered(menu);
    return (member: string, signature: string, body: unknown[]) =>
      call("/MenuBar", "com.canonical.dbusmenu", member, signature, body);
  };

  it("shows the item labels in the given order", async () => {
    const onClick = () => {};
    const on = await onMenu([
      { label: "Open dashboard", onClick },
      // One underscore would mark a mnemonic and not show.
      { label: "Quit_now", onClick },
    ]);
    const label = (value: string) => [["label", { signature: "s", value }]];
    const child = (id: number, text: string) => ({
      signature: "(ia{sv}av)",
      value: [id, label(text), []],
    });
    await expect(on("GetLayout", "iias", [0, -1, []])).resolves.toEqual([
      1,
      [0, [], [child(1, "Open dashboard"), child(2, "Quit__now")]],
    ]);
    await expect(on("GetGroupProperties", "aias", [[], []])).resolves.toEqual([
      [
        [1, label("Open dashboard")],
        [2, label("Quit__now")],
      ],
    ]);
    await expect(on("GetGroupProperties", "aias", [[2], []])).resolves.toEqual([
      [[2, label("Quit__now")]],
    ]);
  });

  const clicked = (id: number, event = "clicked") => [
    id,
    event,
    { signature: "i", value: 0 },
    0,
  ];

  it("calls onClick once for a clicked event, also in a group", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const on = await onMenu([
      { label: "a", onClick: first },
      { label: "b", onClick: second },
    ]);
    await on("Event", "isvu", clicked(2));
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
    await expect(on("EventGroup", "a(isvu)", [[clicked(1)]])).resolves.toEqual([
      [],
    ]);
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
  });

  it("answers the Event call when onClick stops the tray", async () => {
    let stop = () => {};
    const { items, connection } = await watcher();
    stop = start([{ label: "Quit", onClick: () => stop() }]);
    await vi.waitFor(() => expect(items).toHaveLength(1));
    await expect(
      connection.call({
        destination: items[0],
        path: "/MenuBar",
        interface: "com.canonical.dbusmenu",
        member: "Event",
        signature: "isvu",
        body: clicked(1),
      }),
    ).resolves.toEqual([]);
    await vi.waitFor(async () =>
      expect(await hasOwner(connection, items[0] as string)).toBe(false),
    );
  });

  it("ignores an unknown item id and another event type", async () => {
    const onClick = vi.fn();
    const on = await onMenu([{ label: "a", onClick }]);
    await on("Event", "isvu", clicked(1, "hovered"));
    await on("Event", "isvu", clicked(0));
    await on("Event", "isvu", clicked(2));
    // The group reply lists the ids that the menu does not have.
    await expect(
      on("EventGroup", "a(isvu)", [
        [clicked(1, "opened"), clicked(0, "opened"), clicked(2), clicked(-1)],
      ]),
    ).resolves.toEqual([[2, -1]]);
    expect(onClick).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns when onClick throws or rejects and keeps working", async () => {
    const works = vi.fn();
    const on = await onMenu([
      {
        label: "throws",
        onClick: () => {
          throw new Error("thrown");
        },
      },
      { label: "rejects", onClick: () => Promise.reject(new Error("refused")) },
      { label: "works", onClick: works },
    ]);
    await expect(on("Event", "isvu", clicked(1))).resolves.toEqual([]);
    await expect(on("Event", "isvu", clicked(2))).resolves.toEqual([]);
    await on("Event", "isvu", clicked(3));
    await vi.waitFor(() =>
      expect(warn.mock.calls).toEqual([
        ["tray: menu item failed: Error: thrown"],
        ["tray: menu item failed: Error: refused"],
      ]),
    );
    expect(works).toHaveBeenCalledOnce();
  });

  it("registers again when the watcher comes back", async () => {
    const { items, release, own } = await watcher();
    start();
    await vi.waitFor(() => expect(items).toHaveLength(1));
    await release();
    await own();
    await vi.waitFor(() => expect(items).toEqual([items[0], items[0]]));
    expect(warn).not.toHaveBeenCalled();
  });

  const hasOwner = async (connection: DbusConnection, name: string) =>
    (
      await connection.call({
        ...BUS,
        member: "NameHasOwner",
        signature: "s",
        body: [name],
      })
    )[0];

  it("removes the item on stop, also when stop is called twice", async () => {
    const { items, connection } = await watcher();
    const stop = start();
    await vi.waitFor(() => expect(items).toHaveLength(1));
    stop();
    stop();
    await vi.waitFor(async () =>
      expect(await hasOwner(connection, items[0] as string)).toBe(false),
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not register when stopped before the bus answers", async () => {
    const { items } = await watcher();
    start()();
    // A later tray registers, so the stopped one had its chance.
    start();
    await vi.waitFor(() => expect(items.length).toBeGreaterThan(0));
    await new Promise((done) => setTimeout(done, 100));
    expect(items).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });

  const settle = () => new Promise((done) => setTimeout(done, 100));

  it("warns once without a watcher and registers when one appears", async () => {
    start();
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    const { items, release, own } = await watcher();
    await vi.waitFor(() => expect(items).toHaveLength(1));
    await release();
    await own();
    await vi.waitFor(() => expect(items).toHaveLength(2));
    await killBus();
    await settle();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^tray: .*ServiceUnknown/),
    );
  });

  it("warns once when the connection is lost", async () => {
    const { items } = await watcher();
    const stop = start();
    await vi.waitFor(() => expect(items).toHaveLength(1));
    await killBus();
    await settle();
    stop();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("connection closed"),
    );
  });

  it("warns once when there is no bus", async () => {
    env = { DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(dir, "none")}` };
    const stop = start();
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    await settle();
    stop();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^tray: /),
    );
  });
});

describe("startTray without a tray platform", () => {
  it("warns once on another platform and returns a stop that does nothing", () => {
    const warn = vi.fn();
    const stop = startTray({ warn, platform: "win32" });
    stop();
    stop();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "tray: only Linux is supported",
    );
  });
});
