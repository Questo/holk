import { createConnection, type Socket } from "node:net";
import {
  DbusError,
  type DbusMessage,
  decodeMessage,
  encodeMessage,
} from "./dbus-message.js";

const ERROR = "org.freedesktop.DBus.Error.";

export interface DbusOptions {
  env?: Record<string, string | undefined>;
  // Deadline for connect, authentication and Hello.
  timeoutMs?: number;
  // Closes the connection, also while it opens.
  signal?: AbortSignal;
  // Undefined means there is no handler for the call.
  onCall?: (call: DbusMessage) => DbusResult | undefined;
  onSignal?: (signal: DbusMessage) => void;
  // Called once if a ready connection breaks. Not called after close().
  onClose?: (error: DbusError) => void;
  // For failures the connection survives.
  warn?: (message: string) => void;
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
      const file = decodeURIComponent(path ?? "");
      // A relative value such as "8080" would open a TCP port.
      if (!file.startsWith("/")) throw new Error();
      socket = createConnection(file);
    } catch {
      reject(new DbusError("no usable unix:path in DBUS_SESSION_BUS_ADDRESS"));
      return;
    }
    const pending = new Map<number, (reply: DbusMessage | DbusError) => void>();
    let serial = 0;
    let data = Buffer.alloc(0);
    let skip = 0;
    let authenticated = false;
    let ready = false;
    let closed: DbusError | undefined;

    const rejectOpen = (error: DbusError) => {
      for (const settle of pending.values()) settle(error);
      pending.clear();
    };
    const fail = (error: unknown, byClose?: boolean) => {
      if (closed) return;
      closed =
        error instanceof DbusError ? error : new DbusError(String(error));
      clearTimeout(deadline);
      o.signal?.removeEventListener("abort", abort);
      socket.destroy();
      rejectOpen(closed);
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

    const answer = (
      to: DbusMessage,
      result: DbusResult & { errorName?: string },
    ) => {
      if (to.flags & 1) return; // NO_REPLY_EXPECTED
      send({
        body: [],
        ...result,
        type: result.errorName ? 3 : 2,
        replySerial: to.serial,
        destination: to.sender,
      });
    };

    const receive = (m: DbusMessage) => {
      if (m.type === 1 || m.type === 4) {
        // A failing handler must not end the connection.
        try {
          if (m.type === 4) o.onSignal?.(m);
          else
            answer(m, o.onCall?.(m) ?? { errorName: `${ERROR}UnknownMethod` });
        } catch (error) {
          o.warn?.(`dbus ${m.member}: ${error}`);
          if (m.type === 1) answer(m, { errorName: `${ERROR}Failed` });
        }
      } else settle(m.replySerial, m);
    };

    const settle = (sent = 0, reply: DbusMessage | DbusError) => {
      pending.get(sent)?.(reply);
      pending.delete(sent);
    };

    const hello = () =>
      call({
        destination: "org.freedesktop.DBus",
        path: "/org/freedesktop/DBus",
        interface: "org.freedesktop.DBus",
        member: "Hello",
      }).then(([name]) => {
        ready = true;
        clearTimeout(deadline);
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
        // The rest of a skipped message is dropped as it arrives.
        const dropped = Math.min(skip, data.length);
        data = data.subarray(dropped);
        skip -= dropped;
        try {
          const decoded = decodeMessage(data);
          if (decoded === "need more") return;
          data = data.subarray(decoded.size);
          receive(decoded.message);
        } catch (error) {
          const { size, headerSize, header, message } = error as DbusError;
          if (!size) throw error;
          // Wait for the header: it says who to answer.
          if (!header && data.length < (headerSize ?? 0)) return;
          skip = size;
          o.warn?.(`dbus: skipped a message: ${message}`);
          if (header?.type === 1) {
            answer(header, { errorName: `${ERROR}Failed` });
          } else if (header) settle(header.replySerial, error as DbusError);
          // It may have been any open call's reply, so none can be left waiting.
          else rejectOpen(error as DbusError);
        }
      }
    };

    const deadline = setTimeout(
      () => fail("connect timed out"),
      o.timeoutMs ?? 5000,
    );
    const uid = Buffer.from(String(process.getuid?.())).toString("hex");
    socket.write(`\0AUTH EXTERNAL ${uid}\r\n`);
    // Before it is ready, the caller still waits for the promise to reject.
    const abort = () => (ready ? close() : fail("connection closed"));
    o.signal?.addEventListener("abort", abort);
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
