import { connectDbus, type DbusConnection } from "./dbus-connection.js";
import type { DbusMessage } from "./dbus-message.js";

const NAME = "org.freedesktop.Notifications";
const SERVER = {
  destination: NAME,
  path: "/org/freedesktop/Notifications",
  interface: NAME,
};

export interface NotifierOptions {
  warn: (message: string) => void;
  onClick: (click: { url: string; id?: string }) => void;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

type Notification = { title: string; body: string; url: string; id?: string };

export function startNotifier(o: NotifierOptions): {
  notify(m: Notification): void;
  stop(): void;
} {
  if ((o.platform ?? process.platform) !== "linux") {
    o.warn("notify: only Linux is supported");
    return { notify: () => {}, stop: () => {} };
  }
  const timeoutMs = o.timeoutMs ?? 5000;
  const stopped = new AbortController();
  // The server's notification id to what a click reports.
  const shown = new Map<number, { url: string; id?: string }>();
  let opening: Promise<DbusConnection> | undefined;
  let markup: Promise<boolean> | undefined;
  // The server's ids mean nothing on another connection.
  const forget = () => {
    opening = markup = undefined;
    shown.clear();
  };

  const onSignal = (signal: DbusMessage) => {
    const { sender, interface: from, member, body } = signal;
    // A new server counts from 1 again and may read the body differently.
    if (
      sender === "org.freedesktop.DBus" &&
      member === "NameOwnerChanged" &&
      body[0] === NAME
    ) {
      shown.clear();
      markup = undefined;
    }
    if (from !== NAME) return;
    const [serverId, action] = body as [number, unknown];
    const click = shown.get(serverId);
    if (member === "NotificationClosed") shown.delete(serverId);
    if (member !== "ActionInvoked" || action !== "default" || !click) return;
    // The error is not logged: it may hold the URL.
    void Promise.resolve()
      .then(() => o.onClick({ ...click }))
      .catch(() => o.warn("notify: the click handler failed"));
  };

  const open = async () => {
    const bus = await connectDbus({
      env: o.env,
      timeoutMs,
      signal: stopped.signal,
      // Later, so that the id from a reply in the same read is stored first.
      onSignal: (signal) => setImmediate(onSignal, signal),
      onClose: forget,
    });
    try {
      for (const rule of [
        // For servers that broadcast the signals.
        `type='signal',sender='${NAME}',interface='${NAME}'`,
        // For a server that restarts.
        `type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged',arg0='${NAME}'`,
      ]) {
        await bus.call({
          destination: "org.freedesktop.DBus",
          path: "/org/freedesktop/DBus",
          interface: "org.freedesktop.DBus",
          member: "AddMatch",
          signature: "s",
          body: [rule],
        });
      }
    } catch (error) {
      bus.close();
      throw error;
    }
    return bus;
  };

  const send = async ({ title, body, url, id }: Notification) => {
    opening ??= open().catch((error) => {
      opening = undefined;
      throw error;
    });
    const bus = await opening;
    markup ??= bus
      .call({ ...SERVER, member: "GetCapabilities" })
      .then(([all]) => (all as string[]).includes("body-markup"));
    const escaping = await markup;
    // A NUL makes the bus close the connection.
    let text = body.replaceAll("\0", "");
    if (escaping) {
      text = text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
    }
    const [serverId] = await bus.call({
      ...SERVER,
      member: "Notify",
      signature: "susssasa{sv}i",
      body: [
        "Holk",
        0,
        "",
        title.replaceAll("\0", ""),
        text,
        ["default", "Open"],
        [],
        -1,
      ],
    });
    shown.set(serverId as number, { url, ...(id !== undefined && { id }) });
  };

  return {
    notify(m) {
      if (stopped.signal.aborted) return;
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(reject, timeoutMs, "no answer in time");
      });
      Promise.race([send(m), late])
        .catch((error) => {
          // Ask again: a call that never gets an answer must not stay cached.
          markup = undefined;
          if (!stopped.signal.aborted) o.warn(`notify: ${error}`);
        })
        .finally(() => clearTimeout(timer));
    },
    stop: () => stopped.abort(),
  };
}
