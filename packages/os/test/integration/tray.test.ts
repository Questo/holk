import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectDbus, type DbusConnection } from "../../src/dbus-connection.js";
import { startTray } from "../../src/index.js";

const missing = spawnSync("dbus-daemon", ["--version"]).error !== undefined;
const WATCHER = "org.kde.StatusNotifierWatcher";

// Every test sets DBUS_SESSION_BUS_ADDRESS: the real bus would show an icon.
describe.skipIf(missing || process.platform !== "linux")(
  "startTray with its default options",
  () => {
    let dir = "";
    let daemon: ChildProcess;
    const open: DbusConnection[] = [];
    const stops: (() => void)[] = [];
    const warn = vi.fn();

    beforeEach(async () => {
      warn.mockReset();
      dir = mkdtempSync(join(tmpdir(), "holk-tray-it-"));
      daemon = spawn(
        "dbus-daemon",
        [
          "--session",
          "--nofork",
          "--print-address",
          `--address=unix:path=${join(dir, "bus")}`,
        ],
        // Only PATH and the temporary HOME: no DISPLAY or XDG_* of the user.
        {
          env: { PATH: process.env.PATH, HOME: process.env.HOME },
          stdio: ["ignore", "pipe", "inherit"],
        },
      );
      const [line] = await once(daemon.stdout as NodeJS.ReadableStream, "data");
      vi.stubEnv("DBUS_SESSION_BUS_ADDRESS", String(line).trim());
    });

    afterEach(async () => {
      for (const stop of stops.splice(0)) stop();
      for (const connection of open.splice(0)) connection.close();
      daemon.kill();
      await once(daemon, "exit");
      rmSync(dir, { recursive: true, force: true });
    });

    const start = () => {
      const stop = startTray({ warn });
      stops.push(stop);
      return stop;
    };

    // Name flags 1 | 2: may be replaced, and replaces an owner that allows it.
    async function watcher(accept = true) {
      const items: string[] = [];
      const connection = await connectDbus({
        onCall: (m) => {
          if (m.member !== "RegisterStatusNotifierItem") return;
          items.push(m.body[0] as string);
          return accept ? {} : undefined;
        },
      });
      open.push(connection);
      await connection.call({
        destination: "org.freedesktop.DBus",
        path: "/org/freedesktop/DBus",
        interface: "org.freedesktop.DBus",
        member: "RequestName",
        signature: "su",
        body: [WATCHER, 1 | 2],
      });
      return items;
    }

    it("registers again when another watcher takes over the name", async () => {
      const first = await watcher();
      start();
      await vi.waitFor(() => expect(first).toHaveLength(1));
      const second = await watcher();
      await vi.waitFor(() => expect(second).toEqual(first));
      expect(warn).not.toHaveBeenCalled();
    });

    it("warns once when watchers reject the registration", async () => {
      const first = await watcher(false);
      start();
      await vi.waitFor(() => expect(warn).toHaveBeenCalled());
      const second = await watcher(false);
      await vi.waitFor(() => expect(second).toEqual(first));
      await new Promise((done) => setTimeout(done, 100));
      expect(warn).toHaveBeenCalledOnce();
    });

    it.each([undefined, "", "tcp:host=localhost,port=1", "unix:path=8080"])(
      "returns a stop function and warns once for the address %j",
      async (address) => {
        vi.stubEnv("DBUS_SESSION_BUS_ADDRESS", address);
        const stop = start();
        expect(stop).toBeTypeOf("function");
        await vi.waitFor(() => expect(warn).toHaveBeenCalled());
        stop();
        stop();
        expect(warn).toHaveBeenCalledOnce();
      },
    );
  },
);
