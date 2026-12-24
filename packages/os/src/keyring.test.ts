import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectDbus, type DbusConnection } from "./dbus-connection.js";
import type { DbusMessage, Variant } from "./dbus-message.js";
import { deleteToken, getToken, KeyringError, setToken } from "./index.js";

const missing = spawnSync("dbus-daemon", ["--version"]).error !== undefined;
const SERVICE = "org.freedesktop.secrets";
const COLLECTION = "/org/freedesktop/secrets/collection/test";
const BUS = {
  destination: "org.freedesktop.DBus",
  path: "/org/freedesktop/DBus",
  interface: "org.freedesktop.DBus",
};

type Item = { attributes: string; secret: unknown[] };

describe.skipIf(missing || process.platform !== "linux")(
  "keyring on a private dbus-daemon",
  () => {
    let dir = "";
    let daemon: ChildProcess;
    // Only ever the private bus: never the user's keyring.
    let env: { DBUS_SESSION_BUS_ADDRESS: string };
    const open: DbusConnection[] = [];

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "holk-keyring-"));
      const config = join(dir, "bus.conf");
      // No service directories, so the bus cannot start a real Secret Service.
      writeFileSync(
        config,
        `<busconfig><type>session</type><listen>unix:path=${join(dir, "bus")}</listen>
<auth>EXTERNAL</auth><policy context="default"><allow own="*"/>
<allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/>
</policy></busconfig>`,
      );
      daemon = spawn(
        "dbus-daemon",
        [`--config-file=${config}`, "--nofork", "--print-address"],
        {
          env: { PATH: process.env.PATH, HOME: dir },
          stdio: ["ignore", "pipe", "inherit"],
        },
      );
      const [line] = await once(daemon.stdout as NodeJS.ReadableStream, "data");
      env = { DBUS_SESSION_BUS_ADDRESS: String(line).trim() };
    });

    afterEach(async () => {
      for (const connection of open.splice(0)) connection.close();
      daemon.kill();
      await once(daemon, "exit");
      rmSync(dir, { recursive: true, force: true });
    });

    // A fake Secret Service. `override` replaces the reply to one member.
    async function service(
      override: (m: DbusMessage) => object | undefined = () => undefined,
    ) {
      const items = new Map<string, Item>();
      const members: string[] = [];
      const senders: string[] = [];
      let next = 0;
      const reply = (signature: string, ...body: unknown[]) => ({
        signature,
        body,
      });
      const answer = (m: DbusMessage) => {
        const path = m.path as string;
        switch (m.member) {
          case "OpenSession":
            return reply("vo", { signature: "s", value: "" }, "/session");
          case "ReadAlias":
            return reply("o", COLLECTION);
          case "Get":
            return reply("v", { signature: "b", value: false });
          case "SearchItems": {
            const wanted = JSON.stringify(m.body[0]);
            const found = [...items].filter(([, i]) => i.attributes === wanted);
            return reply(
              "ao",
              found.map(([p]) => p),
            );
          }
          case "CreateItem": {
            const [properties, secret, replace] = m.body as [
              [string, Variant][],
              unknown[],
              boolean,
            ];
            const attributes = JSON.stringify(
              new Map(properties).get("org.freedesktop.Secret.Item.Attributes")
                ?.value,
            );
            const old = [...items].find(
              ([, i]) => i.attributes === attributes,
            )?.[0];
            const at = (replace && old) || `${COLLECTION}/${next++}`;
            items.set(at, { attributes, secret });
            return reply("oo", at, "/");
          }
          case "GetSecret":
            return reply("(oayays)", items.get(path)?.secret);
          case "Delete":
            items.delete(path);
            return reply("o", "/");
          default:
            return undefined;
        }
      };
      const connection = await connectDbus({
        env,
        onCall: (m) => {
          members.push(m.member as string);
          senders.push(m.sender as string);
          return override(m) ?? answer(m);
        },
      });
      open.push(connection);
      await connection.call({
        ...BUS,
        member: "RequestName",
        signature: "su",
        body: [SERVICE, 4],
      });
      return { connection, items, members, senders };
    }

    it("stores, replaces and deletes a token", async () => {
      const { items } = await service();
      await setToken("a", "first", { env });
      await setToken("a", "second ✓", { env });
      expect(await getToken("a", { env })).toBe("second ✓");
      expect([...items.values()].map((i) => i.attributes)).toEqual([
        JSON.stringify([
          ["service", "holk"],
          ["connection", "a"],
        ]),
      ]);
      await deleteToken("a", { env });
      expect(await getToken("a", { env })).toBeUndefined();
      expect(items.size).toBe(0);
    });

    it("deletes a missing item without an error", async () => {
      await service();
      await expect(deleteToken("none", { env })).resolves.toBeUndefined();
    });

    const calls = (o: Parameters<typeof getToken>[1] = { env }) => [
      () => getToken("a", o),
      () => setToken("a", "sekrit", o),
      () => deleteToken("a", o),
    ];

    async function rejectsAll(o?: Parameters<typeof getToken>[1]) {
      for (const run of calls(o)) {
        const error = await run().then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(KeyringError);
        expect((error as Error).message).toMatch(/^keyring not available: /);
        expect((error as Error).message).not.toContain("sekrit");
      }
    }

    it("rejects a locked collection without unlocking it", async () => {
      const { members } = await service((m) =>
        m.member === "Get"
          ? { signature: "v", body: [{ signature: "b", value: true }] }
          : undefined,
      );
      await rejectsAll();
      expect(members).not.toContain("SearchItems");
      expect(members).not.toContain("CreateItem");
      expect(members).not.toContain("Unlock");
      expect(members).not.toContain("Prompt");
    });

    it("rejects without a bus address", () => rejectsAll({ env: {} }));

    it("rejects without a Secret Service", () => rejectsAll());

    it("rejects without a default collection", async () => {
      await service((m) =>
        m.member === "ReadAlias" ? { signature: "o", body: ["/"] } : undefined,
      );
      await rejectsAll();
    });

    it("rejects a D-Bus error", async () => {
      await service(() => ({ errorName: "org.test.sekrit" }));
      await rejectsAll();
    });

    it("rejects a reply that asks for a prompt", async () => {
      const { members } = await service((m) => {
        const prompt = "/prompt/1";
        if (m.member === "SearchItems") {
          return { signature: "ao", body: [[`${COLLECTION}/0`]] };
        }
        if (m.member === "CreateItem") {
          return { signature: "oo", body: ["/", prompt] };
        }
        return m.member === "Delete"
          ? { signature: "o", body: [prompt] }
          : undefined;
      });
      for (const run of calls().slice(1)) {
        await expect(run()).rejects.toThrow(KeyringError);
      }
      expect(members).not.toContain("Prompt");
    });

    // The handler runs before the reply is sent, so this drops the reply.
    const silent = (m: DbusMessage) => {
      if (m.member === "OpenSession") m.flags = 1;
      return undefined;
    };

    it("rejects when there is no answer in time", async () => {
      await service(silent);
      await rejectsAll({ env, timeoutMs: 200 });
    });

    it("gives up after 5 seconds by default", async () => {
      const { members } = await service(silent);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        let error: unknown;
        getToken("a", { env }).catch((e: unknown) => {
          error = e;
        });
        while (!members.includes("OpenSession")) {
          await new Promise(setImmediate);
        }
        await vi.advanceTimersByTimeAsync(4999);
        expect(error).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(error).toBeInstanceOf(KeyringError);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each(["darwin", "win32"] as const)(
      "rejects on %s without a connection",
      async (platform) => {
        const { members } = await service();
        await rejectsAll({ env, platform });
        expect(members).toEqual([]);
      },
    );

    it("closes its connection, also on failure", async () => {
      let fail = false;
      const { connection, senders } = await service((m) =>
        fail && m.member === "SearchItems"
          ? { errorName: "org.test.Failed" }
          : undefined,
      );
      await getToken("a", { env });
      fail = true;
      await expect(getToken("a", { env })).rejects.toThrow();
      expect(new Set(senders).size).toBe(2);
      for (const name of new Set(senders)) {
        await vi.waitFor(async () =>
          expect(
            await connection.call({
              ...BUS,
              member: "NameHasOwner",
              signature: "s",
              body: [name],
            }),
          ).toEqual([false]),
        );
      }
    });
  },
);
