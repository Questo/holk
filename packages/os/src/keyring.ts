import { connectDbus, type DbusConnection } from "./dbus-connection.js";

const SERVICE = "org.freedesktop.secrets";
const ROOT = "/org/freedesktop/secrets";
const SECRET = "org.freedesktop.Secret.";

export interface KeyringOptions {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}

// The only error of this module: the keyring is not available.
export class KeyringError extends Error {
  override name = "KeyringError";
  constructor(reason: string) {
    super(`keyring not available: ${reason}`);
  }
}

// Other error text comes from the peer and could hold the token.
const ERROR_NAME = /^org\.freedesktop\.(DBus|Secret)\.Error\.\w+$/;

type Keyring = ReturnType<typeof keyring>;

function keyring(connection: DbusConnection) {
  return (
    path: string,
    iface: string,
    member: string,
    signature?: string,
    ...body: unknown[]
  ) =>
    connection.call({
      destination: SERVICE,
      path,
      interface: iface,
      member,
      signature,
      body,
    });
}

// Holk never opens a prompt, so a reply that asks for one is a failure.
function noPrompt(prompt: unknown) {
  if (prompt !== "/") throw new KeyringError("the keyring asks for a prompt");
}

const attributes = (id: string) => [
  ["service", "holk"],
  ["connection", id],
];

async function withKeyring<T>(
  o: KeyringOptions,
  work: (k: Keyring, collection: string, session: string) => Promise<T>,
): Promise<T> {
  if ((o.platform ?? process.platform) !== "linux") {
    throw new KeyringError("only Linux is supported");
  }
  const timeoutMs = o.timeoutMs ?? 5000;
  const connecting = connectDbus({ env: o.env, timeoutMs });
  const run = async (connection: DbusConnection) => {
    const call = keyring(connection);
    const [, session] = await call(
      ROOT,
      `${SECRET}Service`,
      "OpenSession",
      "sv",
      "plain",
      { signature: "s", value: "" },
    );
    const [collection] = await call(
      ROOT,
      `${SECRET}Service`,
      "ReadAlias",
      "s",
      "default",
    );
    if (collection === "/") throw new KeyringError("no default collection");
    // Checked first: a locked collection still answers a search.
    const [locked] = await call(
      collection as string,
      "org.freedesktop.DBus.Properties",
      "Get",
      "ss",
      `${SECRET}Collection`,
      "Locked",
    );
    if ((locked as { value: unknown }).value !== false) {
      throw new KeyringError("the keyring is locked");
    }
    return work(call, collection as string, session as string);
  };
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new KeyringError("no answer in time")),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([connecting.then(run), late]);
  } catch (error) {
    if (error instanceof KeyringError) throw error;
    const { message } = error as Error;
    throw new KeyringError(ERROR_NAME.test(message) ? message : "D-Bus failed");
  } finally {
    clearTimeout(timer);
    connecting.then(
      (connection) => connection.close(),
      () => {},
    );
  }
}

async function search(call: Keyring, collection: string, id: string) {
  const [items] = await call(
    collection,
    `${SECRET}Collection`,
    "SearchItems",
    "a{ss}",
    attributes(id),
  );
  return items as string[];
}

export function getToken(
  id: string,
  o: KeyringOptions = {},
): Promise<string | undefined> {
  return withKeyring(o, async (call, collection, session) => {
    const [item] = await search(call, collection, id);
    if (!item) return undefined;
    const [secret] = await call(
      item,
      `${SECRET}Item`,
      "GetSecret",
      "o",
      session,
    );
    const [, , value] = secret as [string, number[], number[], string];
    return Buffer.from(value).toString("utf8");
  });
}

export function setToken(
  id: string,
  token: string,
  o: KeyringOptions = {},
): Promise<void> {
  return withKeyring(o, async (call, collection, session) => {
    const [, prompt] = await call(
      collection,
      `${SECRET}Collection`,
      "CreateItem",
      "a{sv}(oayays)b",
      [
        [
          `${SECRET}Item.Label`,
          { signature: "s", value: `Holk token for ${id}` },
        ],
        [
          `${SECRET}Item.Attributes`,
          { signature: "a{ss}", value: attributes(id) },
        ],
      ],
      [session, [], Buffer.from(token), "text/plain; charset=utf8"],
      true,
    );
    noPrompt(prompt);
  });
}

export function deleteToken(id: string, o: KeyringOptions = {}): Promise<void> {
  return withKeyring(o, async (call, collection) => {
    for (const item of await search(call, collection, id)) {
      const [prompt] = await call(item, `${SECRET}Item`, "Delete");
      noPrompt(prompt);
    }
  });
}
