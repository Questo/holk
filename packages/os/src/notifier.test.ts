import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type DbusMessage,
  decodeMessage,
  encodeMessage,
} from "./dbus-message.js";
import { type NotifierOptions, startNotifier } from "./index.js";

const NAME = "org.freedesktop.Notifications";
const URL = "https://example.com/pr/1";
const message = { title: "Title", body: "Body", url: URL, id: "news-1" };

// A bus and notification server in one. Only ever this one: the real bus would
// show notifications on the desktop.
let server: Server;
let dir = "";
let env: { DBUS_SESSION_BUS_ADDRESS: string };
let sockets: Socket[] = [];
let received: DbusMessage[] = [];
let capabilities: string[] = [];
// What the server does with a Notify call.
let answer: "reply" | "error" | "silent" = "reply";
// Signals sent in the same write as the next Notify reply.
let together: [string, unknown[]][] = [];
let serial = 0;
const stops: (() => void)[] = [];
const warn = vi.fn();
const onClick = vi.fn();

const encode = (m: Partial<DbusMessage>) =>
  encodeMessage({ type: 2, flags: 0, serial: ++serial, body: [], ...m });

const signalBytes = (member: string, body: unknown[]) =>
  encode({
    type: 4,
    path: "/org/freedesktop/Notifications",
    interface: NAME,
    member,
    signature: member === "ActionInvoked" ? "us" : "uu",
    body,
  });

const signal = (member: string, ...body: unknown[]) =>
  sockets.at(-1)?.write(signalBytes(member, body));

function handle(socket: Socket, m: DbusMessage) {
  const reply = (signature?: string, body: unknown[] = []) =>
    encode({ replySerial: m.serial, signature, body });
  if (m.member === "Hello") socket.write(reply("s", [":1.7"]));
  else if (m.member === "AddMatch") socket.write(reply());
  else if (m.member === "GetCapabilities") {
    socket.write(reply("as", [capabilities]));
  } else if (answer === "error") {
    const errorName = "org.freedesktop.DBus.Error.ServiceUnknown";
    socket.write(encode({ type: 3, replySerial: m.serial, errorName }));
  } else if (answer === "reply") {
    const id = calls("Notify").length;
    const signals = together.splice(0).map((s) => signalBytes(...s));
    socket.write(Buffer.concat([reply("u", [id]), ...signals]));
  }
}

const calls = (member: string) => received.filter((m) => m.member === member);

beforeEach(async () => {
  warn.mockReset();
  onClick.mockReset();
  sockets = [];
  received = [];
  capabilities = ["actions", "body"];
  answer = "reply";
  together = [];
  dir = mkdtempSync(join(tmpdir(), "holk-notify-"));
  const path = join(dir, "bus");
  env = { DBUS_SESSION_BUS_ADDRESS: `unix:path=${path}` };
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
        if (line === "BEGIN") begun = true;
        else socket.write("OK 1234\r\n");
      }
      for (;;) {
        const decoded = decodeMessage(data);
        if (decoded === "need more") return;
        data = data.subarray(decoded.size);
        received.push(decoded.message);
        handle(socket, decoded.message);
      }
    });
  });
  await new Promise<void>((done) => server.listen(path, done));
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const socket of sockets) socket.destroy();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

function start(options: Partial<NotifierOptions> = {}) {
  const notifier = startNotifier({
    warn,
    onClick,
    env,
    platform: "linux",
    ...options,
  });
  stops.push(notifier.stop);
  return notifier;
}

const settle = () => new Promise((done) => setTimeout(done, 100));
const sent = (count = 1) =>
  vi.waitFor(() => expect(calls("Notify")).toHaveLength(count));

// Sends and waits until the notifier has the server's id.
async function shown(
  notifier: ReturnType<typeof start>,
  m: Parameters<ReturnType<typeof start>["notify"]>[0] = message,
  count = 1,
) {
  notifier.notify(m);
  await sent(count);
  await settle();
}

describe("startNotifier", () => {
  it("does not connect before the first notify", async () => {
    start();
    await settle();
    expect(sockets).toHaveLength(0);
  });

  it("uses one connection, also for calls made while it opens", async () => {
    const notifier = start();
    notifier.notify(message);
    notifier.notify(message);
    await sent(2);
    await shown(notifier, message, 3);
    expect(sockets).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("calls Notify with title, body and the default action", async () => {
    await shown(start());
    const [call] = calls("Notify");
    expect(call).toMatchObject({
      destination: NAME,
      path: "/org/freedesktop/Notifications",
      interface: NAME,
      signature: "susssasa{sv}i",
    });
    expect(call?.body).toEqual([
      "Holk",
      0,
      "",
      "Title",
      "Body",
      ["default", "Open"],
      [],
      -1,
    ]);
  });

  it("adds a match rule for broadcast signals", async () => {
    await shown(start());
    expect(calls("AddMatch")[0]?.body).toEqual([
      `type='signal',sender='${NAME}',interface='${NAME}'`,
    ]);
  });

  it("calls onClick with url and id of the clicked message", async () => {
    const notifier = start();
    await shown(notifier);
    await shown(notifier, { title: "t", body: "b", url: `${URL}2` }, 2);
    signal("ActionInvoked", 2, "default");
    signal("ActionInvoked", 1, "default");
    await vi.waitFor(() => expect(onClick).toHaveBeenCalledTimes(2));
    expect(onClick.mock.calls).toStrictEqual([
      [{ url: `${URL}2` }],
      [{ url: URL, id: "news-1" }],
    ]);
  });

  it("handles a click that arrives together with the reply", async () => {
    together = [["ActionInvoked", [1, "default"]]];
    start().notify(message);
    await vi.waitFor(() => expect(onClick).toHaveBeenCalledOnce());
  });

  it("ignores an unknown id, another action and a closed notification", async () => {
    const notifier = start();
    await shown(notifier);
    signal("ActionInvoked", 99, "default");
    signal("ActionInvoked", 1, "other");
    await settle();
    expect(onClick).not.toHaveBeenCalled();
    signal("NotificationClosed", 1, 2);
    signal("ActionInvoked", 1, "default");
    await settle();
    expect(onClick).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("forgets ids and capabilities when the server restarts", async () => {
    const notifier = start();
    await shown(notifier);
    expect(calls("AddMatch").map((m) => m.body[0])).toContain(
      `type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged',arg0='${NAME}'`,
    );
    capabilities = ["body-markup"];
    sockets[0]?.write(
      encode({
        type: 4,
        sender: "org.freedesktop.DBus",
        path: "/org/freedesktop/DBus",
        interface: "org.freedesktop.DBus",
        member: "NameOwnerChanged",
        signature: "sss",
        body: [NAME, ":1.2", ":1.3"],
      }),
    );
    await settle();
    signal("ActionInvoked", 1, "default");
    await settle();
    expect(onClick).not.toHaveBeenCalled();
    await shown(notifier, { ...message, body: "<" }, 2);
    expect(calls("Notify")[1]?.body[4]).toBe("&lt;");
    expect(sockets).toHaveLength(1);
  });

  const text = { title: "a\0<b>&", body: "x\0 <i> & y", url: URL };

  it("removes NUL and keeps the body without body-markup", async () => {
    await shown(start(), text);
    expect(calls("Notify")[0]?.body.slice(3, 5)).toEqual([
      "a<b>&",
      "x <i> & y",
    ]);
  });

  it("escapes the body, not the title, with body-markup", async () => {
    capabilities = ["body-markup"];
    // No actions capability here: the notification is still sent.
    await shown(start(), text);
    expect(calls("Notify")[0]?.body.slice(3, 5)).toEqual([
      "a<b>&",
      "x &lt;i&gt; &amp; y",
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  const failed = async (count: number) => {
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(count));
    await settle();
    expect(warn).toHaveBeenCalledTimes(count);
    for (const [text] of warn.mock.calls) {
      expect(text).toMatch(/^notify: /);
      expect(text).not.toMatch(/Title|Body|example/);
    }
  };

  it("warns once per notification when there is no bus", async () => {
    const notifier = start({
      env: { DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(dir, "none")}` },
    });
    expect(() => notifier.notify(message)).not.toThrow();
    notifier.notify(message);
    await failed(2);
  });

  it("warns once per error reply and recovers", async () => {
    answer = "error";
    const notifier = start();
    notifier.notify(message);
    await failed(1);
    answer = "reply";
    await shown(notifier, message, 2);
    await failed(1);
  });

  it("warns once when there is no answer in time", async () => {
    answer = "silent";
    start({ timeoutMs: 200 }).notify(message);
    expect(warn).not.toHaveBeenCalled();
    await failed(1);
  });

  it("opens a new connection after the old one breaks", async () => {
    const notifier = start();
    await shown(notifier);
    sockets[0]?.destroy();
    await settle();
    await shown(notifier, message, 2);
    expect(sockets).toHaveLength(2);
    signal("ActionInvoked", 1, "default");
    signal("ActionInvoked", 2, "default");
    await settle();
    expect(onClick).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns once on another platform and does not connect", async () => {
    const notifier = start({ platform: "darwin" });
    notifier.notify(message);
    notifier.notify(message);
    await settle();
    notifier.stop();
    expect(sockets).toHaveLength(0);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "notify: only Linux is supported",
    );
  });

  it("closes on stop and ignores a later notify", async () => {
    const notifier = start();
    await shown(notifier);
    const closed = vi.fn();
    sockets[0]?.on("close", closed);
    notifier.stop();
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    notifier.notify(message);
    await settle();
    expect(calls("Notify")).toHaveLength(1);
    expect(sockets).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("closes on stop while the connection opens", async () => {
    // A bus that never answers, so the connection stays in opening.
    server.removeAllListeners("connection");
    const closed = vi.fn();
    server.on("connection", (socket) => {
      sockets.push(socket);
      socket.resume();
      socket.on("close", closed);
    });
    const notifier = start();
    notifier.notify(message);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    notifier.stop();
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    await settle();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error(URL);
      },
    ],
    ["rejects", () => Promise.reject(new Error(URL))],
  ])("warns without the URL when onClick %s", async (_name, fail) => {
    onClick.mockImplementationOnce(fail);
    const notifier = start();
    await shown(notifier);
    signal("ActionInvoked", 1, "default");
    await failed(1);
    signal("ActionInvoked", 1, "default");
    await vi.waitFor(() => expect(onClick).toHaveBeenCalledTimes(2));
  });
});
