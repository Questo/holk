import {
  connectDbus,
  type DbusConnection,
  type DbusResult,
} from "./dbus-connection.js";
import type { DbusMessage, Variant } from "./dbus-message.js";
import { ICON_RGBA } from "./tray-icon.js";

const WATCHER = "org.kde.StatusNotifierWatcher";
const ITEM_PATH = "/StatusNotifierItem";
const MENU_PATH = "/MenuBar";

const variant = (signature: string, value: unknown): Variant => ({
  signature,
  value,
});

function itemProperties(): Map<string, Variant> {
  const rgba = Buffer.from(ICON_RGBA, "base64");
  // ARGB32 in network byte order: alpha moves to the front of each pixel.
  const argb = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    argb[i] = rgba[i + 3] as number;
    rgba.copy(argb, i + 1, i, i + 3);
  }
  return new Map([
    ["Category", variant("s", "ApplicationStatus")],
    ["Id", variant("s", "holk")],
    ["Title", variant("s", "Holk")],
    ["Status", variant("s", "Active")],
    ["IconPixmap", variant("a(iiay)", [[32, 32, argb]])],
    ["Menu", variant("o", MENU_PATH)],
    ["ItemIsMenu", variant("b", false)],
  ]);
}

function properties(
  call: DbusMessage,
  all: Map<string, Variant>,
): DbusResult | undefined {
  if (call.interface !== "org.freedesktop.DBus.Properties") return;
  if (call.member === "GetAll") return { signature: "a{sv}", body: [all] };
  const value = all.get(call.body[1] as string);
  if (call.member === "Get" && value) return { signature: "v", body: [value] };
}

const MENU_PROPERTIES = new Map([
  ["Version", variant("u", 3)],
  ["TextDirection", variant("s", "ltr")],
  ["Status", variant("s", "normal")],
  ["IconThemePath", variant("as", [])],
]);

export interface TrayOptions {
  warn: (message: string) => void;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  items?: { label: string; onClick: () => unknown }[];
}

// The com.canonical.dbusmenu replies of a root with one level of items.
function dbusmenu({ items = [], warn }: TrayOptions) {
  // Item ids start at 1: the root is 0. A single "_" would mark a mnemonic.
  const entries = items.map(({ label }, i): [number, Map<string, Variant>] => [
    i + 1,
    new Map([["label", variant("s", label.replaceAll("_", "__"))]]),
  ]);
  const children = entries.map(([id, props]) =>
    variant("(ia{sv}av)", [id, props, []]),
  );
  const replies = new Map<string, DbusResult>([
    ["GetLayout", { signature: "u(ia{sv}av)", body: [1, [0, [], children]] }],
    ["AboutToShow", { signature: "b", body: [false] }],
    ["AboutToShowGroup", { signature: "aiai", body: [[], []] }],
  ]);
  const event = ([id, type]: unknown[]) => {
    const item = items[(id as number) - 1];
    if (!item || type !== "clicked") return;
    // Later, so that the reply is sent even if onClick stops the tray.
    void Promise.resolve()
      .then(() => item.onClick())
      .catch((error) => warn(`tray: menu item failed: ${error}`));
  };
  return (call: DbusMessage): DbusResult | undefined => {
    if (call.member === "Event") {
      event(call.body);
      return {};
    }
    if (call.member === "EventGroup") {
      const events = call.body[0] as unknown[][];
      for (const one of events) event(one);
      const unknown = events
        .map(([id]) => id as number)
        .filter((id) => id !== 0 && !items[id - 1]);
      return { signature: "ai", body: [unknown] };
    }
    if (call.member === "GetGroupProperties") {
      // No ids means all of them.
      const ids = call.body[0] as number[];
      const wanted = entries.filter(([id]) => !ids.length || ids.includes(id));
      return { signature: "a(ia{sv})", body: [wanted] };
    }
    return replies.get(call.member as string);
  };
}

export function startTray(o: TrayOptions): () => void {
  if ((o.platform ?? process.platform) !== "linux") {
    o.warn("tray: only Linux is supported");
    return () => {};
  }
  const item = itemProperties();
  const menu = dbusmenu(o);
  const onCall = (call: DbusMessage) => {
    if (call.path === ITEM_PATH) return properties(call, item);
    if (call.path !== MENU_PATH) return;
    if (call.interface === "com.canonical.dbusmenu") {
      return menu(call);
    }
    return properties(call, MENU_PROPERTIES);
  };
  let bus: DbusConnection | undefined;
  let stopped = false;
  let warned = false;
  // One warning for each tray, and none for what stop() breaks off.
  const fail = (reason: unknown) => {
    if (warned || stopped) return;
    warned = true;
    o.warn(`tray: ${reason}`);
  };
  const register = (connection: DbusConnection) =>
    connection
      .call({
        destination: WATCHER,
        path: "/StatusNotifierWatcher",
        interface: WATCHER,
        member: "RegisterStatusNotifierItem",
        signature: "s",
        body: [connection.name],
      })
      .catch(fail);
  const onSignal = ({ sender, member, body }: DbusMessage) => {
    const appeared =
      sender === "org.freedesktop.DBus" &&
      member === "NameOwnerChanged" &&
      body[0] === WATCHER &&
      body[2] !== "";
    if (appeared && bus) void register(bus);
  };
  const options = { env: o.env, onCall, onSignal, onClose: fail, warn: fail };
  connectDbus(options)
    .then(async (connection) => {
      if (stopped) return connection.close();
      bus = connection;
      // Before the first registration, so a watcher cannot appear unseen.
      await connection.call({
        destination: "org.freedesktop.DBus",
        path: "/org/freedesktop/DBus",
        interface: "org.freedesktop.DBus",
        member: "AddMatch",
        signature: "s",
        body: [
          `type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged',arg0='${WATCHER}'`,
        ],
      });
      await register(connection);
    })
    .catch(fail);
  // The watcher drops the item when its bus name goes away.
  return () => {
    stopped = true;
    bus?.close();
  };
}
