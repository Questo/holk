import type { CreateProvider } from "@holk/shared";
import type { Logger } from "./log.js";
import type { TokenState } from "./server.js";

export class KeyringUnavailableError extends Error {
  constructor() {
    super("The keyring is not available");
    this.name = "KeyringUnavailableError";
  }
}

export type Keyring = {
  get(connectionId: string): Promise<string | undefined>;
  set(connectionId: string, token: string): Promise<void>;
  delete(connectionId: string): Promise<void>;
};

export type NewToken = { id: string; organization: string; token: string };

/** Keeps the token states in memory and checks each new token. */
export function createTokenChecker(
  log: Logger,
  createProvider?: CreateProvider,
) {
  const states = new Map<string, TokenState>();
  // The running check of each connection.
  const running = new Map<string, AbortController>();
  let closed = false;

  /** Aborts the check of `id`, so it cannot set the state, and sets `unchecked`. */
  const forget = (id: string) => {
    running.get(id)?.abort();
    running.delete(id);
    states.delete(id);
  };

  async function check({ id, organization, token }: NewToken) {
    forget(id);
    if (closed || !createProvider) return;
    const abort = new AbortController();
    running.set(id, abort);
    try {
      const provider = createProvider(organization, token);
      const result = await provider.check(abort.signal);
      if (abort.signal.aborted) return;
      if (result.ok) states.set(id, "ok");
      else if (result.reason === "refused") states.set(id, "refused");
    } catch {
      // Not the error text: it can hold the token.
      if (!abort.signal.aborted) log.error(`token check failed: ${id}`);
    }
  }

  return {
    states,
    check: (t: NewToken) => void check(t),
    /** The keyring holds an unknown value for `id`. */
    lost: (id: string) => {
      forget(id);
      log.error(
        `keyring restore failed: ${id}, the keyring value may have changed`,
      );
    },
    forget,
    close: () => {
      closed = true;
      for (const id of running.keys()) forget(id);
    },
  };
}

/** Never passes on a keyring error, because its text can hold a token. */
const call = async <T>(run: () => Promise<T>) => {
  try {
    return await run();
  } catch {
    throw new KeyringUnavailableError();
  }
};

/**
 * Writes all tokens or none, and returns the undo. No `token` deletes. A write that fails can still take
 * effect (a timeout), so the undo covers it too.
 * shortcut: a timed-out write that lands after the undo stays; re-read it if that happens.
 */
export async function putTokens(
  keyring: Keyring | undefined,
  tokens: { id: string; token?: string }[],
  lost: (id: string) => void,
): Promise<() => Promise<void>> {
  if (!keyring) throw new KeyringUnavailableError();
  const put = (id: string, value: string | undefined) =>
    value === undefined ? keyring.delete(id) : keyring.set(id, value);
  const old = new Map<string, string | undefined>();
  for (const { id } of tokens) old.set(id, await call(() => keyring.get(id)));
  const written: string[] = [];
  const undo = async () => {
    for (const id of written) {
      try {
        await put(id, old.get(id));
      } catch {
        lost(id);
      }
    }
  };
  for (const { id, token } of tokens) {
    written.push(id);
    try {
      await call(() => put(id, token));
    } catch (e) {
      await undo();
      throw e;
    }
  }
  return undo;
}
