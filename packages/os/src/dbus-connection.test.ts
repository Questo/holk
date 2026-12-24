import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectDbus } from "./dbus-connection.js";
import {
  DbusError,
  type DbusMessage,
  decodeMessage,
  encodeMessage,
} from "./dbus-message.js";

type Bus = {
  env: { DBUS_SESSION_BUS_ADDRESS: string };
  lines: string[];
  received: DbusMessage[];
  send(message: Partial<DbusMessage>): void;
  socket(): Socket;
};

let server: Server | undefined;
let dir = "";
const sockets: Socket[] = [];

afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
  server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// A bus that accepts the client, answers Hello and records the rest.
async function fakeBus(
  auth = "OK 1234",
  onMessage: (bus: Bus, m: DbusMessage) => void = () => {},
): Promise<Bus> {
  dir = mkdtempSync(join(tmpdir(), "holk-dbus-"));
  const path = join(dir, "bus");
  let serial = 100;
  const bus: Bus = {
    env: { DBUS_SESSION_BUS_ADDRESS: `unix:path=${path},guid=abcd` },
    lines: [],
    received: [],
    send: (message) => {
      bus.socket().write(
        encodeMessage({
          type: 4,
          flags: 0,
          serial: serial++,
          body: [],
          ...message,
        }),
      );
    },
    socket: () => sockets[0] as Socket,
  };
  server = createServer((socket) => {
    sockets.push(socket);
    let data = Buffer.alloc(0);
    let begun = false;
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      data = Buffer.concat([data, chunk]);
      while (!begun) {
        const end = data.indexOf("\r\n");
        if (end < 0) return;
        const line = data.toString("latin1", 0, end);
        data = data.subarray(end + 2);
        bus.lines.push(line);
        if (line === "BEGIN") begun = true;
        else socket.write(`${auth}\r\n`);
      }
      for (;;) {
        const decoded = decodeMessage(data);
        if (decoded === "need more") return;
        data = data.subarray(decoded.size);
        const { message } = decoded;
        bus.received.push(message);
        if (message.member === "Hello") {
          bus.send({
            type: 2,
            replySerial: message.serial,
            signature: "s",
            body: [":1.7"],
          });
        } else onMessage(bus, message);
      }
    });
  });
  await new Promise<void>((done) => server?.listen(path, done));
  return bus;
}

describe("connectDbus", () => {
  // First, so that no socket of an earlier test is still closing.
  it("leaves no handle that keeps the process alive after close", async () => {
    const bus = await fakeBus();
    const handles = () =>
      process.getActiveResourcesInfo().filter((type) => type === "PipeWrap")
        .length;
    const before = handles();
    const connection = await connectDbus({ env: bus.env });
    connection.close();
    await vi.waitFor(() => expect(handles()).toBe(before));
  });

  it("authenticates with EXTERNAL, calls Hello and gets a unique name", async () => {
    const bus = await fakeBus();
    const connection = await connectDbus({ env: bus.env });
    expect(connection.name).toBe(":1.7");
    const uid = Buffer.from(String(process.getuid?.())).toString("hex");
    expect(bus.lines).toEqual([`\0AUTH EXTERNAL ${uid}`, "BEGIN"]);
    expect(bus.received[0]).toMatchObject({
      destination: "org.freedesktop.DBus",
      path: "/org/freedesktop/DBus",
      interface: "org.freedesktop.DBus",
      member: "Hello",
    });
  });

  it("resolves a call with the reply body and rejects with the error name", async () => {
    const bus = await fakeBus("OK 1234", (b, m) => {
      b.send(
        m.member === "Good"
          ? { type: 2, replySerial: m.serial, signature: "u", body: [42] }
          : { type: 3, replySerial: m.serial, errorName: "org.example.Nope" },
      );
    });
    const connection = await connectDbus({ env: bus.env });
    const target = { destination: "org.example", path: "/a" };
    await expect(
      connection.call({ ...target, member: "Good" }),
    ).resolves.toEqual([42]);
    await expect(connection.call({ ...target, member: "Bad" })).rejects.toThrow(
      "org.example.Nope",
    );
  });

  it("answers an incoming call with the handler result, else UnknownMethod", async () => {
    const bus = await fakeBus();
    await connectDbus({
      env: bus.env,
      onCall: (m) =>
        m.member === "Ping" ? { signature: "s", body: ["pong"] } : undefined,
    });
    const call = { type: 1, sender: ":1.9", path: "/a" };
    bus.send({ ...call, serial: 5, member: "Ping", flags: 1 });
    bus.send({ ...call, serial: 6, member: "Ping" });
    bus.send({ ...call, serial: 7, member: "Other" });
    await vi.waitFor(() => expect(bus.received).toHaveLength(3));
    // serial 5 asked for no reply
    expect(bus.received.slice(1)).toMatchObject([
      { type: 2, replySerial: 6, destination: ":1.9", body: ["pong"] },
      {
        type: 3,
        replySerial: 7,
        destination: ":1.9",
        errorName: "org.freedesktop.DBus.Error.UnknownMethod",
      },
    ]);
  });

  it("answers Failed for a failing handler and keeps reading", async () => {
    const bus = await fakeBus();
    const onClose = vi.fn();
    const warn = vi.fn();
    await connectDbus({
      env: bus.env,
      onClose,
      warn,
      onSignal: () => {
        throw new Error("listener");
      },
      onCall: (m) => {
        if (m.member === "Throws") throw new Error("handler");
        if (m.member === "Unencodable") return { signature: "s", body: [] };
        return {};
      },
    });
    const call = { type: 1, sender: ":1.9", path: "/a" };
    bus.send({ path: "/a", interface: "org.example", member: "Changed" });
    bus.send({ ...call, serial: 5, member: "Throws" });
    bus.send({ ...call, serial: 6, member: "Unencodable" });
    bus.send({ ...call, serial: 7, member: "Fine" });
    await vi.waitFor(() => expect(bus.received).toHaveLength(4));
    const errorName = "org.freedesktop.DBus.Error.Failed";
    expect(bus.received.slice(1)).toMatchObject([
      { type: 3, replySerial: 5, errorName },
      { type: 3, replySerial: 6, errorName },
      { type: 2, replySerial: 7 },
    ]);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(onClose).not.toHaveBeenCalled();
  });

  // An int16 argument, type `n`, which the codec does not know.
  const int16 = (message: Partial<DbusMessage>) => {
    const bytes = encodeMessage({
      type: 4,
      flags: 0,
      serial: 50,
      signature: "u",
      body: [1],
      ...message,
    });
    bytes[bytes.indexOf("\x01g\0\x01u\0", 0, "latin1") + 4] = "n".charCodeAt(0);
    return bytes;
  };
  const tooLong = (message: Partial<DbusMessage>) =>
    encodeMessage({
      type: 4,
      flags: 0,
      serial: 51,
      signature: "ay",
      body: [Buffer.alloc(2 ** 20)],
      ...message,
    });

  it.each([
    ["an unknown type", int16],
    ["more than 1 MiB", tooLong],
  ])("survives a message with %s", async (_, bad) => {
    const bus = await fakeBus("OK 1234", (b, m) => {
      // The reply to the open call cannot be decoded either.
      if (m.member === "Wait") {
        b.socket().write(bad({ type: 2, replySerial: m.serial }));
      }
    });
    const onClose = vi.fn();
    const warn = vi.fn();
    const connection = await connectDbus({
      env: bus.env,
      onClose,
      warn,
      onCall: () => ({}),
    });
    const call = { type: 1, sender: ":1.9", path: "/a", member: "Bad" };
    bus.socket().write(bad(call));
    bus.send({ ...call, serial: 7 });
    await vi.waitFor(() => expect(bus.received).toHaveLength(3));
    expect(bus.received.slice(1)).toMatchObject([
      { type: 3, destination: ":1.9", errorName: expect.any(String) },
      { type: 2, replySerial: 7 },
    ]);
    await expect(connection.call({ member: "Wait" })).rejects.toThrow(
      DbusError,
    );
    expect(warn).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("rejects open calls when a skipped header does not say which", async () => {
    const bus = await fakeBus("OK 1234", (b, m) => {
      if (m.member !== "Second") return;
      const bytes = encodeMessage({
        type: 2,
        flags: 0,
        serial: 60,
        replySerial: m.serial,
        body: [],
      });
      // The reply serial field becomes an int16, so the header is unreadable.
      bytes[bytes.indexOf("\x05\x01u\0", 0, "latin1") + 2] = "n".charCodeAt(0);
      b.socket().write(bytes);
    });
    const onClose = vi.fn();
    const warn = vi.fn();
    const connection = await connectDbus({ env: bus.env, onClose, warn });
    const results = await Promise.allSettled([
      connection.call({ member: "First" }),
      connection.call({ member: "Second" }),
    ]);
    expect(results).toMatchObject([
      { status: "rejected", reason: { name: "DbusError" } },
      { status: "rejected", reason: { name: "DbusError" } },
    ]);
    expect(warn).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("waits for the header of a long message before it answers", async () => {
    const bus = await fakeBus();
    await connectDbus({ env: bus.env });
    const bytes = tooLong({ type: 1, sender: ":1.9", path: "/a", member: "B" });
    bus.socket().write(bytes.subarray(0, 20));
    await new Promise((done) => setTimeout(done, 20));
    bus.socket().write(bytes.subarray(20));
    await vi.waitFor(() => expect(bus.received).toHaveLength(2));
    expect(bus.received[1]).toMatchObject({ type: 3, destination: ":1.9" });
  });

  it("passes a signal to the listener", async () => {
    const bus = await fakeBus();
    const onSignal = vi.fn();
    await connectDbus({ env: bus.env, onSignal });
    bus.send({ path: "/a", interface: "org.example", member: "Changed" });
    await vi.waitFor(() =>
      expect(onSignal).toHaveBeenCalledWith(
        expect.objectContaining({ member: "Changed" }),
      ),
    );
  });

  it.each([
    ["unset", undefined],
    ["tcp", "tcp:host=127.0.0.1,port=1"],
    ["abstract", "unix:abstract=/tmp/x"],
    ["badly escaped", "unix:path=%zz"],
    ["without a socket", "unix:path=/nonexistent/holk-bus"],
  ])("rejects when the address is %s", async (_, address) => {
    await expect(
      connectDbus({ env: { DBUS_SESSION_BUS_ADDRESS: address } }),
    ).rejects.toThrow(DbusError);
  });

  it.each(["unix:path=8080", "unix:path=", "unix:path=bus"])(
    "rejects %s without opening a connection",
    async (address) => {
      await expect(
        connectDbus({ env: { DBUS_SESSION_BUS_ADDRESS: address } }),
      ).rejects.toThrow("no usable unix:path");
    },
  );

  it.each([
    ["authentication", "WAIT"],
    ["Hello", "OK 1234"],
  ])("rejects when %s gets no answer", async (step, auth) => {
    // A bus that is silent from the given step on.
    dir = mkdtempSync(join(tmpdir(), "holk-dbus-"));
    const path = join(dir, "bus");
    server = createServer((socket) => {
      sockets.push(socket);
      socket.resume();
      if (step === "Hello") {
        socket.once("data", () => socket.write(`${auth}\r\n`));
      }
    });
    await new Promise<void>((done) => server?.listen(path, done));
    await expect(
      connectDbus({
        env: { DBUS_SESSION_BUS_ADDRESS: `unix:path=${path}` },
        timeoutMs: 50,
      }),
    ).rejects.toThrow("connect timed out");
    await vi.waitFor(() => expect(sockets[0]?.destroyed).toBe(true));
  });

  it("rejects when authentication is refused", async () => {
    const bus = await fakeBus("REJECTED EXTERNAL");
    await expect(connectDbus({ env: bus.env })).rejects.toThrow(
      "authentication refused",
    );
  });

  it.each([
    ["a broken message", (bus: Bus) => bus.socket().write("garbage garbage!")],
    ["a closed connection", (bus: Bus) => bus.socket().end()],
  ])("reports %s once and rejects open calls", async (_, breakIt) => {
    const bus = await fakeBus("OK 1234", (b) => breakIt(b));
    const onClose = vi.fn();
    const connection = await connectDbus({ env: bus.env, onClose });
    await expect(connection.call({ member: "Wait" })).rejects.toThrow(
      DbusError,
    );
    await expect(connection.call({ member: "Late" })).rejects.toThrow(
      DbusError,
    );
    connection.close();
    await vi.waitFor(() => expect(bus.socket().destroyed).toBe(true));
    expect(onClose).toHaveBeenCalledExactlyOnceWith(expect.any(DbusError));
  });

  it("rejects open calls on close without reporting an error", async () => {
    const bus = await fakeBus();
    const onClose = vi.fn();
    const connection = await connectDbus({ env: bus.env, onClose });
    const open = expect(connection.call({ member: "Wait" })).rejects.toThrow(
      "connection closed",
    );
    connection.close();
    await open;
    await vi.waitFor(() => expect(bus.socket().destroyed).toBe(true));
    expect(onClose).not.toHaveBeenCalled();
  });
});
