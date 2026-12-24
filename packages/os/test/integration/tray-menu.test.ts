import {
  type ChildProcess,
  execFile,
  spawn,
  spawnSync,
} from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectDbus, type DbusConnection } from "../../src/dbus-connection.js";
import { startTray, type TrayOptions } from "../../src/index.js";

const run = promisify(execFile);
const missing =
  spawnSync("dbus-daemon", ["--version"]).error !== undefined ||
  spawnSync("gdbus", ["help"]).error !== undefined;

// gdbus is the client, so another D-Bus codec than ours reads the menu.
describe.skipIf(missing || process.platform !== "linux")(
  "tray menu read by gdbus",
  () => {
    let dir = "";
    let address = "";
    let daemon: ChildProcess;
    let watcher: DbusConnection | undefined;
    let stop = () => {};
    const warn = vi.fn();
    // Only PATH and the temporary HOME: never the user's bus or display.
    const env = () => ({ PATH: process.env.PATH, HOME: process.env.HOME });

    beforeEach(async () => {
      warn.mockReset();
      dir = mkdtempSync(join(tmpdir(), "holk-menu-it-"));
      daemon = spawn(
        "dbus-daemon",
        [
          "--session",
          "--nofork",
          "--print-address",
          `--address=unix:path=${join(dir, "bus")}`,
        ],
        { env: env(), stdio: ["ignore", "pipe", "inherit"] },
      );
      const [line] = await once(daemon.stdout as NodeJS.ReadableStream, "data");
      address = String(line).trim();
    });

    afterEach(async () => {
      stop();
      watcher?.close();
      daemon.kill();
      await once(daemon, "exit");
      rmSync(dir, { recursive: true, force: true });
    });

    // Starts the tray and returns a gdbus caller for its menu.
    async function menu(items?: TrayOptions["items"]) {
      const busEnv = { DBUS_SESSION_BUS_ADDRESS: address };
      let name = "";
      watcher = await connectDbus({
        env: busEnv,
        onCall: (m) => {
          if (m.member !== "RegisterStatusNotifierItem") return;
          name = m.body[0] as string;
          return {};
        },
      });
      await watcher.call({
        destination: "org.freedesktop.DBus",
        path: "/org/freedesktop/DBus",
        interface: "org.freedesktop.DBus",
        member: "RequestName",
        signature: "su",
        body: ["org.kde.StatusNotifierWatcher", 0],
      });
      stop = startTray({ warn, env: busEnv, platform: "linux", items });
      await vi.waitFor(() => expect(name).not.toBe(""));
      return async (member: string, ...args: string[]) => {
        const { stdout } = await run(
          "gdbus",
          [
            "call",
            "--address",
            address,
            "--dest",
            name,
            "--object-path",
            "/MenuBar",
            "--method",
            `com.canonical.dbusmenu.${member}`,
            ...args,
          ],
          { env: env(), timeout: 5000 },
        );
        return stdout.trim();
      };
    }

    const click = (call: Awaited<ReturnType<typeof menu>>, id: number) =>
      call("Event", String(id), "clicked", "<0>", "0");

    it("shows the labels in order and clicks the right item once", async () => {
      const first = vi.fn();
      const second = vi.fn();
      const call = await menu([
        { label: "Zebra", onClick: first },
        { label: "Åbn_nu", onClick: second },
      ]);
      expect(await call("GetLayout", "0", "1", "@as []")).toBe(
        "(uint32 1, (0, @a{sv} {}, [<(1, {'label': <'Zebra'>}, @av [])>, <(2, {'label': <'Åbn__nu'>}, @av [])>]))",
      );
      expect(await call("GetGroupProperties", "[1, 2]", "@as []")).toBe(
        "([(1, {'label': <'Zebra'>}), (2, {'label': <'Åbn__nu'>})],)",
      );
      await click(call, 2);
      expect(second).toHaveBeenCalledOnce();
      expect(first).not.toHaveBeenCalled();
    });

    it.each([undefined, []])(
      "has an empty menu for the items %j",
      async (items) => {
        const call = await menu(items);
        expect(await call("GetLayout", "0", "1", "@as []")).toBe(
          "(uint32 1, (0, @a{sv} {}, @av []))",
        );
        expect(await call("GetGroupProperties", "@ai []", "@as []")).toBe(
          "(@a(ia{sv}) [],)",
        );
        await click(call, 1);
        expect(warn).not.toHaveBeenCalled();
      },
    );

    it("ignores unknown ids and other events", async () => {
      const onClick = vi.fn();
      const call = await menu([{ label: "a", onClick }]);
      await click(call, 2);
      await click(call, 2147483647);
      await call("Event", "1", "hovered", "<0>", "0");
      expect(
        await call(
          "EventGroup",
          "[(7, 'clicked', <0>, uint32 0), (1, 'closed', <0>, uint32 0)]",
        ),
      ).toBe("([7],)");
      expect(onClick).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it("warns for a failing item and still serves the menu", async () => {
      const onClick = vi.fn(async () => {
        throw "no";
      });
      const call = await menu([{ label: "a", onClick }]);
      expect(await click(call, 1)).toBe("()");
      expect(await click(call, 1)).toBe("()");
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
      expect(warn).toHaveBeenCalledWith("tray: menu item failed: no");
    });
  },
);
