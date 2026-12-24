import { createConnection, type Socket } from "node:net";
import {
  DbusError,
  type DbusMessage,
  decodeMessage,
  encodeMessage,
} from "./dbus-message.js";

export interface DbusOptions {
  env?: Record<string, string | undefined>;
  // Undefined means there is no handler for the call.
  onCall?: (call: DbusMessage) => DbusResult | undefined;
  onSignal?: (signal: DbusMessage) => void;
  // Called once if a ready connection breaks. Not called after close().
  onClose?: (error: DbusError) => void;
}

export type DbusResult = { signature?: string; body?: unknown[] };

export type DbusCall = Pick<
  DbusMessage,
  "destination" | "path" | "interface" | "member" | "signature"
> & { body?: unknown[] };

export interface DbusConnection {
  name: string;
  call(message: DbusCall): Promise<unknown[]>;
  close(): void;
}

export function connectDbus(o: DbusOptions = {}): Promise<DbusConnection> {
  return new Promise((resolve, reject) => {
    const address = (o.env ?? process.env).DBUS_SESSION_BUS_ADDRESS ?? "";
    const path = /(?:^|;)unix:(?:[^;]*,)?path=([^,;]+)/.exec(address)?.[1];
    let socket: Socket;
    try {
      // Also throws for the empty path of an unset or unsupported address.
      socket = createConnection(decodeURIComponent(path ?? ""));
    } catch {
      reject(new DbusError("no usable unix:path in DBUS_SESSION_BUS_ADDRESS"));
      return;
    }
    const pending = new Map<number, (reply: DbusMessage | DbusError) => void>();
    let serial = 0;
    let data = Buffer.alloc(0);
    let authenticated = false;
    let ready = false;
    let closed: DbusError | undefined;

    const fail = (error: unknown, byClose?: boolean) => {
      if (closed) return;
      closed =
        error instanceof DbusError ? error : new DbusError(String(error));
      socket.destroy();
      for (const settle of pending.values()) settle(closed);
      pending.clear();
      if (byClose) return;
      if (ready) o.onClose?.(closed);
      else reject(closed);
    };
    const close = () => fail("connection closed", true);

    const send = (m: Omit<DbusMessage, "serial" | "flags">) => {
      socket.write(encodeMessage({ ...m, flags: 0, serial: ++serial }));
      return serial;
    };
    const call = (message: DbusCall) =>
      new Promise<unknown[]>((done, failed) => {
        if (closed) {
          failed(closed);
          return;
        }
        const sent = send({ body: [], ...message, type: 1 });
        pending.set(sent, (reply) => {
          if (reply instanceof DbusError) failed(reply);
          else if (reply.type === 3) failed(new DbusError(reply.errorName));
          else done(reply.body);
        });
      });

    const receive = (m: DbusMessage) => {
      if (m.type === 4) o.onSignal?.(m);
      else if (m.type === 1) {
        const result = o.onCall?.(m);
        if (m.flags & 1) return; // NO_REPLY_EXPECTED
        const unknown = "org.freedesktop.DBus.Error.UnknownMethod";
        send({
          type: result ? 2 : 3,
          errorName: result ? undefined : unknown,
          body: [],
          ...result,
          replySerial: m.serial,
          destination: m.sender,
        });
      } else {
        pending.get(m.replySerial ?? 0)?.(m);
        pending.delete(m.replySerial ?? 0);
      }
    };

    const hello = () =>
      call({
        destination: "org.freedesktop.DBus",
        path: "/org/freedesktop/DBus",
        interface: "org.freedesktop.DBus",
        member: "Hello",
      }).then(([name]) => {
        ready = true;
        resolve({ name: name as string, call, close });
      }, fail);

    const read = (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      if (!authenticated) {
        const at = data.indexOf("\r\n");
        // The bound stops a peer that never ends its line.
        if (at < 0 && data.length < 4096) return;
        if (at < 0 || data.toString("latin1", 0, 3) !== "OK ") {
          throw new DbusError("authentication refused");
        }
        data = data.subarray(at + 2);
        authenticated = true;
        socket.write("BEGIN\r\n");
        void hello();
      }
      while (!closed) {
        const decoded = decodeMessage(data);
        if (decoded === "need more") return;
        data = data.subarray(decoded.size);
        receive(decoded.message);
      }
    };

    const uid = Buffer.from(String(process.getuid?.())).toString("hex");
    socket.write(`\0AUTH EXTERNAL ${uid}\r\n`);
    socket.on("error", fail);
    socket.on("close", () => fail("connection closed"));
    socket.on("data", (chunk) => {
      // A decode error leaves the stream position unknown, so it is fatal.
      try {
        read(chunk);
      } catch (error) {
        fail(error);
      }
    });
  });
}
