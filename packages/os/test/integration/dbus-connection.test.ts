import {
  type ChildProcess,
  execFile,
  spawn,
  spawnSync,
} from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { connectDbus, type DbusConnection } from "../../src/dbus-connection.js";

const missing = spawnSync("dbus-daemon", ["--version"]).error !== undefined;

const BUS = {
  destination: "org.freedesktop.DBus",
  path: "/org/freedesktop/DBus",
  interface: "org.freedesktop.DBus",
};

describe.skipIf(missing)("connectDbus on a private dbus-daemon", () => {
  let dir = "";
  let daemon: ChildProcess;
  // Only ever the private bus, never the DBUS_SESSION_BUS_ADDRESS of the user.
  let env: { DBUS_SESSION_BUS_ADDRESS: string };
  const open: DbusConnection[] = [];

  const connect = async (o: Parameters<typeof connectDbus>[0] = {}) => {
    const connection = await connectDbus({ ...o, env });
    open.push(connection);
    return connection;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "holk-bus-"));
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
    env = { DBUS_SESSION_BUS_ADDRESS: String(line).trim() };
  });

  afterAll(async () => {
    for (const connection of open) connection.close();
    if (daemon.exitCode === null && daemon.signalCode === null) {
      daemon.kill();
      await once(daemon, "exit");
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("gets a unique name from the address with a guid", async () => {
    expect(env.DBUS_SESSION_BUS_ADDRESS).toMatch(/^unix:path=.*,guid=/);
    expect((await connect()).name).toMatch(/^:\d+\.\d+$/);
  });

  it("calls between two clients: Echo, UnknownMethod and error names", async () => {
    const server = await connect({
      onCall: (m) =>
        m.member === "Echo"
          ? { signature: m.signature, body: m.body }
          : undefined,
    });
    const bare = await connect();
    const client = await connect();
    const target = { path: "/a", interface: "org.example.Test" };
    await expect(
      client.call({
        ...target,
        destination: server.name,
        member: "Echo",
        signature: "su",
        body: ["hei på deg", 7],
      }),
    ).resolves.toEqual(["hei på deg", 7]);
    for (const destination of [server.name, bare.name]) {
      await expect(
        client.call({ ...target, destination, member: "Nope" }),
      ).rejects.toThrow("org.freedesktop.DBus.Error.UnknownMethod");
    }
    await expect(
      client.call({ ...target, destination: "org.example.No", member: "X" }),
    ).rejects.toThrow("org.freedesktop.DBus.Error.ServiceUnknown");
  });

  it("receives NameOwnerChanged when another client comes and goes", async () => {
    const onSignal = vi.fn();
    const watcher = await connect({ onSignal });
    await watcher.call({
      ...BUS,
      member: "AddMatch",
      signature: "s",
      body: ["type='signal',member='NameOwnerChanged'"],
    });
    const other = await connect();
    const changed = (body: string[]) =>
      expect.objectContaining({ member: "NameOwnerChanged", body });
    await vi.waitFor(() =>
      expect(onSignal).toHaveBeenCalledWith(
        changed([other.name, "", other.name]),
      ),
    );
    other.close();
    await vi.waitFor(() =>
      expect(onSignal).toHaveBeenCalledWith(
        changed([other.name, other.name, ""]),
      ),
    );
  });

  // Needs `pnpm build`: a plain node child cannot load the .ts source.
  it("lets a process exit after close, also with an open call", async () => {
    const module = new URL("../../dist/dbus-connection.js", import.meta.url);
    const script = `
      import { connectDbus } from ${JSON.stringify(module.href)};
      const silent = await connectDbus({ onCall: () => undefined });
      const c = await connectDbus();
      const open = c.call({ destination: silent.name, path: "/a", member: "X" });
      c.close();
      silent.close();
      await open.catch((e) => process.stdout.write(e.message));
      await connectDbus({ env: {} }).catch(() => {});
    `;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--input-type=module", "-e", script],
      { env: { ...process.env, ...env }, timeout: 4000 },
    );
    expect(stdout).toBe("connection closed");
  });

  it("stays connected after failing handlers and messages over 1 MiB", async () => {
    const onClose = vi.fn();
    const warn = vi.fn();
    const server = await connect({
      onClose,
      warn,
      onCall: (m) => {
        if (m.member === "Throws") throw new Error("handler");
        const size = m.member === "Big" ? 2 ** 21 : 1;
        return { signature: "ay", body: [Buffer.alloc(size)] };
      },
    });
    const client = await connect({ onClose, warn });
    const target = { destination: server.name, path: "/a" };
    const failed = "org.freedesktop.DBus.Error.Failed";
    await expect(client.call({ ...target, member: "Throws" })).rejects.toThrow(
      failed,
    );
    // Too long as a call: the server skips it and answers Failed.
    await expect(
      client.call({
        ...target,
        member: "Fine",
        signature: "ay",
        body: [Buffer.alloc(2 ** 21)],
      }),
    ).rejects.toThrow(failed);
    // Too long as a reply: the caller skips it and rejects that call.
    await expect(client.call({ ...target, member: "Big" })).rejects.toThrow(
      "message too long",
    );
    await expect(client.call({ ...target, member: "Fine" })).resolves.toEqual([
      [0],
    ]);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(onClose).not.toHaveBeenCalled();
  });

  // Last: it stops the bus.
  it("reports once when the bus goes away", async () => {
    const onClose = vi.fn();
    const connection = await connect({ onClose });
    daemon.kill();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    await expect(connection.call({ ...BUS, member: "GetId" })).rejects.toThrow(
      "connection closed",
    );
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("connectDbus against a peer that fails during connect", () => {
  it.each([
    ["hangs up during authentication", ""],
    ["sends a broken message after OK", "OK 1\r\ngarbage garbage!"],
    ["sends an endless authentication line", "x".repeat(5000)],
  ])("rejects when the peer %s", async (_, reply) => {
    const dir = mkdtempSync(join(tmpdir(), "holk-bus-"));
    const path = join(dir, "bus");
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", () => (reply ? socket.write(reply) : socket.end()));
    });
    await new Promise<void>((done) => server.listen(path, done));
    try {
      await expect(
        connectDbus({
          env: { DBUS_SESSION_BUS_ADDRESS: `unix:path=${path}` },
        }),
      ).rejects.toMatchObject({ name: "DbusError" });
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
