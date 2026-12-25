import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectDbus, type DbusConnection } from "../../src/dbus-connection.js";
import type { Variant } from "../../src/dbus-message.js";
import {
  deleteToken,
  getToken,
  KeyringError,
  setToken,
} from "../../src/index.js";

const missing = ["gnome-keyring-daemon", "dbus-daemon", "dbus-monitor"].some(
  (command) => spawnSync(command, ["--version"]).error !== undefined,
);
const ROOT = "/org/freedesktop/secrets";
const SECRET = "org.freedesktop.Secret.";
const BUS = {
  destination: "org.freedesktop.DBus",
  path: "/org/freedesktop/DBus",
  interface: "org.freedesktop.DBus",
};

describe.skipIf(missing || process.platform !== "linux")(
  "keyring on a real gnome-keyring-daemon",
  // The daemon now and then drops a call (D-Bus NoReply), seen on CI.
  { retry: 2 },
  () => {
    let dir = "";
    // Only ever the private bus: never the user's keyring.
    let env: { DBUS_SESSION_BUS_ADDRESS: string };
    let admin: DbusConnection;
    let traffic = "";
    const children: ChildProcess[] = [];

    function start(command: string, args: string[], childEnv: object) {
      const child = spawn(command, args, {
        env: { PATH: process.env.PATH, ...childEnv },
        stdio: ["pipe", "pipe", "ignore"],
      });
      children.push(child);
      return child;
    }

    beforeEach(async () => {
      traffic = "";
      dir = mkdtempSync(join(tmpdir(), "holk-keyring-it-"));
      for (const name of ["home", "data", "run"]) {
        mkdirSync(join(dir, name), { mode: 0o700 });
      }
      const config = join(dir, "bus.conf");
      // No service directories, so the bus cannot start a prompter or a keyring.
      writeFileSync(
        config,
        `<busconfig><type>session</type><listen>unix:path=${join(dir, "bus")}</listen>
<auth>EXTERNAL</auth><policy context="default"><allow own="*"/>
<allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/>
</policy></busconfig>`,
      );
      const bus = start(
        "dbus-daemon",
        [`--config-file=${config}`, "--nofork", "--print-address"],
        { HOME: join(dir, "home") },
      );
      const [line] = await once(bus.stdout as NodeJS.ReadableStream, "data");
      const address = String(line).trim();
      env = { DBUS_SESSION_BUS_ADDRESS: address };

      const keyring = start(
        "gnome-keyring-daemon",
        ["--foreground", "--components=secrets", "--unlock"],
        {
          HOME: join(dir, "home"),
          XDG_DATA_HOME: join(dir, "data"),
          XDG_RUNTIME_DIR: join(dir, "run"),
          DBUS_SESSION_BUS_ADDRESS: address,
          DBUS_SYSTEM_BUS_ADDRESS: address,
        },
      );
      keyring.stdin?.end("throwaway");

      admin = await connectDbus({ env });
      await vi.waitFor(
        async () =>
          expect(
            await admin.call({
              ...BUS,
              member: "NameHasOwner",
              signature: "s",
              body: ["org.freedesktop.secrets"],
            }),
          ).toEqual([true]),
        { timeout: 5000 },
      );

      const monitor = start("dbus-monitor", ["--address", address], {});
      monitor.stdout?.on("data", (chunk) => {
        traffic += chunk;
      });
      // It prints its own NameLost once it is a monitor.
      await vi.waitFor(() => expect(traffic).toContain("member=NameLost"));
    });

    afterEach(async () => {
      admin.close();
      for (const child of children.splice(0).reverse()) {
        child.kill();
        if (child.exitCode === null && child.signalCode === null) {
          await once(child, "exit");
        }
      }
      rmSync(dir, { recursive: true, force: true });
    });

    const secrets = async (
      path: string,
      iface: string,
      member: string,
      signature?: string,
      ...body: unknown[]
    ) =>
      admin.call({
        destination: "org.freedesktop.secrets",
        path,
        interface: iface,
        member,
        signature,
        body,
      });

    const property = async (path: string, iface: string, name: string) => {
      const [value] = await secrets(
        path,
        "org.freedesktop.DBus.Properties",
        "Get",
        "ss",
        SECRET + iface,
        name,
      );
      return (value as Variant).value;
    };

    const defaultCollection = async () => {
      const [path] = await secrets(
        ROOT,
        `${SECRET}Service`,
        "ReadAlias",
        "s",
        "default",
      );
      return path as string;
    };

    const names = async () => {
      const [all] = await admin.call({ ...BUS, member: "ListNames" });
      return (all as string[]).sort();
    };

    it("sets, gets, replaces and deletes in the default collection", async () => {
      expect(existsSync(join(dir, "data", "keyrings"))).toBe(true);
      const collection = await defaultCollection();
      expect(collection).toMatch(`${ROOT}/collection/`);
      const items = async () =>
        (await property(collection, "Collection", "Items")) as string[];
      const before = await names();

      expect(await getToken("a", { env })).toBeUndefined();
      await setToken("a", "first", { env });
      expect(await getToken("a", { env })).toBe("first");
      await setToken("b", "other", { env });
      await setToken("a", "second ✓", { env });
      expect(await getToken("a", { env })).toBe("second ✓");
      expect(await getToken("b", { env })).toBe("other");

      const found: Record<string, string>[] = [];
      for (const item of await items()) {
        const attributes = await property(item, "Item", "Attributes");
        found.push(Object.fromEntries(attributes as [string, string][]));
      }
      expect(found).toHaveLength(2);
      for (const id of ["a", "b"]) {
        expect(found.filter((f) => f.connection === id)).toEqual([
          expect.objectContaining({ service: "holk", connection: id }),
        ]);
      }

      await deleteToken("a", { env });
      expect(await getToken("a", { env })).toBeUndefined();
      expect(await getToken("b", { env })).toBe("other");
      expect(await items()).toHaveLength(1);
      await expect(deleteToken("a", { env })).resolves.toBeUndefined();

      await vi.waitFor(async () => expect(await names()).toEqual(before));
    });

    it("rejects all three calls on a locked collection, without a prompt", async () => {
      await setToken("a", "kept", { env });
      const collection = await defaultCollection();
      const [, prompt] = await secrets(ROOT, `${SECRET}Service`, "Lock", "ao", [
        collection,
      ]);
      expect(prompt).toBe("/");
      expect(await property(collection, "Collection", "Locked")).toBe(true);
      const before = await names();
      await vi.waitFor(() => expect(traffic).toContain("member=Lock"));
      const from = traffic.length;

      for (const run of [
        () => getToken("a", { env }),
        () => setToken("a", "sekrit", { env }),
        () => deleteToken("a", { env }),
      ]) {
        const error = await run().then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(KeyringError);
        expect((error as Error).message).toBe(
          "keyring not available: the keyring is locked",
        );
      }

      await vi.waitFor(async () => expect(await names()).toEqual(before));
      expect(await property(collection, "Collection", "Locked")).toBe(true);
      const sent = traffic.slice(from);
      expect(sent).toContain("member=OpenSession");
      expect(sent).not.toMatch(
        /member=(Unlock|Prompt|BeginPrompting|PerformPrompt|SearchItems|CreateItem|Delete)\b/,
      );
    });

    it.each(["darwin", "win32"] as const)(
      "rejects on %s without any connection",
      async (platform) => {
        const from = traffic.length;
        for (const run of [
          () => getToken("a", { env, platform }),
          () => setToken("a", "sekrit", { env, platform }),
          () => deleteToken("a", { env, platform }),
        ]) {
          await expect(run()).rejects.toThrow(KeyringError);
        }
        // A marker call, so the monitor has caught up.
        await admin.call({ ...BUS, member: "GetId" });
        await vi.waitFor(() => expect(traffic).toContain("member=GetId"));
        expect(traffic.slice(from)).not.toContain("member=Hello");
      },
    );
  },
);
